import { expect, test } from '@playwright/test';
import type { Page, Request } from '@playwright/test';
import { createTestPool, reconciliation, resetFixtures } from '../support/database.js';

const db = createTestPool('ofw_e2e_assertions');
const post = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/orders';

test.beforeEach(async () => { await resetFixtures(db); });
test.afterEach(async () => { expect(await reconciliation(db)).toEqual([]); });
test.afterAll(async () => { await db.end(); });

async function pick(page: Page, line: number, sku: string, quantity: number) {
  await page.getByLabel('SKU for line ' + line).selectOption(sku);
  await page.getByLabel('Quantity for line ' + line).fill(String(quantity));
}

test('T8 / reserve two SKUs, confirm shipment, and inspect order and inventory history', async ({ page, request }) => {
  expect((await page.goto('/orders'))?.status()).toBe(200);
  await expect(page.getByText('No orders yet.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'New order' }).click();
  await pick(page, 1, '1', 2);
  await page.getByRole('button', { name: 'Add line' }).click();
  await pick(page, 2, '2', 3);

  const creation = page.waitForResponse((response) => post(response.request()));
  await page.getByRole('button', { name: 'Place order' }).click();
  const response = await creation;
  expect(response.status()).toBe(201);
  expect(response.headers()['x-request-id']).toBeTruthy();
  const { orderId } = await response.json();
  await expect(page).toHaveURL(new RegExp('/orders/' + orderId + '$'));
  await expect(page.getByText('Order accepted.', { exact: false })).toBeVisible();
  await expect(page.getByText('Reserved', { exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Order lines' }).getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('table', { name: 'Stock movements' }).getByRole('cell', { name: 'Reservation' })).toHaveCount(2);

  await page.getByRole('link', { name: 'Inventory' }).click();
  await page.getByRole('searchbox', { name: 'Search inventory' }).fill('Canvas');
  await expect(page.getByRole('row')).toHaveCount(2);
  const tote = page.getByRole('row').filter({ hasText: 'OFW-101' });
  await expect(tote.getByRole('cell')).toHaveText(['OFW-101', 'Canvas Tote', '48', '2', '46', 'View movements ↗']);
  await page.getByRole('button', { name: 'View movements for OFW-101' }).click();
  await expect(page.getByRole('cell', { name: 'Reservation', exact: true })).toBeVisible();
  await page.getByRole('link', { name: orderId.slice(0, 8) }).click();

  const shipment = page.waitForResponse((response) => response.url().endsWith('/api/orders/' + orderId + '/fulfill'));
  await page.getByRole('button', { name: 'Confirm shipment' }).click();
  expect((await shipment).status()).toBe(200);
  await expect(page.getByText('Shipment confirmed.', { exact: true })).toBeVisible();
  await expect(page.getByText('Fulfilled', { exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Stock movements' }).getByRole('cell', { name: 'Shipment' })).toHaveCount(2);

  await page.getByRole('link', { name: 'All orders' }).click();
  await page.getByLabel('Order status').selectOption('RESERVED');
  await expect(page.getByText('No orders match this status.')).toBeVisible();
  await page.getByLabel('Order status').selectOption('FULFILLED');
  await expect(page.getByRole('link', { name: 'Open order ' + orderId })).toBeVisible();
  await page.getByRole('link', { name: 'Inventory' }).click();
  const shippedTote = page.getByRole('row').filter({ hasText: 'OFW-101' });
  await expect(shippedTote.getByRole('cell')).toHaveText(['OFW-101', 'Canvas Tote', '46', '0', '46', 'View movements ↗']);
  await page.getByRole('button', { name: 'View movements for OFW-101' }).click();
  const movements = page.getByRole('table', { name: 'Stock movements' });
  await expect(movements.getByRole('row').nth(1).getByRole('cell').nth(0)).toHaveText('Shipment');
  await expect(movements.getByRole('row').nth(1).getByRole('cell').nth(2)).toHaveText('-2');

  const second = await request.post('/api/orders', {
    headers: { 'Idempotency-Key': 't8-cancel-seed-order' }, data: { items: [{ skuId: 2, quantity: 1 }] },
  });
  expect(second.status()).toBe(201);
  const cancellable = await second.json();
  await page.goto('/orders/' + cancellable.orderId);
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByText('Order cancelled. Reserved stock was released.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Release', exact: true })).toBeVisible();
});

test('T9 / stale stock refreshes and an ambiguous create survives a page reload', async ({ page, request }) => {
  expect((await page.goto('/orders/new'))?.status()).toBe(200);
  await pick(page, 1, '3', 1);
  await expect(page.getByText('1 available · 1 on hand')).toBeVisible();

  const competing = await request.post('/api/orders', {
    headers: { 'Idempotency-Key': 't9-external-reservation' }, data: { items: [{ skuId: 3, quantity: 1 }] },
  });
  expect(competing.status()).toBe(201);
  await expect(page.getByText('1 available · 1 on hand')).toBeVisible();

  const rejection = page.waitForResponse((response) => post(response.request()));
  await page.getByRole('button', { name: 'Place order' }).click();
  const short = await rejection;
  expect(short.status()).toBe(409);
  expect(await short.json()).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: {
    shortages: [{ skuCode: 'OFW-103', requested: 1, available: 0 }],
  } });
  await expect(page.getByRole('alert')).toContainText('OFW-103 — Pocket Notebook. Requested 1, available 0.');
  await expect(page.getByText('0 available · 1 on hand')).toBeVisible();
  await expect(page.getByLabel('SKU for line 1')).toHaveValue('3');
  await expect(page.getByLabel('Quantity for line 1')).toHaveValue('1');

  await pick(page, 1, '4', 2);
  const committed = Promise.withResolvers<{ id: string; key: string; payload: unknown }>();
  const dropResponse = Promise.withResolvers<void>();
  await page.route('**/api/orders', async (route) => {
    if (!post(route.request())) {
      await route.continue();
      return;
    }
    // The real Express API commits. Only the response delivery to the browser is interrupted.
    const actual = await route.fetch();
    if (actual.status() !== 201) {
      committed.reject(new Error('The real API did not create the recovery order'));
      await route.fulfill({ response: actual });
      return;
    }
    committed.resolve({
      id: (await actual.json()).orderId,
      key: route.request().headers()['idempotency-key'],
      payload: route.request().postDataJSON(),
    });
    await dropResponse.promise;
    await route.abort('connectionreset');
  });

  await page.getByRole('button', { name: 'Place order' }).click();
  const original = await committed.promise;
  try {
    await expect(page.getByRole('button', { name: 'Submitting…' })).toBeDisabled();
    expect(original.key).not.toBe(short.request().headers()['idempotency-key']);
    expect(original.payload).toEqual({ items: [{ skuId: 4, quantity: 2 }] });
    expect((await request.get('/api/orders/' + original.id)).status()).toBe(200);
  } finally {
    dropResponse.resolve();
  }
  await expect(page.getByRole('alert')).toContainText('The result could not be confirmed.');
  await page.unroute('**/api/orders');
  await page.reload();
  await expect(page.getByText('There is a saved request awaiting confirmation.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('SKU for line 1')).toBeDisabled();
  await expect(page.getByLabel('SKU for line 1')).toHaveValue('4');
  await expect(page.getByLabel('Quantity for line 1')).toHaveValue('2');
  await page.getByRole('button', { name: 'Start a new order' }).click();
  await expect(page.getByRole('alert')).toContainText('The earlier order may have been accepted.');
  await page.getByRole('button', { name: 'Keep saved request' }).click();

  const replay = page.waitForResponse((response) => post(response.request()));
  await page.getByRole('button', { name: 'Retry saved request' }).click();
  const replayed = await replay;
  expect(replayed.status()).toBe(200);
  expect(replayed.request().headers()['idempotency-key']).toBe(original.key);
  expect(replayed.request().postDataJSON()).toEqual(original.payload);
  expect(await replayed.json()).toEqual({ orderId: original.id });
  await expect(page).toHaveURL(new RegExp('/orders/' + original.id + '$'));
  await expect(page.getByText('Order accepted.', { exact: false })).toBeVisible();
  const { rows } = await db.query('SELECT count(*)::int AS count FROM stock_movements WHERE order_id = $1', [original.id]);
  expect(rows[0].count).toBe(1);
});

test('order pages accept trailing slashes on direct loads, reloads and back navigation', async ({ page, request }) => {
  const created = await request.post('/api/orders', {
    headers: { 'Idempotency-Key': 'trailing-slash-order' },
    data: { items: [{ skuId: 2, quantity: 3 }] },
  });
  expect(created.status()).toBe(201);
  const { orderId } = await created.json();
  const newOrder = page.getByRole('heading', { name: 'New order', exact: true });
  const orderList = page.getByRole('heading', { name: 'Orders', exact: true });
  const orderReference = page.getByRole('region', { name: 'Order overview' }).getByText(orderId, { exact: true });
  const orderLink = page.getByRole('link', { name: 'Open order ' + orderId });

  expect((await page.goto('/orders/new/'))?.status()).toBe(200);
  await expect(newOrder).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('SKU for line 1')).toBeEnabled();
  await page.getByRole('link', { name: 'All orders' }).click();
  await expect(orderList).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/orders\/new\/$/);
  await expect(newOrder).toBeVisible();

  expect((await page.goto('/orders/'))?.status()).toBe(200);
  await expect(orderList).toBeVisible();
  await page.reload();
  await expect(orderLink).toBeVisible();
  await orderLink.click();
  await expect(orderReference).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/orders\/$/);
  await expect(orderLink).toBeVisible();

  expect((await page.goto('/orders/' + orderId + '/'))?.status()).toBe(200);
  await expect(orderReference).toBeVisible();
  await page.reload();
  await expect(orderReference).toBeVisible();
  const line = page.getByRole('table', { name: 'Order lines' }).getByRole('row').filter({ hasText: 'OFW-102' });
  await expect(line.getByRole('cell')).toHaveText(['OFW-102', 'Travel Tumbler', '3']);
  await page.getByRole('link', { name: 'All orders' }).click();
  await expect(orderList).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/orders/' + orderId + '/');
  await expect(orderReference).toBeVisible();
});

async function delayOrderResponse(page: Page, beforeSend = Promise.resolve()) {
  const committed = Promise.withResolvers<string>();
  const releaseResponse = Promise.withResolvers<void>();
  await page.route('**/api/orders', async (route) => {
    if (!post(route.request())) {
      await route.continue();
      return;
    }
    await beforeSend;
    const response = await route.fetch();
    if (response.status() !== 201) {
      committed.reject(new Error('Expected Express to create the order before releasing its response'));
      await route.fulfill({ response });
      return;
    }
    committed.resolve((await response.json()).orderId);
    await releaseResponse.promise;
    await route.fulfill({ response });
  });
  return { committed: committed.promise, releaseResponse: releaseResponse.resolve };
}

test('a delayed order success preserves navigation history and links to the committed order', async ({ page, request }) => {
  await page.goto('/orders/new/');
  await pick(page, 1, '1', 2);
  const { committed, releaseResponse } = await delayOrderResponse(page);

  let orderId: string;
  try {
    await page.getByRole('button', { name: 'Place order' }).click();
    orderId = await committed;
    await expect(page.getByRole('button', { name: 'Submitting…' })).toBeDisabled();
    expect((await request.get('/api/orders/' + orderId)).status()).toBe(200);
    await page.getByRole('link', { name: 'Inventory' }).click();
    await expect(page).toHaveURL('/inventory');
  } finally {
    releaseResponse();
  }

  await expect(page.getByText('Order accepted.', { exact: false })).toBeVisible();
  await expect(page).toHaveURL('/inventory');
  const success = page.getByRole('status').filter({ hasText: 'Order accepted.' });
  const orderLink = success.getByRole('link', { name: 'Open order ' + orderId.slice(0, 8) });
  await expect(orderLink).toHaveAttribute('href', '/orders/' + orderId);

  await page.goBack();
  await expect(page).toHaveURL('/orders/new/');
  await expect(page.getByRole('heading', { name: 'New order' })).toBeVisible();
  await expect(page.getByLabel('SKU for line 1')).toBeEnabled();
  await expect(page.getByLabel('SKU for line 1')).toHaveValue('');
  await page.goForward();
  await expect(page).toHaveURL('/inventory');
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible();

  await orderLink.click();
  await expect(page).toHaveURL('/orders/' + orderId);
  await expect(page.getByRole('region', { name: 'Order overview' }).getByText(orderId, { exact: true })).toBeVisible();
  const orders = await request.get('/api/orders');
  expect(orders.status()).toBe(200);
  expect(await orders.json()).toMatchObject([{ orderId, status: 'RESERVED' }]);
});

test('closing inventory history returns focus to the same SKU after a refresh', async ({ page }) => {
  await page.goto('/orders/new');
  await pick(page, 1, '1', 2);
  const sendOrder = Promise.withResolvers<void>();
  const { committed, releaseResponse } = await delayOrderResponse(page, sendOrder.promise);
  const row = page.getByRole('row').filter({ hasText: 'OFW-101' });
  const open = row.getByRole('button', { name: 'View movements for OFW-101' });
  const heading = page.getByRole('heading', { name: 'Stock movements', exact: true });

  try {
    await page.getByRole('button', { name: 'Place order' }).click();
    await page.getByRole('link', { name: 'Inventory' }).click();
    await expect(row.getByRole('cell')).toHaveText(['OFW-101', 'Canvas Tote', '48', '0', '48', 'View movements ↗']);
    await open.click();
    await expect(heading).toBeFocused();
    sendOrder.resolve();
    await committed;
    releaseResponse();

    await expect(page.getByRole('status').filter({ hasText: 'Order accepted.' })).toBeVisible();
    await expect(page).toHaveURL('/inventory');
    await expect(row.getByRole('cell')).toHaveText(['OFW-101', 'Canvas Tote', '48', '2', '46', 'View movements ↗']);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Close history' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(heading).toBeHidden();
    await expect(open).toBeFocused();
  } finally {
    sendOrder.resolve();
    releaseResponse();
  }
});

for (const width of [1440, 390, 320]) {
  test(`inventory history supports keyboard navigation at ${width}px`, async ({ page, request }) => {
    const created = await request.post('/api/orders', {
      headers: { 'Idempotency-Key': 'inventory-history-keyboard' },
      data: { items: [{ skuId: 1, quantity: 2 }] },
    });
    expect(created.status()).toBe(201);
    const { orderId } = await created.json();

    await page.setViewportSize({ width, height: 720 });
    await page.goto('/inventory');
    const open = page.getByRole('button', { name: 'View movements for OFW-101' });
    const hint = page.getByText('Scroll sideways to see Available and History.');
    await expect(open).toBeVisible();
    if (width === 1440) {
      await expect(hint).toBeHidden();
      await open.focus();
    } else {
      const scrollable = page.getByRole('region', { name: 'Scrollable stock levels' });
      await expect(hint).toBeVisible();
      await page.getByRole('searchbox', { name: 'Search inventory' }).focus();
      await page.keyboard.press('Tab');
      await expect(scrollable).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => scrollable.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('columnheader', { name: 'Available' })).toBeInViewport();
    }
    await expect(open).toBeFocused();
    await expect(open).toBeInViewport();
    await page.keyboard.press('Enter');

    const heading = page.getByRole('heading', { name: 'Stock movements', exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    const close = page.getByRole('button', { name: 'Close history' });
    const movementLink = page.getByRole('link', { name: orderId.slice(0, 8), exact: true });
    await expect(movementLink).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(movementLink).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(heading).toBeHidden();
    await expect(open).toBeFocused();
    await expect(open).toBeInViewport();
    await expect(open).toHaveAttribute('aria-expanded', 'false');
  });
}
