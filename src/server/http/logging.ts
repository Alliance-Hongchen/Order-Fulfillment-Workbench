import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

export type Logger = (entry: Record<string, unknown>) => void;

export const jsonLogger: Logger = (entry) => console.log(JSON.stringify(entry));

export function requestLogging(log: Logger): RequestHandler {
  return (req, res, next) => {
    const start = performance.now();
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-Id', res.locals.requestId);
    res.once('finish', () => {
      log({
        event: 'http_request',
        requestId: res.locals.requestId,
        method: req.method,
        route: res.locals.route ?? (req.path.startsWith('/api') ? '/api/*' : '/'),
        status: res.statusCode,
        latencyMs: Math.round((performance.now() - start) * 10) / 10,
        orderId: res.locals.orderId,
        code: res.locals.errorCode,
      });
    });
    next();
  };
}

export function technicalError(error: unknown) {
  const record = error as { code?: unknown; constraint?: unknown } | null;
  const token = (value: unknown) => typeof value === 'string' && /^[a-z0-9_]{1,64}$/i.test(value) ? value : undefined;
  return {
    type: error instanceof Error ? token(error.name) ?? 'Error' : typeof error,
    databaseOrSystemCode: token(record?.code),
    constraint: token(record?.constraint),
  };
}
