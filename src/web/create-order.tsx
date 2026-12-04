import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { orderLimits } from '../shared/contracts.js';
import type { CreateLine, InventoryRow, StockShortage } from '../shared/contracts.js';
import { ApiError, api, useResource } from './api.js';
import { Load, PageHeader } from './components.js';
import { Link } from './navigation.js';

const storageKey = 'ofw.pending-order.v1';
interface Pending { key: string; items: CreateLine[] }
interface DraftLine { id: number; skuId: string; quantity: string }
interface FormProblem { text: string; shortages?: StockShortage[] }

function readPending(): Pending | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    if (!value || typeof value !== 'object' || !('key' in value) || typeof value.key !== 'string' ||
        !('items' in value) || !Array.isArray(value.items) || value.items.length < 1 ||
        value.items.length > orderLimits.maxLines) return null;
    if (!value.items.every((line) => line && Number.isInteger(line.skuId) && line.skuId > 0 &&
        Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= orderLimits.maxQuantity)) return null;
    return { key: value.key, items: value.items };
  } catch {
    return null;
  }
}

const blankLine = (id: number): DraftLine => ({ id, skuId: '', quantity: '1' });

export function useOrderDraft(onSuccess: (id: string) => void, refresh: () => void) {
  const [pending, setPending] = useState(readPending);
  const [lines, setLines] = useState<DraftLine[]>(() => pending?.items.map((line, index) => ({
    id: index + 1, skuId: String(line.skuId), quantity: String(line.quantity),
  })) ?? [blankLine(1)]);
  const nextId = useRef(lines.length + 1);
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<FormProblem>();

  function updateLine(id: number, change: Partial<Omit<DraftLine, 'id'>>) {
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...change } : line));
  }

  function addLine() {
    const newLine = blankLine(nextId.current++);
    setLines((current) => [...current, newLine]);
  }

  function removeLine(id: number) {
    setLines((current) => current.filter((line) => line.id !== id));
  }

  function forgetPending() {
    sessionStorage.removeItem(storageKey);
    setPending(null);
    setLeaving(false);
  }

  function startFresh() {
    if (busy.current) return;
    try {
      forgetPending();
      setLines([blankLine(nextId.current++)]);
      setProblem(undefined);
      refresh();
    } catch {
      setProblem({ text: 'The pending request could not be cleared in this browser.' });
    }
  }

  async function submit() {
    if (busy.current || leaving) return;
    let attempt = pending;
    if (!attempt) {
      const items = lines.map((line) => ({ skuId: Number(line.skuId), quantity: Number(line.quantity) }));
      if (items.some(({ skuId, quantity }) => !skuId || !Number.isInteger(quantity) ||
          quantity < 1 || quantity > orderLimits.maxQuantity)) {
        setProblem({ text: 'Choose a SKU and enter a whole quantity from 1 to 10,000 for every line.' });
        return;
      }
      if (new Set(items.map((item) => item.skuId)).size !== items.length) {
        setProblem({ text: 'Select each SKU only once per order.' });
        return;
      }
      attempt = { key: crypto.randomUUID(), items };
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(attempt));
      } catch {
        setProblem({ text: 'Enable session storage to save the request for recovery before placing this order.' });
        return;
      }
      setPending(attempt);
    }

    busy.current = true;
    setSubmitting(true);
    setProblem(undefined);
    try {
      const result = await api<{ orderId: string }>('/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
        body: JSON.stringify({ items: attempt.items }),
      });
      if (typeof result.orderId !== 'string' || !result.orderId) throw new Error('Missing order ID');
      forgetPending();
      setLines([blankLine(nextId.current++)]);
      refresh();
      onSuccess(result.orderId);
    } catch (error) {
      if (error instanceof ApiError && [400, 404, 409].includes(error.status)) {
        forgetPending();
        setProblem({ text: error.message, shortages: error.problem.details?.shortages });
        refresh();
      } else {
        setProblem({ text: 'The result could not be confirmed. Retry the saved request to recover the order reference.' });
      }
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  return { lines, pending, submitting, leaving, setLeaving, problem, addLine, removeLine, updateLine, startFresh, submit };
}

