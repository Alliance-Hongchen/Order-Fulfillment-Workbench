import { listLimits, orderLimits, orderStatuses } from '../../shared/contracts.js';
import type { CreateLine, OrderStatus } from '../../shared/contracts.js';
import { invalid } from './errors.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximum;
}

export function parseCreate(body: unknown, keys: string[] | undefined): { key: string; items: CreateLine[] } {
  const key = keys?.[0];
  if (keys?.length !== 1 || !key || !/^[\x21-\x7e]{1,128}$/.test(key) || key.includes(',')) {
    throw invalid('Provide one Idempotency-Key of 1 to 128 visible ASCII characters, excluding commas.');
  }
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > orderLimits.maxLines) {
    throw invalid('An order must contain 1 to 20 SKU lines.');
  }
  const ids = new Set<number>();
  const items = body.items.map((item: unknown) => {
    if (!isRecord(item) || !positiveInteger(item.skuId, 2_147_483_647) ||
        !positiveInteger(item.quantity, orderLimits.maxQuantity)) {
      throw invalid('Each line requires a positive integer SKU ID and a quantity from 1 to 10,000.');
    }
    if (ids.has(item.skuId)) throw invalid('Each SKU may appear only once in an order.');
    ids.add(item.skuId);
    return { skuId: item.skuId, quantity: item.quantity };
  });
  return { key, items };
}

export function parseLimit(value: unknown) {
  if (value === undefined) return listLimits.default;
  if (typeof value !== 'string' || !/^\d{1,3}$/.test(value) || !positiveInteger(Number(value), listLimits.max)) {
    throw invalid('Limit must be an integer from 1 to 100.');
  }
  return Number(value);
}

export function parseSearch(value: unknown) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 100 || value.includes('\u0000')) {
    throw invalid('Search must be text of up to 100 characters.');
  }
  return value.trim();
}

export function parseStatus(value: unknown): OrderStatus | null {
  if (value === undefined) return null;
  const status = orderStatuses.find((choice) => choice === value);
  if (!status) throw invalid('Status must be RESERVED, CANCELLED or FULFILLED.');
  return status;
}

export function parseSkuId(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value) || !positiveInteger(Number(value), 2_147_483_647)) {
    throw invalid('SKU ID must be a positive integer.');
  }
  return Number(value);
}

export function parseOrderId(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw invalid('Order ID must be a UUID.');
  }
  return value;
}
