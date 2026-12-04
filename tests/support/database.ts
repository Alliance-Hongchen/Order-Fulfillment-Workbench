import type { Pool } from 'pg';
import { createPool } from '../../src/server/database/connection.js';
import { migrate, seed } from '../../src/server/database/initialize.js';

export function testDatabaseUrl(applicationName: string) {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error('Set TEST_DATABASE_URL to a dedicated PostgreSQL 17 database ending in _test.');
  const url = new URL(value);
  if (!decodeURIComponent(url.pathname).endsWith('_test')) {
    throw new Error('Test database names must end in _test.');
  }
  url.searchParams.set('application_name', applicationName);
  return url.toString();
}

export function createTestPool(applicationName: string) {
  return createPool(testDatabaseUrl(applicationName));
}

export async function assertTestDatabase(pool: Pool) {
  const { rows: [row] } = await pool.query<{ database: string; version: number }>(`
    SELECT current_database() AS database, current_setting('server_version_num')::integer AS version
  `);
  if (!row.database.endsWith('_test') || Math.floor(row.version / 10000) !== 17) {
    throw new Error('Tests require a dedicated PostgreSQL 17 database ending in _test.');
  }
}

export async function resetFixtures(pool: Pool) {
  await assertTestDatabase(pool);
  await migrate(pool);
  await pool.query('TRUNCATE stock_movements, order_items, orders, inventory RESTART IDENTITY');
  await seed(pool);
}

export async function snapshot(pool: Pool) {
  const { rows: [row] } = await pool.query(`
    SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY sku_id), '[]') FROM inventory i) AS inventory,
      (SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY id), '[]') FROM orders o) AS orders,
      (SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY order_id, sku_id), '[]') FROM order_items l) AS items,
      (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY id), '[]') FROM stock_movements m) AS movements
  `);
  return row;
}

export async function reconciliation(pool: Pool) {
  const { rows } = await pool.query(`
    SELECT i.sku_id FROM inventory i
    LEFT JOIN (
      SELECT sku_id, sum(on_hand_delta) AS on_hand, sum(reserved_delta) AS reserved
      FROM stock_movements GROUP BY sku_id
    ) ledger USING (sku_id)
    LEFT JOIN (
      SELECT sku_id, sum(quantity) AS reserved FROM order_items
      JOIN orders ON orders.id = order_items.order_id
      WHERE orders.status = 'RESERVED' GROUP BY sku_id
    ) open_orders USING (sku_id)
    WHERE ledger.sku_id IS NULL OR i.on_hand <> ledger.on_hand
      OR i.reserved <> ledger.reserved OR i.reserved <> coalesce(open_orders.reserved, 0)
  `);
  return rows;
}