export function CreateOrder({ draft, revision, refresh }: {
  draft: ReturnType<typeof useOrderDraft>; revision: number; refresh: () => void;
}) {
  const inventory = useResource<InventoryRow[]>('/inventory?limit=100', revision);
  const rows = !inventory.loading && 'data' in inventory ? inventory.data : [];
  const [lastCatalog, setLastCatalog] = useState<InventoryRow[]>([]);
  if (rows.length && rows !== lastCatalog) setLastCatalog(rows);
  const catalog = rows.length ? rows : lastCatalog;
  const locked = !!draft.pending || draft.submitting;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void draft.submit();
  }

  return <>
    <Link className="back-link" href="/orders">← All orders</Link>
    <PageHeader title="New order" description="Choose distinct SKUs and quantities to reserve stock." />
    {draft.problem && <div role="alert" className="notice danger"><strong>{draft.problem.text}</strong>
      {!!draft.problem.shortages?.length && <ul>{draft.problem.shortages.map((sku) =>
        <li key={sku.skuId}>{sku.skuCode} — {sku.name}. Requested {sku.requested}, available {sku.available}.</li>)}</ul>}
    </div>}
    {draft.pending && !draft.submitting && <div className="notice warning">
      <p role="status">There is a saved request awaiting confirmation. Retry to send its original lines and key.</p>
      {!draft.leaving && <button type="button" onClick={() => draft.setLeaving(true)}>Start a new order</button>}
      {draft.leaving && <div>
        <p role="alert"><strong>The earlier order may have been accepted.</strong> Starting a new order clears this saved request. The next submission uses a new key.</p>
        <div className="inline-actions">
          <button type="button" onClick={draft.startFresh}>Discard saved request</button>
          <button type="button" onClick={() => draft.setLeaving(false)}>Keep saved request</button>
        </div>
      </div>}
    </div>}
    <form className="panel order-form" onSubmit={submit}>
      <div className="panel-heading"><h2>Order lines</h2><p>Up to {orderLimits.maxLines} SKUs per order.</p></div>
      {(inventory.loading || 'error' in inventory || !rows.length) && <Load result={inventory} retry={refresh}>
        {() => <p className="panel-message" role="status">No SKUs are available in the catalog.</p>}
      </Load>}
      <div className="form-lines">
        {draft.lines.map((line, index) => {
          const item = catalog.find((sku) => String(sku.skuId) === line.skuId);
          const number = index + 1;
          return <fieldset key={line.id}>
            <legend>Line {number}</legend>
            <div className="line-fields">
              <div className="field">
                <label htmlFor={'sku-' + line.id}>SKU <span className="sr-only">for line {number}</span></label>
                <select id={'sku-' + line.id} value={line.skuId} required disabled={locked}
                  onChange={(event) => draft.updateLine(line.id, { skuId: event.target.value })}>
                  <option value="">Select a SKU</option>
                  {line.skuId && !item && <option value={line.skuId}>SKU ID {line.skuId}</option>}
                  {catalog.map((sku) => <option value={sku.skuId} key={sku.skuId}>{sku.skuCode} — {sku.name}</option>)}
                </select>
                {item && <span className="availability" aria-live="polite">{item.available} available · {item.onHand} on hand</span>}
              </div>
              <div className="field">
                <label htmlFor={'quantity-' + line.id}>Quantity <span className="sr-only">for line {number}</span></label>
                <input id={'quantity-' + line.id} type="number" min={1} max={orderLimits.maxQuantity} step={1} required
                  disabled={locked} value={line.quantity}
                  onChange={(event) => draft.updateLine(line.id, { quantity: event.target.value })} />
              </div>
              {draft.lines.length > 1 && <button className="remove-line" type="button" disabled={locked}
                aria-label={'Remove line ' + number} onClick={() => draft.removeLine(line.id)}>Remove</button>}
            </div>
          </fieldset>;
        })}
        {!locked && <button className="add-line" type="button" disabled={draft.lines.length >= orderLimits.maxLines}
          onClick={draft.addLine}>+ Add line</button>}
      </div>
      <div className="panel-actions">
        <span role="status">{draft.submitting ? 'Submitting order…' : ''}</span>
        <button className="primary" type="submit" disabled={draft.submitting || draft.leaving || (!draft.pending && !catalog.length)}>
          {draft.submitting ? 'Submitting…' : draft.pending ? 'Retry saved request' : 'Place order'}
        </button>
      </div>
    </form>
  </>;
}
