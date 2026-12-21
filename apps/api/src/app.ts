import fastify, { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import autoLoad from '@fastify/autoload';
import fastifyStatic from '@fastify/static';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { errorHandler } from './lib/errors.js';
import { db, schema } from './db/client.js';
import { isStorageAvailable, STORAGE_BUCKET, listObjects } from './lib/storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function buildApp(): Promise<FastifyInstance> {
  const app = fastify({
    logger: process.env.NODE_ENV !== 'test'
  });

  // Global Error Handler
  app.setErrorHandler(errorHandler);

  // Support empty JSON request bodies gracefully without throwing FST_ERR_CTP_EMPTY_JSON_BODY
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body: string | Buffer, done) => {
    const raw = typeof body === 'string' ? body : (body ? body.toString('utf-8') : '');
    if (!raw.trim()) {
      done(null, {});
      return;
    }
    try {
      const json = JSON.parse(raw);
      done(null, json);
    } catch (err: any) {
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  // Plugins
  const allowedOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  await app.register(cors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
    credentials: true
  });

  await app.register(cookie, {
    secret: process.env.SESSION_SECRET || 'elite-mock-test-secret-key-at-least-32-chars-long'
  });

  await app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024 // 10MB
    }
  });

  // High global limit supports 300+ lab students sharing a single college NAT/Wi-Fi IP
  await app.register(rateLimit, {
    max: parseInt(process.env.RATE_LIMIT_GLOBAL_PER_MIN || process.env.RATE_LIMIT_LOGIN_PER_MIN || '10000', 10),
    timeWindow: '1 minute',
    keyGenerator: (req) => (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.ip
  });

  // Render & Kubernetes standard health check
  app.get('/healthz', async () => ({ status: 'ok' }));

  // Health check with Neon service diagnostics
  app.get('/api/health', async () => {
    let dbStatus = 'connected';
    let adminCount = 0;
    try {
      const rows = await db.select().from(schema.admins).limit(5);
      adminCount = rows.length;
    } catch (e: any) {
      dbStatus = 'error: ' + (e.message || String(e));
    }

    let storageStatus = isStorageAvailable ? 'available' : 'not_configured';
    let storageObjectCount = 0;
    if (isStorageAvailable) {
      try {
        const objs = await listObjects();
        storageStatus = 'connected';
        storageObjectCount = objs.length;
      } catch (e: any) {
        storageStatus = 'error: ' + (e.message || String(e));
      }
    }

    return {
      status: 'ok',
      time: new Date().toISOString(),
      services: {
        postgres: {
          provider: 'Neon Postgres',
          status: dbStatus,
          verifiedRecords: adminCount
        },
        objectStorage: {
          provider: 'Neon Object Storage',
          bucket: STORAGE_BUCKET,
          status: storageStatus,
          objectCount: storageObjectCount
        }
      }
    };
  });

  // Autoload all modules
  await app.register(autoLoad, {
    dir: path.join(__dirname, 'modules'),
    ignoreFilter: (p) => p.includes('.test.') || p.includes('.spec.') || p.endsWith('.d.ts')
  });

  // Serve Admin Console SPA on Render in production if built
  const candidateAdminPaths = [
    process.env.ADMIN_DIST_PATH,
    process.env.WEB_DIST_PATH,
    path.resolve(__dirname, '../../admin/dist'),
    path.resolve(process.cwd(), 'apps/admin/dist'),
    path.resolve(process.cwd(), '../admin/dist')
  ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

  if (candidateAdminPaths.length > 0) {
    const adminDist = candidateAdminPaths[0];
    app.log.info(`Serving Admin Console static build from: ${adminDist}`);

    await app.register(fastifyStatic, {
      root: adminDist,
      prefix: '/'
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.raw.url && req.raw.url.startsWith('/api')) {
        return reply.status(404).send({
          error: {
            code: 'NOT_FOUND',
            message: `Route ${req.method} ${req.url} not found`
          }
        });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
