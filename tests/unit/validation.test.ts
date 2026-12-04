import { describe, expect, it } from 'vitest';
import { parseCreate, parseLimit } from '../../src/server/http/validation.js';
import { fingerprint } from '../../src/server/order-service.js';

describe('T1 / create validation and canonical fingerprint', () => {
  it.each([0, -1, 1.25, 10_001, '2', null, Infinity])('rejects quantity %s', (quantity) => {
    expect(() => parseCreate({ items: [{ skuId: 1, quantity }] }, ['test-key'])).toThrow(/quantity/);
  });

  it('rejects duplicate or missing lines, over 20 lines, and missing or duplicate keys', () => {
    const line = { skuId: 1, quantity: 1 };
    expect(() => parseCreate({ items: [line, line] }, ['key'])).toThrow(/only once/);
    expect(() => parseCreate({ items: [] }, ['key'])).toThrow(/1 to 20/);
    expect(() => parseCreate({ items: Array.from({ length: 21 }, (_, index) => ({ skuId: index + 1, quantity: 1 })) }, ['key']))
      .toThrow(/1 to 20/);
    expect(() => parseCreate({ items: [line] }, undefined)).toThrow(/Idempotency-Key/);
    expect(() => parseCreate({ items: [line] }, ['one', 'two'])).toThrow(/Idempotency-Key/);
  });

  it('fingerprints normalized lines independent of input order and detects changed contents', () => {
    const a = { skuId: 1, quantity: 10_000 };
    const b = { skuId: 2, quantity: 1 };
    expect(parseCreate({ items: [a] }, ['key']).items).toEqual([a]);
    expect(fingerprint([a, b])).toBe(fingerprint([b, a]));
    expect(fingerprint([a, b])).not.toBe(fingerprint([a, { ...b, quantity: 2 }]));
    expect(fingerprint([a, b])).not.toBe(fingerprint([a, { ...b, skuId: 3 }]));
  });

  it('bounds list requests', () => {
    expect(parseLimit(undefined)).toBe(50);
    expect(parseLimit('100')).toBe(100);
    expect(() => parseLimit('101')).toThrow(/Limit/);
  });
});
