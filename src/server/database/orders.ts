import type { Pool, PoolClient } from 'pg';
import type {
  CreateLine, InventoryRow, OrderDetail, OrderStatus, OrderSummary, StockMovement, TerminalStatus,
} from '../../shared/contracts.js';

const skuColumns = 'i.sku_id AS "skuId", i.sku_code AS "skuCode", i.name';
const inventoryColumns = `${skuColumns}, i.on_hand AS "onHand", i.reserved,
  i.on_hand - i.reserved AS available`;
const orderColumns = `o.id AS "orderId", o.status, o.created_at AS "createdAt", o.finalized_at AS "finalizedAt",
  (SELECT count(*)::integer FROM order_items WHERE order_id = o.id) AS "lineCount"`;
const movementColumns = `${skuColumns}, m.id::text AS "movementId", m.order_id AS "orderId",
  m.kind, m.on_hand_delta AS "onHandDelta", m.reserved_delta AS "reservedDelta", m.created_at AS "createdAt"`;

export async function checkSchema(pool: Pool) {
  const result = await pool.query<{ ready: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '001_initial.sql')
      AND to_regclass('inventory') IS NOT NULL
      AND to_regclass('orders') IS NOT NULL
      AND to_regclass('order_items') IS NOT NULL
      AND to_regclass('stock_movements') IS NOT NULL AS ready`);
  return result.rows[0].ready;
}

export async function listInventory(pool: Pool, search: string, limit: number) {
  const result = await pool.query<InventoryRow>(`
    SELECT ${inventoryColumns} FROM inventory i
    WHERE $1 = '' OR strpos(lower(i.sku_code), lower($1)) > 0 OR strpos(lower(i.name), lower($1)) > 0
    ORDER BY i.sku_code, i.sku_id LIMIT $2`, [search, limit]);
  return result.rows;
}

export async function skuMovements(pool: Pool, skuId: number, limit: number) {
  const result = await pool.query<{ movements: StockMovement[] }>(`
    SELECT COALESCE((
      SELECT jsonb_agg(to_jsonb(entries) - 'sort_id' ORDER BY entries."createdAt" DESC, entries.sort_id DESC)
      FROM (
        SELECT ${movementColumns}, m.id AS sort_id FROM stock_movements m
        WHERE m.sku_id = i.sku_id ORDER BY m.created_at DESC, m.id DESC LIMIT $2
      ) entries
    ), '[]'::jsonb) AS movements
    FROM inventory i WHERE i.sku_id = $1`, [skuId, limit]);
  return result.rows[0]?.movements;
}

export async function listOrders(pool: Pool, status: OrderStatus | null, limit: number) {
  const result = await pool.query<OrderSummary>(`
    SELECT ${orderColumns} FROM orders o
    WHERE ($1::text IS NULL OR o.status = $1)
    ORDER BY o.created_at DESC, o.id DESC LIMIT $2`, [status, limit]);
  return result.rows;
}

export async function getOrder(pool: Pool, id: string) {
  const result = await pool.query<OrderDetail>(`
    SELECT ${orderColumns},
      COALESCE((
        SELECT jsonb_agg(to_jsonb(lines) ORDER BY lines."skuId")
        FROM (
          SELECT ${skuColumns}, oi.quantity FROM order_items oi
          JOIN inventory i ON i.sku_id = oi.sku_id WHERE oi.order_id = o.id
        ) lines
      ), '[]'::jsonb) AS items,
      COALESCE((
        SELECT jsonb_agg(to_jsonb(entries) - 'sort_id' ORDER BY entries."createdAt" DESC, entries.sort_id DESC)
        FROM (
          SELECT ${movementColumns}, m.id AS sort_id FROM stock_movements m
          JOIN inventory i ON i.sku_id = m.sku_id WHERE m.order_id = o.id
        ) entries
      ), '[]'::jsonb) AS movements
    FROM orders o WHERE o.id = $1`, [id]);
  return result.rows[0];
}

export async function claimOrder(client: PoolClient, key: string, fingerprint: string) {
  const result = await client.query<{ id: string }>(`
    INSERT INTO orders (status, request_key, request_fingerprint)
    VALUES ('RESERVED', $1, $2) ON CONFLICT (request_key) DO NOTHING RETURNING id`, [key, fingerprint]);
  return result.rows[0]?.id;
}

export async function findClaim(client: PoolClient, key: string) {
  const result = await client.query<{ id: string; request_fingerprint: string }>(
    'SELECT id, request_fingerprint FROM orders WHERE request_key = $1', [key],
  );
  return result.rows[0];
}

export async function lockInventory(client: PoolClient, skuIds: number[]) {
  const result = await client.query<InventoryRow>(`
    SELECT ${inventoryColumns} FROM inventory i
    WHERE i.sku_id = ANY($1::integer[]) ORDER BY i.sku_id FOR UPDATE`, [skuIds]);
  return result.rows;
}

export async function lockOrder(client: PoolClient, id: string) {
  const result = await client.query<{ status: OrderStatus }>(
    'SELECT status FROM orders WHERE id = $1 FOR UPDATE', [id],
  );
  return result.rows[0];
}

export async function getOrderLines(client: PoolClient, id: string) {
  const result = await client.query<CreateLine>(
    'SELECT sku_id AS "skuId", quantity FROM order_items WHERE order_id = $1 ORDER BY sku_id', [id],
  );
  return result.rows;
}

export async function insertLine(client: PoolClient, id: string, line: CreateLine) {
  await client.query('INSERT INTO order_items (order_id, sku_id, quantity) VALUES ($1, $2, $3)',
    [id, line.skuId, line.quantity]);
}

export async function finalizeOrder(client: PoolClient, id: string, status: TerminalStatus) {
  await client.query('UPDATE orders SET status = $2, finalized_at = clock_timestamp() WHERE id = $1', [id, status]);
}

export async function recordMovement(
  client: PoolClient, id: string, line: CreateLine, kind: 'RESERVE' | 'RELEASE' | 'SHIP',
) {
  const onHand = kind === 'SHIP' ? -line.quantity : 0;
  const reserved = kind === 'RESERVE' ? line.quantity : -line.quantity;
  await client.query('UPDATE inventory SET on_hand = on_hand + $2, reserved = reserved + $3 WHERE sku_id = $1',
    [line.skuId, onHand, reserved]);
  await client.query(`
    INSERT INTO stock_movements (order_id, sku_id, kind, on_hand_delta, reserved_delta)
    VALUES ($1, $2, $3, $4, $5)`, [id, line.skuId, kind, onHand, reserved]);
}
