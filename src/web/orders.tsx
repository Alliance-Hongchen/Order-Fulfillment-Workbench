import { useRef, useState } from 'react';
import { orderStatuses } from '../shared/contracts.js';
import type { OrderDetail, OrderSummary, TerminalStatus } from '../shared/contracts.js';
import { ApiError, api, useResource } from './api.js';
import { Load, MovementTable, PageHeader, Status, Timestamp, statusLabels } from './components.js';
import { Link } from './navigation.js';

export function Orders({ revision, refresh }: { revision: number; refresh: () => void }) {
  const [status, setStatus] = useState('');
  const result = useResource<OrderSummary[]>('/orders?limit=100' + (status ? '&status=' + status : ''), revision);
  return <>
    <PageHeader title="Orders" description="Reserve stock, manage reservations, and confirm shipments."
      action={<Link className="button primary" href="/orders/new">+ New order</Link>} />
    <section className="panel" aria-labelledby="orders-title">
      <div className="panel-heading with-action">
        <div><h2 id="orders-title">Order list</h2></div>
        <div className="field">
          <label htmlFor="order-status">Order status</label>
          <select id="order-status" value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {orderStatuses.map((value) => <option key={value} value={value}>{statusLabels[value]}</option>)}
          </select>
        </div>
      </div>
      <Load result={result} retry={refresh}>{(orders) => orders.length ? <div className="table-scroll">
        <table aria-label="Orders"><thead><tr><th scope="col">Order reference</th><th scope="col">Status</th>
          <th scope="col" className="number">Lines</th><th scope="col">Created</th><th scope="col">Finalized</th></tr></thead>
          <tbody>{orders.map((order) => <tr key={order.orderId}>
            <td><Link className="mono" href={'/orders/' + order.orderId} aria-label={'Open order ' + order.orderId}>
              {order.orderId.slice(0, 8)} <span aria-hidden="true">↗</span></Link></td>
            <td><Status status={order.status} /></td><td className="number">{order.lineCount}</td>
            <td><Timestamp value={order.createdAt} /></td>
            <td>{order.finalizedAt ? <Timestamp value={order.finalizedAt} /> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="panel-message" role="status">{status ? 'No orders match this status.' : 'No orders yet. Create an order to reserve stock.'}</p>}</Load>
    </section>
  </>;
}

export function Order({ id, revision, refresh, created }: { id: string; revision: number; refresh: () => void; created: boolean }) {
  const detail = useResource<OrderDetail>('/orders/' + encodeURIComponent(id), revision);
  const busy = useRef(false);
  const [pending, setPending] = useState<TerminalStatus>();
  const [message, setMessage] = useState<{ error: boolean; text: string }>();

  async function transition(target: TerminalStatus) {
    if (busy.current) return;
    busy.current = true;
    setPending(target);
    setMessage(undefined);
    try {
      await api('/orders/' + id + (target === 'CANCELLED' ? '/cancel' : '/fulfill'), { method: 'POST' });
      setMessage({ error: false, text: target === 'CANCELLED' ? 'Order cancelled. Reserved stock was released.' : 'Shipment confirmed.' });
    } catch (error) {
      setMessage({ error: true, text: error instanceof ApiError ? error.message : 'The result could not be confirmed. Review the latest order status.' });
    } finally {
      refresh();
      busy.current = false;
      setPending(undefined);
    }
  }

  return <>
    <Link className="back-link" href="/orders">← All orders</Link>
    <PageHeader title={'Order ' + id.slice(0, 8)} description="Review order lines, status and associated stock movements." />
    {message ? <p className={'notice ' + (message.error ? 'danger' : 'success')} role={message.error ? 'alert' : 'status'}>{message.text}</p>
      : created && <p role="status" className="notice success">Order accepted. This is your order reference.</p>}
    <Load result={detail} retry={refresh}>{(order) => <>
      <section className="panel" aria-label="Order overview">
        <div className="panel-heading with-action">
          <div><h2>Order summary</h2><p className="mono order-reference">{order.orderId}</p></div>
          <Status status={order.status} />
        </div>
        <dl className="order-meta">
          <div><dt>Created</dt><dd><Timestamp value={order.createdAt} /></dd></div>
          <div><dt>Finalized</dt><dd>{order.finalizedAt ? <Timestamp value={order.finalizedAt} /> : 'Pending'}</dd></div>
          <div><dt>Distinct SKUs</dt><dd>{order.lineCount}</dd></div>
        </dl>
        {order.status === 'RESERVED' && <div className="panel-actions">
          <button type="button" className="danger-button" disabled={!!pending}
            onClick={() => void transition('CANCELLED')}>{pending === 'CANCELLED' ? 'Cancelling…' : 'Cancel order'}</button>
          <button type="button" className="primary" disabled={!!pending}
            onClick={() => void transition('FULFILLED')}>{pending === 'FULFILLED' ? 'Confirming…' : 'Confirm shipment'}</button>
        </div>}
      </section>
      <section className="panel" aria-labelledby="lines-title"><div className="panel-heading"><h2 id="lines-title">Order lines</h2></div>
        <div className="table-scroll"><table aria-label="Order lines">
          <thead><tr><th scope="col">SKU</th><th scope="col">Item</th><th scope="col" className="number">Quantity</th></tr></thead>
          <tbody>{order.items.map((item) => <tr key={item.skuId}>
            <td className="mono">{item.skuCode}</td><td className="emphasis">{item.name}</td><td className="number">{item.quantity}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
      <section className="panel" aria-labelledby="ledger-title"><div className="panel-heading"><h2 id="ledger-title">Stock movements</h2></div>
        <MovementTable movements={order.movements} />
      </section>
    </>}</Load>
  </>;
}
