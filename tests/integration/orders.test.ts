import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { Server } from 'node:http';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { migrate, seed } from '../../src/server/database/initialize.js';
import type { CreateLine } from '../../src/shared/contracts.js';
import { assertTestDatabase, createTestPool, reconciliation, resetFixtures, snapshot } from '../support/database.js';

const observer = createTestPool('ofw_test_observer');
const applicationName = 'ofw_http_integration';
let appPool = createTestPool(applicationName);
let server: Server | undefined;
let origin: string;
const logs: Record<string, unknown>[] = [];
const twoLines = [{ skuId: 2, quantity: 3 }, { skuId: 1, quantity: 2 }];
const lastUnit = [{ skuId: 3, quantity: 1 }];

async function start() {
  server = createApp(appPool, { log: (entry) => logs.push(entry) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  origin = `http://127.0.0.1:${address.port}`;
}

async function stop() {
  const running = server;
  server = undefined;
  if (running) {
    await new Promise<void>((resolve, reject) => running.close((error) => error ? reject(error) : resolve()));
  }
  await appPool.end();
}

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(origin + '/api' + path, { ...options, signal: AbortSignal.timeout(10_000) });
  return { status: response.status, requestId: response.headers.get('x-request-id'), body: await response.json() };
}

function create(key: string, items: CreateLine[]) {
  return request('/orders', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ items }),
  });
}

function action(id: string, verb: 'cancel' | 'fulfill') {
  return request(`/orders/${id}/${verb}`, { method: 'POST' });
}

async function stock(skuId: number) {
  const { rows: [row] } = await observer.query(
    'SELECT on_hand, reserved, on_hand - reserved AS available FROM inventory WHERE sku_id = $1', [skuId],
  );
  return row;
}

interface Waiter { pid: number; blockers: number[]; event: string }

async function waitForContention(count: number, heldPid: number, label: string) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const { rows } = await observer.query<Waiter>(`
      SELECT pid, pg_blocking_pids(pid) AS blockers, wait_event AS event
      FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' ORDER BY pid`,
    [applicationName]);
    const blocked = rows.filter(({ blockers }) => blockers.some((pid) =>
      pid === heldPid || rows.some((row) => row.pid === pid)));
    if (blocked.length === count && blocked.some(({ blockers }) => blockers.includes(heldPid))) {
      console.log(`${label} observed PostgreSQL locks: ${JSON.stringify(blocked)}; test holder ${heldPid}`);
      return blocked;
    }
    await delay(15);
  }
  throw new Error(`${label}: timed out waiting for ${count} blocked HTTP transactions`);
}

async function holdLock(sql: string, values: unknown[]) {
  const client = await observer.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await client.query(sql, values);
    return { client, pid: row.pid };
  } catch (error) {
    client.release(true);
    throw error;
  }
}

async function releaseLock(client: PoolClient) {
  try {
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await assertTestDatabase(observer);
  await start();
});
beforeEach(async () => {
  await resetFixtures(observer);
  logs.length = 0;
});
afterEach(async () => {
  expect(await reconciliation(observer)).toEqual([]);
});
afterAll(async () => {
  await stop();
  await observer.end();
});

