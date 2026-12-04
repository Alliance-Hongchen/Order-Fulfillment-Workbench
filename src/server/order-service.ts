import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { CreateLine, StockShortage, TerminalStatus } from '../shared/contracts.js';
import { transaction } from './database/connection.js';
import * as orders from './database/orders.js';
import { HttpProblem, notFound } from './http/errors.js';

function sortedLines(items: CreateLine[]) {
  return [...items].sort((a, b) => a.skuId - b.skuId);
}

export function fingerprint(items: CreateLine[]) {
  const canonical = sortedLines(items).map(({ skuId, quantity }) => [skuId, quantity]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function createOrder(pool: Pool, key: string, items: CreateLine[]) {
  const lines = sortedLines(items);
  const hash = fingerprint(lines);
  return transaction(pool, async (client) => {
    const orderId = await orders.claimOrder(client, key, hash);
    if (!orderId) {
      // READ COMMITTED gives this statement a fresh snapshot after the unique insert waited.
      const existing = await orders.findClaim(client, key);
      if (!existing) throw new Error('Claimed order missing after key conflict');
      if (existing.request_fingerprint !== hash) {
        throw new HttpProblem(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key already belongs to a different order.');
      }
      return { orderId: existing.id, replay: true };
    }

    const stock = await orders.lockInventory(client, lines.map((line) => line.skuId));
    const byId = new Map(stock.map((row) => [row.skuId, row]));
    const missing = lines.filter((line) => !byId.has(line.skuId)).map((line) => line.skuId);
    if (missing.length > 0) throw notFound('One or more SKUs were not found.', { skuIds: missing });

    const shortages: StockShortage[] = [];
    for (const { skuId, quantity } of lines) {
      const row = byId.get(skuId);
      if (row && quantity > row.available) {
        shortages.push({ skuId, skuCode: row.skuCode, name: row.name, requested: quantity, available: row.available });
      }
    }
    if (shortages.length > 0) {
      throw new HttpProblem(409, 'INSUFFICIENT_STOCK', 'Available stock is below the requested quantity.', { shortages });
    }

    for (const line of lines) {
      await orders.insertLine(client, orderId, line);
      await orders.recordMovement(client, orderId, line, 'RESERVE');
    }
    return { orderId, replay: false };
  });
}

export function transitionOrder(pool: Pool, id: string, target: TerminalStatus) {
  return transaction(pool, async (client) => {
    const order = await orders.lockOrder(client, id);
    if (!order) throw notFound('Order was not found.');
    if (order.status === target) return { orderId: id, status: target };
    if (order.status !== 'RESERVED') {
      throw new HttpProblem(409, 'ORDER_STATE_CONFLICT', 'This order has already been finalized.', { status: order.status });
    }

    const lines = await orders.getOrderLines(client, id);
    await orders.lockInventory(client, lines.map((line) => line.skuId));
    await orders.finalizeOrder(client, id, target);
    for (const line of lines) {
      await orders.recordMovement(client, id, line, target === 'CANCELLED' ? 'RELEASE' : 'SHIP');
    }
    return { orderId: id, status: target };
  });
}
