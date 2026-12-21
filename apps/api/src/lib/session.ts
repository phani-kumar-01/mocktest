import { FastifyReply, FastifyRequest } from 'fastify';
import { db, schema } from '../db/client.js';
import { eq, and, gt } from 'drizzle-orm';
import { AppError } from './errors.js';

export interface SessionData {
  id: string;
  userType: 'student' | 'admin';
  userId: string;
  expiresAt: Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessionUser?: {
      id: string;
      role: 'student' | 'admin';
      name: string;
      rollNo?: string;
      batch?: string | null;
      username?: string;
      mustChangePassword?: boolean;
    };
    session?: SessionData;
  }
}

export async function createSession(reply: FastifyReply, userType: 'student' | 'admin', userId: string) {
  // 12 hours expiry
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  
  const [newSession] = await db.insert(schema.sessions).values({
    userType,
    userId,
    expiresAt,
    revoked: false
  }).returning();

  const rawSameSite = (process.env.COOKIE_SAME_SITE || 'lax').toLowerCase();
  const sameSite: 'lax' | 'strict' | 'none' =
    rawSameSite === 'none' || rawSameSite === 'strict' ? rawSameSite : 'lax';
  const secure = process.env.NODE_ENV === 'production' || sameSite === 'none';

  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite,
    secure,
    maxAge: 12 * 60 * 60
  };

  // Set role-specific cookie so student and admin sessions never overwrite each other
  if (userType === 'admin') {
    reply.setCookie('admin_sid', newSession.id, cookieOptions);
  } else {
    reply.setCookie('student_sid', newSession.id, cookieOptions);
  }

  // Also set 'sid' for backward compatibility
  reply.setCookie('sid', newSession.id, cookieOptions);

  return newSession;
}

export async function revokeStudentSessions(studentId: string) {
  await db.update(schema.sessions)
    .set({ revoked: true })
    .where(and(eq(schema.sessions.userType, 'student'), eq(schema.sessions.userId, studentId)));
}

export async function getSessionFromRequest(
  request: FastifyRequest,
  expectedRole?: 'student' | 'admin'
): Promise<SessionData | null> {
  // 1. Determine which session IDs to examine
  const candidates: string[] = [];

  if (expectedRole === 'admin') {
    if (request.cookies.admin_sid) candidates.push(request.cookies.admin_sid);
    if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
  } else if (expectedRole === 'student') {
    if (request.cookies.student_sid) candidates.push(request.cookies.student_sid);
    if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
  } else {
    // Check if query param specifies role (e.g. /me?role=admin)
    const queryRole = (request.query as any)?.role;
    if (queryRole === 'admin') {
      if (request.cookies.admin_sid) candidates.push(request.cookies.admin_sid);
      if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
    } else if (queryRole === 'student') {
      if (request.cookies.student_sid) candidates.push(request.cookies.student_sid);
      if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
    } else {
      // Fallback: check sid, then admin_sid, then student_sid
      if (request.cookies.sid) candidates.push(request.cookies.sid);
      if (request.cookies.admin_sid && !candidates.includes(request.cookies.admin_sid)) candidates.push(request.cookies.admin_sid);
      if (request.cookies.student_sid && !candidates.includes(request.cookies.student_sid)) candidates.push(request.cookies.student_sid);
    }
  }

  if (candidates.length === 0) return null;

  // 2. Query for each candidate session
  for (const sid of candidates) {
    const [session] = await db.select()
      .from(schema.sessions)
      .where(and(
        eq(schema.sessions.id, sid),
        eq(schema.sessions.revoked, false),
        gt(schema.sessions.expiresAt, new Date())
      ))
      .limit(1);

    if (session) {
      // If expectedRole is specified, skip sessions that don't match
      if (expectedRole && session.userType !== expectedRole) {
        continue;
      }
      return {
        id: session.id,
        userType: session.userType as 'student' | 'admin',
        userId: session.userId,
        expiresAt: session.expiresAt
      };
    }
  }

  return null;
}

export function requireRole(role: 'student' | 'admin') {
  return async (request: FastifyRequest, _reply: FastifyReply) => {
    const candidates: string[] = [];
    if (role === 'admin') {
      if (request.cookies.admin_sid) candidates.push(request.cookies.admin_sid);
      if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
    } else {
      if (request.cookies.student_sid) candidates.push(request.cookies.student_sid);
      if (request.cookies.sid && !candidates.includes(request.cookies.sid)) candidates.push(request.cookies.sid);
    }

    if (candidates.length === 0) {
      throw new AppError(401, 'UNAUTHORIZED', `Authentication required as ${role}`);
    }

    const now = new Date();
    for (const sid of candidates) {
      if (role === 'admin') {
        const [row] = await db.select({
          sessionId: schema.sessions.id,
          userType: schema.sessions.userType,
          userId: schema.sessions.userId,
          expiresAt: schema.sessions.expiresAt,
          name: schema.admins.name,
          username: schema.admins.username
        })
          .from(schema.sessions)
          .innerJoin(schema.admins, eq(schema.sessions.userId, schema.admins.id))
          .where(and(
            eq(schema.sessions.id, sid),
            eq(schema.sessions.userType, 'admin'),
            eq(schema.sessions.revoked, false),
            gt(schema.sessions.expiresAt, now)
          ))
          .limit(1);

        if (row) {
          request.session = {
            id: row.sessionId,
            userType: 'admin',
            userId: row.userId,
            expiresAt: row.expiresAt
          };
          request.sessionUser = {
            id: row.userId,
            role: 'admin',
            name: row.name,
            username: row.username
          };
          return;
        }
      } else {
        const [row] = await db.select({
          sessionId: schema.sessions.id,
          userType: schema.sessions.userType,
          userId: schema.sessions.userId,
          expiresAt: schema.sessions.expiresAt,
          name: schema.students.name,
          rollNo: schema.students.rollNo,
          batch: schema.students.batch,
          active: schema.students.active,
          mustChangePassword: schema.students.mustChangePassword
        })
          .from(schema.sessions)
          .innerJoin(schema.students, eq(schema.sessions.userId, schema.students.id))
          .where(and(
            eq(schema.sessions.id, sid),
            eq(schema.sessions.userType, 'student'),
            eq(schema.sessions.revoked, false),
            gt(schema.sessions.expiresAt, now)
          ))
          .limit(1);

        if (row) {
          if (!row.active) {
            throw new AppError(401, 'UNAUTHORIZED', 'Student account not found or inactive');
          }
          request.session = {
            id: row.sessionId,
            userType: 'student',
            userId: row.userId,
            expiresAt: row.expiresAt
          };
          request.sessionUser = {
            id: row.userId,
            role: 'student',
            name: row.name,
            rollNo: row.rollNo,
            batch: row.batch,
            mustChangePassword: row.mustChangePassword || false
          };
          return;
        }
      }
    }

    throw new AppError(401, 'UNAUTHORIZED', `Authentication required as ${role}`);
  };
}
