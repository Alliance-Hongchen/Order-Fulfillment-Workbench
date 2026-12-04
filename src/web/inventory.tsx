import { useLayoutEffect, useRef, useState } from 'react';
import type { InventoryRow, Sku, StockMovement } from '../shared/contracts.js';
import { useResource } from './api.js';
import { Load, MovementTable, PageHeader } from './components.js';

function History({ sku, revision, refresh, close }: { sku: Sku; revision: number; refresh: () => void; close: () => void }) {
  const history = useResource<StockMovement[]>('/inventory/' + sku.skuId + '/movements', revision);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  }, [sku.skuId]);

  return <section id="inventory-movement-panel" className="panel" aria-labelledby="movement-title">
    <div className="panel-heading with-action">
      <div><h2 id="movement-title" ref={heading} tabIndex={-1}>Stock movements</h2><p>{sku.name} <span className="mono">· {sku.skuCode}</span></p></div>
      <button type="button" onClick={close}>Close history</button>
    </div>
    <Load result={history} retry={refresh}>{(data) => <MovementTable movements={data} bySku />}</Load>
  </section>;
}

export function Inventory({ revision, refresh }: { revision: number; refresh: () => void }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Sku>();
  const [canScroll, setCanScroll] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const tableViewport = useRef<HTMLDivElement>(null);
  const inventory = useResource<InventoryRow[]>('/inventory?limit=100&search=' + encodeURIComponent(search.trim()), revision);
  const hasRows = !inventory.loading && 'data' in inventory && inventory.data.length > 0;

  useLayoutEffect(() => {
    const viewport = tableViewport.current;
    const table = viewport?.querySelector('table');
    if (!viewport || !table) return;
    const measure = () => setCanScroll(viewport.scrollWidth > viewport.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(viewport);
    observer.observe(table);
    return () => observer.disconnect();
  }, [hasRows]);

  function closeHistory() {
    const opener = tableViewport.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    setSelected(undefined);
    (opener ?? searchInput.current)?.focus();
  }

  return <>
    <PageHeader title="Inventory" description="Monitor stock balances and trace each movement." />
    <Load result={inventory} retry={refresh}>{(rows) => <div className="metrics" aria-label="Inventory totals">
      <div className="metric"><span>Listed SKUs</span><strong>{rows.length}</strong></div>
      <div className="metric"><span>Available units</span><strong>{rows.reduce((total, sku) => total + sku.available, 0)}</strong></div>
      <div className="metric"><span>Reserved units</span><strong>{rows.reduce((total, sku) => total + sku.reserved, 0)}</strong></div>
    </div>}</Load>
    <section className="panel" aria-labelledby="inventory-title">
      <div className="panel-heading with-action">
        <div><h2 id="inventory-title">Stock levels</h2><p>Available = on hand − reserved</p></div>
        <div className="field search">
          <label htmlFor="sku-search">Search inventory</label>
          <input id="sku-search" ref={searchInput} type="search" maxLength={100} placeholder="SKU code or item name" value={search}
            onChange={(event) => { setSearch(event.target.value); setSelected(undefined); }} />
        </div>
      </div>
      <Load result={inventory} retry={refresh}>{(rows) => rows.length ? <>
        {canScroll && <p className="table-scroll-hint" id="inventory-scroll-hint">Scroll sideways to see Available and History.</p>}
        <div className="table-scroll inventory-table-viewport" ref={tableViewport}
          tabIndex={canScroll ? 0 : undefined} role={canScroll ? 'region' : undefined}
          aria-label={canScroll ? 'Scrollable stock levels' : undefined}
          aria-describedby={canScroll ? 'inventory-scroll-hint' : undefined}>
          <table aria-label="Inventory stock levels"><thead><tr>
            <th scope="col">SKU</th><th scope="col">Item</th><th scope="col" className="number">On hand</th>
            <th scope="col" className="number">Reserved</th><th scope="col" className="number">Available</th><th scope="col">History</th>
          </tr></thead><tbody>{rows.map((sku) => <tr key={sku.skuId} className={selected?.skuId === sku.skuId ? 'selected-row' : ''}>
            <td className="mono">{sku.skuCode}</td><td className="emphasis">{sku.name}</td>
            <td className="number">{sku.onHand}</td><td className="number">{sku.reserved}</td>
            <td className="number"><span className={sku.available > 0 ? 'stock-count' : 'stock-count empty-stock'}>{sku.available}</span></td>
            <td><button className="text-button" type="button" aria-expanded={selected?.skuId === sku.skuId}
              aria-controls={selected?.skuId === sku.skuId ? 'inventory-movement-panel' : undefined}
              aria-label={'View movements for ' + sku.skuCode} onClick={() => {
                if (selected?.skuId === sku.skuId) {
                  closeHistory();
                  return;
                }
                setSelected(sku);
              }}>
              View movements <span aria-hidden="true">↗</span></button></td>
          </tr>)}</tbody></table>
        </div>
      </> : <p className="panel-message" role="status">No SKUs match this search.</p>}</Load>
    </section>
    {selected && <History sku={selected} revision={revision} refresh={refresh} close={closeHistory} />}
  </>;
}