describe('PostgreSQL HTTP acceptance', () => {
  it('T2 reserves two SKUs, cancels one order, fulfills another and reconciles the ledger', async () => {
    const first = await create('t2-first', twoLines);
    expect(first.status).toBe(201);
    const id = first.body.orderId;
    const detail = await request(`/orders/${id}`);
    expect(detail.body).toMatchObject({
      orderId: id, status: 'RESERVED', lineCount: 2, finalizedAt: null,
      items: [{ skuId: 1, quantity: 2, skuCode: 'OFW-101' }, { skuId: 2, quantity: 3, name: 'Travel Tumbler' }],
      movements: expect.arrayContaining([
        expect.objectContaining({ skuId: 1, kind: 'RESERVE', onHandDelta: 0, reservedDelta: 2 }),
        expect.objectContaining({ skuId: 2, kind: 'RESERVE', onHandDelta: 0, reservedDelta: 3 }),
      ]),
    });
    expect(detail.body.movements).toHaveLength(2);
    expect(await stock(1)).toEqual({ on_hand: 48, reserved: 2, available: 46 });
    expect(await stock(2)).toEqual({ on_hand: 32, reserved: 3, available: 29 });

    expect(await action(id, 'cancel')).toMatchObject({ status: 200, body: { status: 'CANCELLED' } });
    const cancelled = await request(`/orders/${id}`);
    expect(cancelled.body.finalizedAt).toEqual(expect.any(String));
    expect(cancelled.body.movements.map((m: { kind: string }) => m.kind)).toEqual(['RELEASE', 'RELEASE', 'RESERVE', 'RESERVE']);
    expect(await stock(1)).toEqual({ on_hand: 48, reserved: 0, available: 48 });
    expect(await stock(2)).toEqual({ on_hand: 32, reserved: 0, available: 32 });

    const second = await create('t2-second', twoLines);
    expect(second.status).toBe(201);
    expect(await action(second.body.orderId, 'fulfill')).toMatchObject({ status: 200, body: { status: 'FULFILLED' } });
    expect(await stock(1)).toEqual({ on_hand: 46, reserved: 0, available: 46 });
    expect(await stock(2)).toEqual({ on_hand: 29, reserved: 0, available: 29 });
    const shipped = await request('/inventory/1/movements');
    expect(shipped.body[0]).toMatchObject({ kind: 'SHIP', onHandDelta: -2, reservedDelta: -2, skuCode: 'OFW-101' });
    expect((await request('/orders?status=FULFILLED&limit=1')).body).toMatchObject([{ orderId: second.body.orderId }]);
    expect((await request('/inventory?search=tUmBlEr')).body).toMatchObject([{ skuId: 2, available: 29 }]);
  });

  it('T3 rolls back shortages and a late trigger failure, then accepts the same key', async () => {
    const before = await snapshot(observer);
    const shortage = await create('t3-shortage', [{ skuId: 1, quantity: 2 }, { skuId: 3, quantity: 2 }]);
    expect(shortage).toMatchObject({
      status: 409,
      body: { code: 'INSUFFICIENT_STOCK', requestId: shortage.requestId, details: {
        shortages: [{ skuId: 3, skuCode: 'OFW-103', requested: 2, available: 1 }],
      } },
    });
    expect(await snapshot(observer)).toEqual(before);

    // Let the first line and both inventory updates execute, then fail the second ledger insert.
    await observer.query(`
      CREATE FUNCTION reject_second_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = 'RESERVE' AND NEW.sku_id = 2 THEN
          IF NOT EXISTS (SELECT 1 FROM stock_movements WHERE order_id = NEW.order_id AND sku_id = 1)
             OR (SELECT reserved FROM inventory WHERE sku_id = 2) <> 3 THEN
            RAISE EXCEPTION 'Expected writes were missing';
          END IF;
          RAISE EXCEPTION USING ERRCODE = 'OFW03', MESSAGE = 'Injected late reservation failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER reject_second_reservation BEFORE INSERT ON stock_movements
      FOR EACH ROW EXECUTE FUNCTION reject_second_reservation();
    `);
    try {
      const failed = await create('t3-retry-key', twoLines);
      expect(failed).toMatchObject({ status: 500, body: { code: 'INTERNAL_ERROR', requestId: failed.requestId } });
      expect(logs).toContainEqual(expect.objectContaining({ event: 'request_error', databaseOrSystemCode: 'OFW03' }));
      expect(JSON.stringify(logs)).not.toContain('t3-retry-key');
      expect(await snapshot(observer)).toEqual(before);
    } finally {
      await observer.query('DROP TRIGGER reject_second_reservation ON stock_movements; DROP FUNCTION reject_second_reservation()');
    }
    expect((await create('t3-retry-key', twoLines)).status).toBe(201);
  });

  it('T4 makes two independent creates contend for the last unit', async () => {
    const { client, pid } = await holdLock('SELECT sku_id FROM inventory WHERE sku_id = $1 FOR UPDATE', [3]);
    const responses = Promise.all([create('t4-a', lastUnit), create('t4-b', lastUnit)]);
    try {
      await waitForContention(2, pid, 'T4');
    } finally {
      await releaseLock(client);
      await responses;
    }
    const results = await responses;
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const winner = results.find((result) => result.status === 201);
    expect(results.find((result) => result.status === 409)?.body).toMatchObject({
      code: 'INSUFFICIENT_STOCK', details: { shortages: [{ skuId: 3, requested: 1, available: 0 }] },
    });
    const state = await snapshot(observer);
    expect(state.orders).toMatchObject([{ id: winner?.body.orderId, status: 'RESERVED' }]);
    expect(state.items).toMatchObject([{ order_id: winner?.body.orderId, sku_id: 3, quantity: 1 }]);
    expect(state.movements.filter((m: { kind: string }) => m.kind !== 'OPENING'))
      .toMatchObject([{ order_id: winner?.body.orderId, sku_id: 3, kind: 'RESERVE', reserved_delta: 1 }]);
    expect(await stock(3)).toEqual({ on_hand: 1, reserved: 1, available: 0 });
  });

  it('T5 overlaps same-key creates, replays the canonical payload, and rejects key reuse', async () => {
    const { client, pid } = await holdLock('SELECT sku_id FROM inventory WHERE sku_id = $1 FOR UPDATE', [1]);
    const first = create('t5-shared', twoLines);
    let second: ReturnType<typeof create> | undefined;
    try {
      const [claimant] = await waitForContention(1, pid, 'T5 claimant');
      second = create('t5-shared', twoLines);
      const waiters = await waitForContention(2, pid, 'T5 replay');
      expect(waiters).toContainEqual(expect.objectContaining({ blockers: [claimant.pid], event: 'transactionid' }));
    } finally {
      await releaseLock(client);
      await Promise.all([first, second]);
    }
    const created = await first;
    expect(created.status).toBe(201);
    const body = { orderId: created.body.orderId };
    expect(await second).toMatchObject({ status: 200, body });
    expect(await create('t5-shared', [...twoLines].reverse())).toMatchObject({ status: 200, body });

    const beforeConflict = await snapshot(observer);
    expect(beforeConflict.orders).toMatchObject([{ id: body.orderId, status: 'RESERVED' }]);
    expect(beforeConflict.items).toHaveLength(2);
    expect(beforeConflict.movements.filter((m: { kind: string }) => m.kind !== 'OPENING')).toMatchObject([
      { order_id: body.orderId, sku_id: 1, kind: 'RESERVE', reserved_delta: 2 },
      { order_id: body.orderId, sku_id: 2, kind: 'RESERVE', reserved_delta: 3 },
    ]);
    expect(await stock(1)).toEqual({ on_hand: 48, reserved: 2, available: 46 });
    expect(await stock(2)).toEqual({ on_hand: 32, reserved: 3, available: 29 });
    expect(await create('t5-shared', lastUnit)).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(await snapshot(observer)).toEqual(beforeConflict);

    expect((await action(body.orderId, 'fulfill')).status).toBe(200);
    const finalized = await snapshot(observer);
    expect(await create('t5-shared', twoLines)).toMatchObject({ status: 200, body });
    expect(await snapshot(observer)).toEqual(finalized);
  });

  it('T6 serializes racing terminal actions and makes the winning action repeatable', async () => {
    const created = await create('t6-order', twoLines);
    expect(created.status).toBe(201);
    const id = created.body.orderId;
    const { client, pid } = await holdLock('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [id]);
    const responses = Promise.all([action(id, 'cancel'), action(id, 'fulfill')]);
    try {
      await waitForContention(2, pid, 'T6');
    } finally {
      await releaseLock(client);
      await responses;
    }
    const [cancel, fulfill] = await responses;
    expect([cancel.status, fulfill.status].sort()).toEqual([200, 409]);
    const shipped = fulfill.status === 200;
    const status = shipped ? 'FULFILLED' : 'CANCELLED';
    expect((shipped ? fulfill : cancel).body).toMatchObject({ orderId: id, status });
    expect((shipped ? cancel : fulfill).body).toMatchObject({ code: 'ORDER_STATE_CONFLICT', details: { status } });
    expect(await stock(1)).toEqual({ on_hand: shipped ? 46 : 48, reserved: 0, available: shipped ? 46 : 48 });
    expect(await stock(2)).toEqual({ on_hand: shipped ? 29 : 32, reserved: 0, available: shipped ? 29 : 32 });
    const finalized = await snapshot(observer);
    expect(finalized.orders).toMatchObject([{ id, status, finalized_at: expect.any(String) }]);
    expect(finalized.items).toHaveLength(2);
    expect(finalized.movements.filter((m: { order_id: string }) => m.order_id === id)).toMatchObject([
      { sku_id: 1, kind: 'RESERVE', reserved_delta: 2 },
      { sku_id: 2, kind: 'RESERVE', reserved_delta: 3 },
      { sku_id: 1, kind: shipped ? 'SHIP' : 'RELEASE', on_hand_delta: shipped ? -2 : 0, reserved_delta: -2 },
      { sku_id: 2, kind: shipped ? 'SHIP' : 'RELEASE', on_hand_delta: shipped ? -3 : 0, reserved_delta: -3 },
    ]);
    expect(await action(id, shipped ? 'fulfill' : 'cancel')).toMatchObject({ status: 200, body: { status } });
    expect(await snapshot(observer)).toEqual(finalized);
  });

  it('T7 migrates an empty schema, then preserves a reservation and openings across initialization and restart', async () => {
    await observer.query('DROP TABLE stock_movements, order_items, orders, inventory, schema_migrations');
    expect(await request('/health')).toMatchObject({ status: 503, body: { code: 'SERVICE_UNAVAILABLE' } });
    await migrate(observer);
    await seed(observer);
    expect(await request('/health')).toMatchObject({ status: 200, body: { status: 'ready' } });
    const empty = await snapshot(observer);
    expect(empty.orders).toEqual([]);
    expect(empty.movements).toHaveLength(8);
    expect(empty.movements.every((movement: { kind: string }) => movement.kind === 'OPENING')).toBe(true);
    const created = await create('t7-persist', twoLines);
    expect(created.status).toBe(201);
    const committed = await snapshot(observer);
    await stop();
    await migrate(observer);
    await seed(observer);
    appPool = createTestPool(applicationName);
    await start();
    expect(await request(`/orders/${created.body.orderId}`)).toMatchObject({
      status: 200, body: { status: 'RESERVED', lineCount: 2 },
    });
    expect(await snapshot(observer)).toEqual(committed);
  });

  it('enforces JSON errors, validation, list bounds and not-found contracts', async () => {
    const before = await snapshot(observer);
    expect(await request('/inventory?limit=101')).toMatchObject({ status: 400, body: { code: 'INVALID_REQUEST' } });
    expect(await request('/orders?status=unknown')).toMatchObject({ status: 400 });
    expect(await request('/orders/invalid')).toMatchObject({ status: 400 });
    expect(await request('/orders/00000000-0000-0000-0000-000000000000')).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    expect(await request('/inventory/999/movements')).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    expect(await create('missing-sku', [{ skuId: 999, quantity: 1 }])).toMatchObject({
      status: 404, body: { code: 'NOT_FOUND', details: { skuIds: [999] } },
    });
    expect(await create('duplicate', [lastUnit[0], lastUnit[0]])).toMatchObject({ status: 400 });
    expect(await request('/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }))
      .toMatchObject({ status: 400, body: { code: 'INVALID_REQUEST' } });
    expect(await snapshot(observer)).toEqual(before);
  });
});
