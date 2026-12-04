# Order Fulfillment Workbench

[English](README.md)

这是一个用于预留、释放和发出库存的本地单仓应用。所有记录均为合成数据。发货由操作员手动确认。演示覆盖库存管理和单一订单生命周期。

## 启动演示

启动 Docker 和 Compose，然后在项目目录运行以下命令。

```sh
docker compose up --build --wait
```

打开[工作台](http://127.0.0.1:8080)。Express 同源提供 React 构建和 JSON API。Compose 等待 PostgreSQL 17 就绪，随后应用执行迁移并生成演示商品。应用端口仅发布到 `127.0.0.1`，PostgreSQL 保留在 Compose 网络中。可在当前终端或本地 `.env` 中设置 `APP_PORT` 修改发布端口。

### 演示流程

1. 在 **Inventory** 搜索 `OFW-101` 或 `Canvas Tote`。打开 **View movements** 查看期初流水。
2. 在 **Orders → New order** 下单，选择 2 件 Canvas Tote 和 3 件 Travel Tumbler（`OFW-102`）。订单进入 **Reserved**，Canvas Tote 的在库量为 48、预留量为 2、可用量为 46。
3. 打开该订单并选择 **Confirm shipment**，再以 **Fulfilled** 筛选订单。订单和 SKU 流水均显示发货记录。Canvas Tote 的在库量变为 46、预留量为 0、可用量为 46。
4. 另下一单，选择 **Cancel order** 释放预留。在干净的演示数据库中可申请 2 件只有 1 件库存的 Pocket Notebook（`OFW-103`），查看缺货提示中的申请数量和可用数量。表单会保留输入。
5. 请求结果不确定时，在同一标签页打开或刷新 **New order**，选择 **Retry saved request** 以原始明细和幂等键重试。选择 **Start a new order** 时，页面会提示上一笔请求可能已被接受，并询问是否丢弃已保存的请求。

### 重置

以下命令删除当前 Compose 项目的 PostgreSQL 命名卷及其中的订单和流水，然后重建 8 个演示 SKU 和对应期初流水。仅停止应用并保留数据时，运行不带 `--volumes` 的 `docker compose down`。

```sh
docker compose down --volumes
docker compose up --build --wait
```

## 架构与 API

React、TypeScript 和 Vite 构建界面。Node.js 24 LTS、Express 和 `pg` 提供 JSON API 和生产前端。`src/server/` 中的独立模块分别处理 HTTP 校验、订单规则和参数化 SQL。可用库存等于 `on_hand − reserved`。每次业务写入均使用一个 PostgreSQL 连接，在同一事务中处理订单、明细、库存和仅追加的流水。下单先占用唯一的请求键。发生冲突时，在 READ COMMITTED 下用独立语句读取已提交订单，比较按 SKU ID 排序的明细指纹。终态操作先锁定订单。两条路径都按 SKU ID 升序锁定库存。

| 请求方法 | 路径 | 返回结果 |
| --- | --- | --- |
| GET | `/api/health` | 200 / 503 |
| GET | `/api/inventory?search=&limit=50` | 库存列表 |
| GET | `/api/inventory/:skuId/movements?limit=50` | SKU 最近的流水 |
| GET | `/api/orders?status=RESERVED&limit=50` | 可按状态筛选的订单列表 |
| GET | `/api/orders/:id` | 订单、明细和流水 |
| POST | `/api/orders` | 创建返回 201，重放返回 200，响应包含 `{ orderId }` |
| POST | `/api/orders/:id/cancel` | 返回 200 和 `{ orderId, status }` |
| POST | `/api/orders/:id/fulfill` | 返回 200 和 `{ orderId, status }` |

库存搜索匹配 SKU 编码或商品名称，忽略大小写。列表默认上限为 50，可指定 1–100。库存按 SKU 编码和 ID 排序。订单列表和流水按时间倒序，同一时间按 ID 倒序。订单状态支持 `RESERVED`、`CANCELLED` 和 `FULFILLED`。

下单请求示例为 `{ "items": [{ "skuId": 1, "quantity": 2 }] }`，并携带一个 `Idempotency-Key` 请求头。键的长度为 1–128 个可见 ASCII 字符，逗号除外。一笔订单包含 1–20 个不同的 SKU ID，各行数量为 1–10,000。API 错误包含 `code`、`message`、`requestId` 和可选 `details`。业务冲突返回 HTTP 409，错误码为 `INSUFFICIENT_STOCK`、`ORDER_STATE_CONFLICT` 或 `IDEMPOTENCY_KEY_REUSED`。缺货详情包含受影响的 SKU、申请数量和可用数量。

## 开发与测试

使用 Node.js 24 和 npm。配置独立的 PostgreSQL 17 开发库，将 `.env.example` 复制为 `.env` 并替换 `DATABASE_URL` 的占位值。执行 `npm ci`、`npm run db:migrate` 和 `npm run db:seed`。在两个终端分别启动 `npm run dev:api` 和 `npm run dev`。打开 [Vite](http://127.0.0.1:5173)，由它将 `/api` 代理到 Express 的 3000 端口。

集成与 Chromium 测试会重置专用 PostgreSQL 17 数据库中的测试数据，数据库名称须以 `_test` 结尾。使用以下命令启动一个全新的测试库，重复就绪检查，直到显示 `accepting connections`。

```sh
docker run -d --rm --name ofw-test-postgres -p 127.0.0.1:5433:5432 -e POSTGRES_USER=workbench -e POSTGRES_PASSWORD=workbench_test -e POSTGRES_DB=workbench_test postgres:17-alpine
docker exec ofw-test-postgres pg_isready -h 127.0.0.1 -U workbench -d workbench_test
```

在 PowerShell 中设置当前终端的数据库连接地址。

```powershell
$env:TEST_DATABASE_URL = 'postgresql://workbench:workbench_test@127.0.0.1:5433/workbench_test'
```

在 Bash 中使用以下命令设置同一连接地址。

```sh
export TEST_DATABASE_URL='postgresql://workbench:workbench_test@127.0.0.1:5433/workbench_test'
```

共用测试库时按顺序运行各项检查。若 Linux 缺少 Chromium 系统依赖，请用 `npx playwright install --with-deps chromium` 替代 Chromium 安装命令。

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

## 本地验证

| 检查 | 结果 |
| --- | --- |
| Lint、TypeScript、生产构建 | 通过 |
| T1 / Vitest 单元测试 | 10 项通过 |
| T2–T7 / 真实 PostgreSQL 17.12 HTTP 集成测试 | 7 项通过，含 HTTP 契约测试 |
| T8–T9 和浏览器回归 / Chromium、Express 和真实 PostgreSQL | 8 项通过，含订单导航、1440、390 和 320 像素下的库存流水键盘操作，以及刷新后的焦点恢复 |
| 干净 Compose 启动、重启应用、重置演示 | 通过。重启并重复初始化后，订单、库存和流水均保留。删除独立演示卷后，恢复初始商品和 8 条期初流水。 |

GitHub Actions 工作流在拉取请求和推送到 `main` 时运行。工作流使用 npm 锁文件，并在浏览器测试失败时上传 Playwright 追踪文件。可在 [Actions 页面](https://github.com/Alliance-Hongchen/Order-Fulfillment-Workbench/actions) 查看每次运行的结果。

## 截图

![多商品订单预留后的库存](docs/images/inventory.png)

![已发货订单及其发货和预留流水](docs/images/fulfilled-order.png)
