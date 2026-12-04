import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CreateOrder, useOrderDraft } from './create-order.js';
import { Inventory } from './inventory.js';
import { Link, NavigationContext, readPath, useLocation } from './navigation.js';
import { Order, Orders } from './orders.js';
import './style.css';

const newOrderPath = '/orders/new';

function App() {
  const { path, navigate } = useLocation();
  const [revision, setRevision] = useState(0);
  const [created, setCreated] = useState<{ id: string; background: boolean }>();
  const main = useRef<HTMLElement>(null);
  const previous = useRef(path);
  const refresh = useCallback(() => setRevision((current) => current + 1), []);
  const ordersActive = path.startsWith('/orders');
  const createdPath = created && '/orders/' + created.id;
  const draft = useOrderDraft((id) => {
    const onNewOrderPage = readPath() === newOrderPath;
    setCreated({ id, background: !onNewOrderPage });
    if (onNewOrderPage) navigate('/orders/' + id, true);
  }, refresh);

  useEffect(() => {
    if (previous.current !== path) main.current?.focus();
    previous.current = path;
  }, [path]);

  let screen;
  if (path === '/orders') screen = <Orders revision={revision} refresh={refresh} />;
  else if (path === newOrderPath) screen = <CreateOrder draft={draft} revision={revision} refresh={refresh} />;
  else if (ordersActive) {
    const id = path.slice('/orders/'.length);
    screen = <Order key={id} id={id} revision={revision} refresh={refresh} created={created?.id === id} />;
  } else screen = <Inventory revision={revision} refresh={refresh} />;

  return <NavigationContext.Provider value={navigate}>
    <a className="skip-link" href="#main">Skip to content</a>
    <div className="layout">
      <aside className="rail">
        <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
          <div><strong>Fulfillment</strong><small>Workbench</small></div></div>
        <nav aria-label="Main navigation">
          <Link href="/inventory" className={!ordersActive ? 'active' : ''} aria-current={!ordersActive ? 'page' : undefined}>
            <span className="nav-glyph inventory-glyph" aria-hidden="true" />Inventory
          </Link>
          <Link href="/orders" className={ordersActive ? 'active' : ''} aria-current={ordersActive ? 'page' : undefined}>
            <span className="nav-glyph orders-glyph" aria-hidden="true" />Orders
          </Link>
        </nav>
        <div className="warehouse"><span aria-hidden="true" /> <div><strong>Demo warehouse</strong><small>Synthetic inventory</small></div></div>
      </aside>
      <div className="workspace">
        <div className="topbar"><span>Order Fulfillment Workbench</span></div>
        <main id="main" ref={main} tabIndex={-1}>
          <div role="status">
            {created?.background && createdPath && path !== createdPath && <p className="notice success">
              Order accepted. <Link href={createdPath}>Open order {created.id.slice(0, 8)}</Link>
            </p>}
          </div>
          {screen}
        </main>
      </div>
    </div>
  </NavigationContext.Provider>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
