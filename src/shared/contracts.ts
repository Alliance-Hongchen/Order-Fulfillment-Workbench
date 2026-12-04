export const orderStatuses = ['RESERVED', 'CANCELLED', 'FULFILLED'] as const;
export type OrderStatus = typeof orderStatuses[number];
export type TerminalStatus = Exclude<OrderStatus, 'RESERVED'>;
export type MovementKind = 'OPENING' | 'RESERVE' | 'RELEASE' | 'SHIP';

export const orderLimits = { maxLines: 20, maxQuantity: 10_000 } as const;
export const listLimits = { default: 50, max: 100 } as const;

export interface Sku {
  skuId: number;
  skuCode: string;
  name: string;
}

export interface InventoryRow extends Sku {
  onHand: number;
  reserved: number;
  available: number;
}

export interface CreateLine {
  skuId: number;
  quantity: number;
}

export interface OrderLine extends Sku, CreateLine {}

export interface OrderSummary {
  orderId: string;
  status: OrderStatus;
  createdAt: string;
  finalizedAt: string | null;
  lineCount: number;
}

export interface StockMovement extends Sku {
  movementId: string;
  orderId: string | null;
  kind: MovementKind;
  onHandDelta: number;
  reservedDelta: number;
  createdAt: string;
}

export interface OrderDetail extends OrderSummary {
  items: OrderLine[];
  movements: StockMovement[];
}

export interface StockShortage extends Sku {
  requested: number;
  available: number;
}

export interface ApiProblem {
  code: string;
  message: string;
  requestId: string;
  details?: { shortages?: StockShortage[]; skuIds?: number[]; status?: OrderStatus };
}
