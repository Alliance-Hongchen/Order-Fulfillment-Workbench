# Order Fulfillment Workbench

[简体中文](README.zh-CN.md)

A local single-warehouse application for reserving, releasing, and shipping stock. All records are synthetic. Shipment confirmation is manual. The demo covers inventory and one order lifecycle.

## Run the demo

Start Docker with Compose, then run this from the project directory.

```sh
docker compose up --build --wait
```

Open [the workbench](http://127.0.0.1:8080). Express serves the React build and the API from the same origin. Compose waits for PostgreSQL 17 before the app runs migrations and seeds the catalog. The app port is published only on `127.0.0.1`, and PostgreSQL stays on the Compose network. Set `APP_PORT` in your shell or local `.env` to change the published port.

### Walkthrough

1. In **Inventory**, search for `OFW-101` or `Canvas Tote`. Open **View movements** to see the opening balance.
2. Under **Orders → New order**, place one order for 2 × Canvas Tote and 3 × Travel Tumbler (`OFW-102`). The order becomes **Reserved**. Inventory shows Canvas Tote at 48 on hand, 2 reserved, and 46 available.
3. Open the reservation and select **Confirm shipment**. Filter the order list by **Fulfilled**. The order and the SKU movement history show the shipment. Canvas Tote is now 46 on hand, 0 reserved, and 46 available.
4. Place another order and select **Cancel order** to release its reservation. To see shortage recovery, request two Pocket Notebooks (`OFW-103`) on a clean catalog with one available. The form shows the requested and available quantities and keeps your input.
5. After an ambiguous response, reopen or refresh **New order** in the same tab and choose **Retry saved request**. This sends the original lines and key. **Start a new order** warns that the earlier order may have been accepted and asks whether to discard the saved request.

### Reset

The commands below erase the current Compose project's named PostgreSQL volume, including its orders and movements, then recreate the eight demo SKUs and their opening balances. Use `docker compose down` without `--volumes` when you want to stop the app and keep the data.

```sh
docker compose down --volumes
docker compose up --build --wait
```

## Architecture and API

React, TypeScript and Vite build the UI. Node.js 24 LTS, Express and `pg` serve JSON and the production frontend. HTTP validation, order decisions and parameterized SQL live in separate modules under `src/server/`. Available stock is `on_hand − reserved`. Business writes change PostgreSQL orders, lines, inventory and append-only movements in one transaction on one client. Create claims the unique request key first. A conflicting insert reads the committed winner in a separate READ COMMITTED statement and compares the sorted-line fingerprint. Terminal actions lock the order first. Both paths lock inventory in ascending SKU ID order.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/health` | 200 / 503 |
| GET | `/api/inventory?search=&limit=50` | Inventory rows |
| GET | `/api/inventory/:skuId/movements?limit=50` | Latest SKU movements |
| GET | `/api/orders?status=RESERVED&limit=50` | Status-filterable order rows |
| GET | `/api/orders/:id` | Order, lines, and movements |
| POST | `/api/orders` | 201 creation or 200 replay with `{ orderId }` |
| POST | `/api/orders/:id/cancel` | 200 with `{ orderId, status }` |
| POST | `/api/orders/:id/fulfill` | 200 with `{ orderId, status }` |

Inventory searches SKU code or name, case-insensitively. List limits default to 50 and accept 1–100. Inventory sorts by SKU code and ID. Order lists and movements sort newest first, with descending ID as a tie-breaker. Order status accepts `RESERVED`, `CANCELLED` or `FULFILLED`.

For creation, send `{ "items": [{ "skuId": 1, "quantity": 2 }] }` with a single `Idempotency-Key` header. Keys accept 1–128 visible ASCII characters excluding commas. Send 1–20 distinct SKU IDs with quantities of 1–10,000. The API returns a JSON problem with `code`, `message`, `requestId` and optional `details`. Business conflicts use `INSUFFICIENT_STOCK`, `ORDER_STATE_CONFLICT` or `IDEMPOTENCY_KEY_REUSED` with HTTP 409. A shortage includes the SKU, requested quantity and available quantity.

## Develop and test

Use Node.js 24 and npm. With a separate PostgreSQL 17 development database, copy `.env.example` to `.env`, replace the `DATABASE_URL` placeholders, then run `npm ci`, `npm run db:migrate` and `npm run db:seed`. Start `npm run dev:api` and `npm run dev` in separate terminals. Open [Vite](http://127.0.0.1:5173), which proxies `/api` to Express on port 3000.

The integration and Chromium suites reset fixtures in a dedicated PostgreSQL 17 database whose name ends in `_test`. To start a fresh test database, run the following and repeat the readiness command until it reports `accepting connections`.

```sh
docker run -d --rm --name ofw-test-postgres -p 127.0.0.1:5433:5432 -e POSTGRES_USER=workbench -e POSTGRES_PASSWORD=workbench_test -e POSTGRES_DB=workbench_test postgres:17-alpine
docker exec ofw-test-postgres pg_isready -h 127.0.0.1 -U workbench -d workbench_test
```

In PowerShell, set the URL in your current terminal.

```powershell
$env:TEST_DATABASE_URL = 'postgresql://workbench:workbench_test@127.0.0.1:5433/workbench_test'
```

In Bash, set the same URL as follows.

```sh
export TEST_DATABASE_URL='postgresql://workbench:workbench_test@127.0.0.1:5433/workbench_test'
```

Run the checks sequentially when sharing a test database. On Linux hosts missing Chromium system libraries, use `npx playwright install --with-deps chromium` in place of the Chromium install command.

```sh
npm ci
npm run lint
npm run typecheck
npm run build
npm run test:unit
npm run test:integration -- --reporter=verbose --disableConsoleIntercept
npx playwright install chromium
npm run test:e2e
docker stop ofw-test-postgres
```

## Local verification

| Check | Result |
| --- | --- |
| Lint, TypeScript, and production build | Passed |
| T1 / Vitest unit | 10 passed |
| T2–T7 / real PostgreSQL 17.12 HTTP integration | 7 passed, including HTTP contract coverage |
| T8–T9 and browser regressions / Chromium against Express and PostgreSQL | 8 passed, including order navigation, inventory history at 1440, 390 and 320 px, and focus restoration after refresh |
| Clean Compose startup, app restart, demo reset | Passed. The order, balances and movements survived restart and reinitialization. Removing the isolated demo volume restored the starting catalog and eight opening movements. |

The GitHub Actions workflow runs on pull requests and pushes to `main`. It uses the npm lockfile and uploads Playwright traces when a browser test fails. Review individual results in the [Actions tab](https://github.com/Alliance-Hongchen/Order-Fulfillment-Workbench/actions).

## Screenshots

![Inventory after a two-line reservation](docs/images/inventory.png)

![Fulfilled order with shipment and reservation movements](docs/images/fulfilled-order.png)
