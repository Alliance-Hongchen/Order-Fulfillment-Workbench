import type { ReactNode } from 'react';
import type { OrderStatus, StockMovement } from '../shared/contracts.js';
import type { Resource } from './api.js';
import { Link } from './navigation.js';

export const statusLabels: Record<OrderStatus, string> = {
  RESERVED: 'Reserved',
  CANCELLED: 'Cancelled',
  FULFILLED: 'Fulfilled',
};

export function Status({ status }: { status: OrderStatus }) {
  return <span className={'status ' + status.toLowerCase()}>{statusLabels[status]}</span>;
}

export function PageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="page-header">
    <div><h1>{title}</h1><p>{description}</p></div>
    {action}
  </header>;
}

export function Load<T>({ result, retry, children }: { result: Resource<T>; retry: () => void; children: (data: T) => ReactNode }) {
  if (result.loading) return <p role="status" className="panel-message">Loading…</p>;
  if ('error' in result) return <div className="panel-message"><p role="alert">{result.error}</p>
    <button type="button" onClick={retry}>Try again</button></div>;
  return children(result.data);
}

export const movementLabels = {
  OPENING: 'Opening balance', RESERVE: 'Reservation', RELEASE: 'Release', SHIP: 'Shipment',
};

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

export function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{dateFormat.format(new Date(value))}</time>;
}

function delta(value: number) {
  return value > 0 ? '+' + value : String(value);
}

export function MovementTable({ movements, bySku = false }: { movements: StockMovement[]; bySku?: boolean }) {
  if (!movements.length) return <p className="panel-message">No recorded stock movements.</p>;
  return <div className="table-scroll"><table aria-label="Stock movements">
    <thead><tr><th scope="col">Movement</th><th scope="col">{bySku ? 'Order' : 'SKU'}</th>
      <th scope="col" className="number">On-hand Δ</th><th scope="col" className="number">Reserved Δ</th>
      <th scope="col">Recorded</th></tr></thead>
    <tbody>{movements.map((movement) => <tr key={movement.movementId}>
      <td className="emphasis">{movementLabels[movement.kind]}</td>
      <td>{bySku
        ? (movement.orderId ? <Link className="mono" href={'/orders/' + movement.orderId}>{movement.orderId.slice(0, 8)}</Link> : '—')
        : <><span className="emphasis">{movement.name}</span><small className="secondary mono">{movement.skuCode}</small></>}</td>
      <td className="number">{delta(movement.onHandDelta)}</td>
      <td className="number">{delta(movement.reservedDelta)}</td>
      <td><Timestamp value={movement.createdAt} /></td>
    </tr>)}</tbody>
  </table></div>;
}
