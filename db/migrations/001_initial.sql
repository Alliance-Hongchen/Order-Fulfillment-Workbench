CREATE TABLE inventory (
  sku_id integer PRIMARY KEY CHECK (sku_id > 0),
  sku_code text NOT NULL UNIQUE,
  name text NOT NULL,
  on_hand integer NOT NULL CHECK (on_hand >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL CHECK (status IN ('RESERVED', 'CANCELLED', 'FULFILLED')),
  request_key text NOT NULL UNIQUE,
  request_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finalized_at timestamptz,
  CHECK ((status = 'RESERVED') = (finalized_at IS NULL))
);

CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders (id),
  sku_id integer NOT NULL REFERENCES inventory (sku_id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  PRIMARY KEY (order_id, sku_id)
);

CREATE TABLE stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku_id integer NOT NULL REFERENCES inventory (sku_id),
  order_id uuid,
  kind text NOT NULL,
  on_hand_delta integer NOT NULL,
  reserved_delta integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (order_id, sku_id) REFERENCES order_items (order_id, sku_id),
  UNIQUE (order_id, sku_id, kind),
  CHECK (
    (kind = 'OPENING' AND order_id IS NULL AND on_hand_delta >= 0 AND reserved_delta = 0)
    OR (kind = 'RESERVE' AND order_id IS NOT NULL AND on_hand_delta = 0 AND reserved_delta > 0)
    OR (kind = 'RELEASE' AND order_id IS NOT NULL AND on_hand_delta = 0 AND reserved_delta < 0)
    OR (kind = 'SHIP' AND order_id IS NOT NULL AND on_hand_delta < 0 AND reserved_delta = on_hand_delta)
  )
);

CREATE UNIQUE INDEX stock_movements_one_opening ON stock_movements (sku_id) WHERE kind = 'OPENING';
CREATE INDEX stock_movements_sku_time ON stock_movements (sku_id, created_at DESC, id DESC);
CREATE INDEX stock_movements_order_time ON stock_movements (order_id, created_at DESC, id DESC) WHERE order_id IS NOT NULL;
CREATE INDEX orders_time ON orders (created_at DESC, id DESC);
CREATE INDEX orders_status_time ON orders (status, created_at DESC, id DESC);
