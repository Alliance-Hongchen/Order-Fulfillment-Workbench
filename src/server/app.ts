import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Pool } from 'pg';
import * as data from './database/orders.js';
import { HttpProblem, invalid, notFound } from './http/errors.js';
import { jsonLogger, requestLogging, technicalError } from './http/logging.js';
import type { Logger } from './http/logging.js';
import { parseCreate, parseLimit, parseOrderId, parseSearch, parseSkuId, parseStatus } from './http/validation.js';
import { createOrder, transitionOrder } from './order-service.js';

function route(path: string): RequestHandler {
  return (_req, res, next) => {
    res.locals.route = path;
    next();
  };
}

export function createApp(pool: Pool, options: { webRoot?: string; log?: Logger } = {}) {
  const app = express();
  const log = options.log ?? jsonLogger;
  app.disable('x-powered-by');
  app.use(requestLogging(log));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', route('/api/health'), async (_req, res) => {
    try {
      if (await data.checkSchema(pool)) {
        res.json({ status: 'ready' });
        return;
      }
    } catch (error) {
      log({ event: 'database_unavailable', requestId: res.locals.requestId, ...technicalError(error) });
    }
    throw new HttpProblem(503, 'SERVICE_UNAVAILABLE', 'The database is not ready.');
  });

  app.get('/api/inventory', route('/api/inventory'), async (req, res) => {
    res.json(await data.listInventory(pool, parseSearch(req.query.search), parseLimit(req.query.limit)));
  });

  app.get('/api/inventory/:skuId/movements', route('/api/inventory/:skuId/movements'), async (req, res) => {
    const movements = await data.skuMovements(pool, parseSkuId(req.params.skuId), parseLimit(req.query.limit));
    if (!movements) throw notFound('SKU was not found.');
    res.json(movements);
  });

  app.get('/api/orders', route('/api/orders'), async (req, res) => {
    res.json(await data.listOrders(pool, parseStatus(req.query.status), parseLimit(req.query.limit)));
  });

  app.get('/api/orders/:id', route('/api/orders/:id'), async (req, res) => {
    const id = parseOrderId(req.params.id);
    res.locals.orderId = id;
    const order = await data.getOrder(pool, id);
    if (!order) throw notFound('Order was not found.');
    res.json(order);
  });

  app.post('/api/orders', route('/api/orders'), express.json({ limit: '16kb' }), async (req, res) => {
    const { key, items } = parseCreate(req.body, req.headersDistinct['idempotency-key']);
    const result = await createOrder(pool, key, items);
    res.locals.orderId = result.orderId;
    res.status(result.replay ? 200 : 201).json({ orderId: result.orderId });
  });

  for (const [action, target] of [['cancel', 'CANCELLED'], ['fulfill', 'FULFILLED']] as const) {
    const path = `/api/orders/:id/${action}`;
    app.post(path, route(path), async (req, res) => {
      const id = parseOrderId(req.params.id);
      res.locals.orderId = id;
      res.json(await transitionOrder(pool, id, target));
    });
  }

  app.use('/api', () => { throw notFound('API route was not found.'); });

  const webRoot = options.webRoot ?? resolve('dist/web');
  const indexFile = resolve(webRoot, 'index.html');
  if (existsSync(indexFile)) {
    app.use(express.static(webRoot));
    app.get(['/', '/inventory', '/orders', '/orders/new', '/orders/:id'], (_req, res) => {
      res.sendFile('index.html', { root: webRoot });
    });
  }

  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const type = (error as { type?: unknown } | null)?.type;
    const malformed = error instanceof URIError ||
      type === 'entity.parse.failed' || type === 'entity.too.large' ||
      type === 'encoding.unsupported' || type === 'charset.unsupported';
    let problem = error instanceof HttpProblem ? error : undefined;
    if (!problem && malformed) problem = invalid('The request could not be parsed.');
    if (!problem) {
      problem = new HttpProblem(500, 'INTERNAL_ERROR', 'The server could not complete the request.');
      log({
        event: 'request_error', requestId: res.locals.requestId, route: res.locals.route,
        orderId: res.locals.orderId, ...technicalError(error),
      });
    }
    res.locals.errorCode = problem.code;
    res.status(problem.status).json({
      code: problem.code, message: problem.message, requestId: res.locals.requestId, details: problem.details,
    });
  };
  app.use(handleError);
  return app;
}
