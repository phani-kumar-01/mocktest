import { FastifyInstance } from 'fastify';

export function getScorerBaseUrl(): string | null {
  const url = process.env.SCORER_SERVICE_URL?.trim().replace(/\/$/, '');
  return url || null;
}

export function getScorerHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (process.env.SCORER_API_KEY) {
    headers['x-scorer-key'] = process.env.SCORER_API_KEY;
  }
  return headers;
}

export async function scorerFetch(
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {}
): Promise<Response | null> {
  const baseUrl = getScorerBaseUrl();
  if (!baseUrl) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 8000);
  try {
    return await fetch(`${baseUrl}${path}`, {
      method: init.method ?? 'GET',
      headers: getScorerHeaders(),
      body: init.method === 'POST' ? JSON.stringify(init.body ?? {}) : undefined,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shared Fastify JSON parser that accepts empty request bodies gracefully
 * (e.g. wake pings and POST action routes with no payload) without returning 415/400.
 */
export function registerEmptySafeJsonParser(app: FastifyInstance) {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body: string | Buffer, done) => {
    const raw = typeof body === 'string' ? body : (body ? body.toString('utf-8') : '');
    if (!raw.trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      const parseErr = err instanceof Error ? err : new Error(String(err));
      (parseErr as Error & { statusCode?: number }).statusCode = 400;
      done(parseErr, undefined);
    }
  });
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
