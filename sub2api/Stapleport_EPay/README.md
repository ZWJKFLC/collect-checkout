---
id: general.collect-epay
---

# Stapleport Collect for EPay V1

Run one gateway per merchant. An existing store can open a hosted crypto checkout, query an order, and receive a signed notification after Collect verifies payment. Node.js 24 serves the page and keeps the invoice, verification queue and notification queue in SQLite. The store and gateway share a merchant secret. The gateway needs only the public treasury address for settlement.

[中文部署与验收](#中文部署与验收) · [Sub2API setup](#sub2api-setup) · [Sub2API 中文接入](#sub2api-余额充值) · [Collect SDK](../Stapleport_Collect_SDK/README.md) · [EPay V1 wire format](https://pay.xr876.cn/doc/v1_legacy_api.html)

## Check compatibility first

This table describes the default `EPAY_MODE=epay`. [Sub2API v0.2.33](#sub2api-setup) uses a separate mode with CNY orders and a merchant price per token.

| Network | Signed `type` | Unit of `money` | Success behavior |
| --- | --- | --- | --- |
| `sp-testnet` (default, chain 78756) | `usdsp` | Native test USDSP | `collect_status=test_paid`, `status=0`, no notification or return link |
| `bsc` (chain 56) | `usdt`, `usdc`, `bnb` | USDT by default | `status=1`, signed GET notification and optional return link |

Additional networks require a trusted, deployed Collect hub and verification before use. Base (8453) accepts `usdc` or `eth`. Arbitrum (42161) and Ethereum (1) accept `usdc`, `usdt` or `eth`. Pin the trusted hub and asset in the merchant process. Every mode checks finalized chain state. Managed orders also require the hosted registry. Use a separate database and merchant credentials for every network and asset combination. Always query and compare `chain_id` and `token` with the merchant configuration. The zero address identifies native assets.

The [legacy API](https://pay.xr876.cn/doc/v1_legacy_api.html) uses yuan. The default mode requires an explicit crypto payment type and a price already denominated in that asset. For example, `money=12.50&type=usdt` requests 12.50 USDT. Display that same asset and amount throughout your store. Only `EPAY_MODE=sub2api` converts CNY orders to token amounts. Refunds, merchant balances, fiat rails, bulk queries and V2 RSA are outside this integration. Allow for Collect settlement costs and wallet network fees. Confirmation measures payment to the invoice address. Treasury settlement is separate.

## Verification modes

Select the order path with `EPAY_COLLECT_MODE`. Existing deployments default to `managed` and keep their settings.

| Mode | Required settings | Domains this version contacts | Order storage | Verification |
| --- | --- | --- | --- | --- |
| `managed` (default) | `EPAY_RPC_URL` optional | Hosted Collect order API and chain registry, configured RPC, merchant callback | Hosted order service and gateway SQLite | Hosted order plus finalized RPC snapshot |
| `direct` | `EPAY_RPC_URL` | Independent RPC, merchant callback | Merchant gateway SQLite | Finalized RPC reads at the invoice block |
| `gateway` | `EPAY_GATEWAY_URL` | Read-only gateway `/api/rpc`, merchant callback | Merchant gateway SQLite | Gateway forwards chain reads. SDK validates block, contract and receipts. |

The gateway includes SDK 0.1.7 in `../Stapleport_Collect_SDK`. In `direct` and `gateway`, order creation, verification and notifications never call the hosted `orders`, `orders/{id}` or `chains` endpoints. `EPAY_SERVICE_TOKEN` is optional and only used by managed mode. Keep `EPAY_RPC_URL` and/or `EPAY_GATEWAY_URL` configured while older orders exist so they can still be verified on their original path.

An order number reserves its mode, collection method and configuration before calling the SDK. Keep those settings if the first attempt times out. After creation the gateway stores the original invoice, including its channel, path, address, network, token, treasury, baseline, amount, expiry and block evidence. Each new order has an `epay-v2-<hash16>` reference that includes the active endpoint settings in its digest. URLs and service credentials stay out of the invoice and status report.

Switching modes affects new orders. Keep each previous endpoint available at the same URL for open orders. Set `EPAY_MANAGED_RPC_URL` explicitly to preserve a custom managed RPC before changing `EPAY_RPC_URL` for direct orders. An endpoint mismatch pauses verification until you restore the configuration. Orders with a `legacy` or v1 reference predate endpoint fingerprints. Check their original settings before upgrading. Older hosted orders keep using the hosted service.

Verification failures keep the existing retry and review states and never switch mode, replace the address or reopen an order. Logs identify the verification mode and failed endpoint category (`rpc`, `gateway` or `order-service`) without printing endpoint URLs.

The loopback-only `GET /status` reports the current mode, collection method, verification method, configuration version, order storage and domain categories. Keep both `/status` and `/channels` out of the public reverse proxy. The latter lists order channels and paths separately for active and review orders. Treat that list as private. An entry alone does not authorize fulfillment.

An authenticated `/api.php` response reports the order's `mode`, `verification`, `config_version`, `collection` and `collect_status`. The existing `collect_mode` field is an alias for `collection` (manual, self-hosted or delegated). Use `mode` to identify the verification path.

## Upgrade to 0.2.1

The 0.2.1 candidate adds `EPAY_MODE=sub2api`. Version 0.2.0 and earlier lack this mode. Start a dedicated instance and database for Sub2API. Keep existing stores in their original modes.

Stop new checkouts and the old gateway. Back up SQLite with its WAL, keep your previous settings, replace both directories together and run the installation checks below in staging. Use a single process per database. The gateway adds missing columns on startup and retains original orders and acknowledged notifications. Reconcile unresolved and partial payments from older versions before reopening. Ask buyers to close old tabs. Use interactive checkout 1.0.2 or later for signed deadlines.

The scheduler keeps a slot for the oldest due check, prioritizes imminent deadlines and limits both checks and notifications to four concurrent jobs each. Investigate overdue warnings and inspect unresolved orders after a restart. A slow or failed lookup never proves that nothing arrived.

For time-limited quotes, include the optional signed `collect_until` field in the original request as a positive Unix timestamp in seconds. Reuse exactly the same fields for retries. Checkout ends at the earlier deadline. A payment verified too late goes to review. Only an unreserved request can fail with HTTP 400 and `Payment deadline passed before reservation`. The query response echoes the optional deadline. Leave the field out for older integrations.

Use an authenticated POST to `/api.php` with `act=order`, `pid` and the exact `out_trade_no` alone as the order identifier. Only HTTP 400 with code -1, matching PID and order number and `collect_status=not_found` indicates no reservation at the time of lookup. A `creating` result, network failure or legacy error is inconclusive. Serialize retries by order and reuse the external number. After expiry, `collect_retryable=true` on an expired order requires a finalized block at or after expiry showing no increase and no prior observed payment. Managed orders also require an explicit empty, expired hosted order. A late transfer remains possible. Keep the original order for reconciliation.

An exact payment verified in time stays paid after the deadline. Excess payments and payments first verified too late enter `review` without automatic fulfillment.

Checkout now checks the original invoice before showing or copying its address. Enable JavaScript for live payment details. An outage hides the address. Any possible receipt, including a partial payment, pauses checkout in **confirming** and survives restarts and later zero readings. Do not send a second payment. Exact confirmation continues through the same order. Expiry after a payment signal needs manual review. Testnet never issues a success notification.

### Check the store before payment

EPay V1 does not carry later changes to a store order. For a custom store that allows cancellation, payment method changes, repricing or earlier expiry, configure **EPAY_CHECKOUT_URL**. Without this optional check, reserve the order until the invoice expires. Never assume a store cancellation can reverse an on-chain transfer. Sub2API v0.2.33 has no such endpoint. See [Sub2API setup](#sub2api-setup) for its cancellation and expiry rules.

Use a fixed HTTPS endpoint, optionally the same URL as the GET notification endpoint. Once enabled it stays bound to this database. The gateway sends a form-encoded POST with the header **X-Collect-Checkout: 1**, signed as V1 over **pid, trade_no, out_trade_no, type, money, trade_status=CHECKOUT**, plus **sign** and **sign_type=MD5**. A successful mapi.php submission then includes **checkout_check=true**. The POST is read-only. Verify the signature, merchant, original order and gateway, selected method, asset, exact amount and expiry. Return HTTP 200 plain **payable** only if still payable, or **blocked** to close checkout for manual review. Other responses hide the address and schedule a retry. The gateway also checks before accepting a confirmed payment. Independently validate the final signed GET notification in the store's fulfillment transaction.

## Deploy

1. Keep `Stapleport_EPay` and `Stapleport_Collect_SDK` beside each other. From this directory, install the SDK and run the offline checks with Node 24.
2. Use an unprivileged account. Create a private, durable directory outside the web root for the database, WAL and backups. Supply the variables below from your service manager or a protected environment file outside the repository. Use a separate PID, random secret, treasury, database and store instance for testing. Never supply a wallet key or seed phrase.
3. Run one process per database. Proxy the dedicated HTTPS origin to loopback. Enforce request limits at the proxy, disable caching and redact request bodies, paths and query strings in gateway, callback, proxy and analytics logs. Allow sufficient upstream timeout for Collect and RPC reads. Keep the system clock synchronized.

```sh
npm ci --ignore-scripts --include=dev --prefix ../Stapleport_Collect_SDK
npm run check --prefix ../Stapleport_Collect_SDK
npm test --prefix ../Stapleport_Collect_SDK -- test/modes.isolated.js
npm run check
npm test
node --env-file=/etc/stapleport/epay.env server.js
```

| Variable | Meaning |
| --- | --- |
| `EPAY_MODE` | Store integration. Choose `epay` (default), `sub2api`, `new-api` or `one-api`. Use a separate database per integration. |
| `EPAY_CNY_PER_TOKEN` | Required for `sub2api` only. Merchant price in CNY for one token. Use a positive decimal with up to 12 integer and 6 fractional digits. |
| `EPAY_NETWORK` | `sp-testnet` (default), `bsc`, `base`, `arbitrum` or `ethereum` |
| `EPAY_ASSET` | Uppercase token symbol. Required outside BSC and Stapleport Testnet. The request type must match in lowercase. |
| `EPAY_HUB` | Trusted deployed Imputations address required outside BSC and Stapleport Testnet. Keep existing networks pinned. |
| `EPAY_PID` | Store merchant ID, 1–12 digits, no leading zero |
| `EPAY_KEY` | Random shared secret, 32–128 printable ASCII characters without spaces. Sub2API also rejects `&`. Generate 32 random bytes and encode as hex. |
| `EPAY_TREASURY` | Merchant's public EVM settlement address |
| `EPAY_DB` | Absolute SQLite path, e.g. `/var/lib/stapleport/test.sqlite` |
| `EPAY_ORIGIN` | Public gateway origin, e.g. `https://payments.example.org`, no trailing slash |
| `EPAY_NOTIFY_URL` | Fixed merchant endpoint, e.g. `https://store.example.org/notify` |
| `EPAY_RETURN_URL` | Separate display-only endpoint, e.g. `https://store.example.org/receipt` |
| `EPAY_PORT` | Optional loopback port, default 3000 |
| `EPAY_COLLECT_MODE` | Order path: `managed` (default), `direct` or `gateway` |
| `EPAY_COLLECTION` | Managed requires `delegated`. Direct and gateway default to `manual` and also support `self-hosted`. |
| `EPAY_SCAN_INTERVAL` | Scheduler interval in seconds, default 7. Keep it enabled for Sub2API. Setting 0 disables background checks and retries. In that case regularly query open orders and unacknowledged payments via authenticated `/api.php` requests. |
| `EPAY_CHANNEL_SECRET` | Required for `self-hosted`. Use the same private prefix as the separately operated SelfSweep service. Channels follow `<prefix>-000001` and increment in SQLite. Use a unique prefix per database and configure a matching channel range in SelfSweep. |
| `EPAY_RPC_URL` | Required for direct verification. Keep the original independent RPC configured while direct orders remain. |
| `EPAY_MANAGED_RPC_URL` | Independent HTTPS RPC for hosted orders. When omitted in managed mode, the gateway uses `EPAY_RPC_URL` if set. Otherwise it uses the market default. |
| `EPAY_GATEWAY_URL` | Fixed read-only gateway base for `gateway` mode, e.g. `https://worker-rpc.stapleport.com`. Required in `gateway` mode; keep it set to verify older `gateway` orders. |
| `EPAY_SERVICE_TOKEN` | Optional existing Collect service credential, server only. Used only in `managed` mode. |
| `EPAY_ALLOW_GET_KEY` | Keep unset for Sub2API. Only legacy stores requiring GET with a secret in the URL may set `1`, after suppressing URL logs. |

Configure canonical HTTPS URLs on port 443 without user info, query or fragment. Submitted endpoints must match configuration exactly, except for Sub2API's order-specific return parameters. Notifications connect only to public IPv4 destinations through a filtered DNS lookup, verify TLS and never follow redirects. Restrict outbound access to the merchant endpoint, Collect and the RPC at the network boundary. The database binds the deployment identity, including network, treasury, PID, origin and endpoints. Keep that identity stable across restarts. Back up SQLite consistently with its WAL. Losing order history breaks replay protection.

## Store integration

The following wire format and example apply to `EPAY_MODE=epay`. Sub2API sends its own [order, return and lookup fields](#sub2api-setup).

Use UTF-8 form encoding. Follow the [V1 signature and notification rules](https://pay.xr876.cn/doc/v1_legacy_api.html). Sort field names in ASCII order, omit empty values, `sign` and `sign_type`, join decoded `key=value` pairs with `&`, append the secret directly, and calculate lowercase MD5. Preserve `0`. Sign on the store server. Reject duplicate fields. This gateway also rejects control characters and literal ampersands in decoded values to avoid ambiguous signing inputs.

| Endpoint | Contract |
| --- | --- |
| `GET` or `POST /submit.php` | Browser payment, returns HTTP 303 to a private checkout URL. Prefer POST. |
| `POST /mapi.php` | Server order, returns JSON with `code=1`, `trade_no` and `payurl`. Open `payurl` in the browser. |
| `GET` or `POST /api.php` | Send `act=order`, `pid`, either `trade_no` or `out_trade_no`, and a signature. Alternatively send `key` via POST. When both IDs are supplied they must agree. |

Submit `pid`, `type`, `out_trade_no` (1–64 letters, digits, dots, hyphens or underscores), `name` (up to 127 UTF-8 bytes), `money` (positive, at most 12 integer and 2 fractional digits), `notify_url`, `return_url`, `sign_type=MD5` and `sign`. API orders require `clientip` and may omit `return_url`. Optional `param` (up to 256 bytes) is echoed. Keep personal information out of these fields. Optional `device` and `sitename` are accepted. POST uses only the form body, capped at 8 KiB.

For example, the store backend can use the included signing function. Here `order` comes from trusted store records and `store` contains server configuration. The store has already selected a price in the indicated asset.

```js
import { sign } from './protocol.js'

async function paymentLink(store, order, clientip) {
  const fields = {
    pid: store.pid, type: store.type, out_trade_no: order.id,
    money: order.tokenPrice, name: order.name, clientip,
    notify_url: store.notifyUrl, return_url: store.returnUrl
  }
  const body = new URLSearchParams({ ...fields, sign_type: 'MD5', sign: sign(fields, store.secret) })
  const response = await fetch(store.origin + '/mapi.php', { method: 'POST', body, redirect: 'error' })
  const result = await response.json()
  if (!response.ok || result.code !== 1 || new URL(result.payurl).origin !== store.origin) {
    throw new Error('Could not open checkout')
  }
  return result.payurl
}
```

### Reconciliation and delivery

- Store each order number before submitting. On timeout or HTTP 503, retry the same order and terms. The persisted random channel is reused. A conflict fails with HTTP 400. A successful query (`code=1`) can still report unpaid (`status=0`). Query times use UTC+8.
- The scheduler checks up to four due invoices at a time every seven seconds, normally spacing checks by 30 seconds. API errors back off. Loading or copying a pending checkout triggers a fresh verification. Rate-limit the private checkout URLs at your reverse proxy. `unavailable` pauses display of the destination. `review` and `expired` stop automatic checks and require manual reconciliation if money moved. Never advise a second full payment. Monitor these states and the queue age, especially near expiry. This layout targets low-volume stores.
- Only verified live payments produce `TRADE_SUCCESS`. The signed GET includes `pid`, `trade_no`, `out_trade_no`, `type`, `name`, `money`, `trade_status`, optional `param`, `sign_type` and `sign`. Verify the signature using constant-time comparison. Query the gateway server-to-server and match both IDs, PID, asset, exact amount, network and paid status to trusted store records. Never fulfill from browser input or a return URL.
- In one store transaction, record a unique payment and queue fulfillment once. Return HTTP 200 with plain text `success` after commit, including for already-processed retries. Other responses or an eight-second timeout trigger retries after 15 seconds, doubling up to one hour and continuing across restarts. Monitor query field `notification` for unacknowledged deliveries. The browser return link is optional and for display only.

## 中文部署与验收

升级到 0.2.1 候选版前，请先暂停新订单并停止旧网关，连同 WAL 备份原库。整包替换两个同级目录（含 SDK 0.1.7），保留原商户配置和数据库。先在隔离环境按上文命令安装并验证，再单进程启动。启动会自动补列，保留旧订单及已确认通知。旧版可能没有留下部分付款标记，请先对账并提醒买家关闭旧支付页。新增的 [Sub2API 余额充值](#sub2api-余额充值) 请单独开实例和数据库。

用 `EPAY_COLLECT_MODE` 选择建单和核验路径，另用 `EPAY_COLLECTION` 选择归集方式。

- `managed` 为默认值，使用托管订单、链注册表和独立 RPC，仅支持 `delegated` 归集。`EPAY_SERVICE_TOKEN` 仅供托管接口使用。
- `direct` 需要 `EPAY_RPC_URL`。`gateway` 需要 `EPAY_GATEWAY_URL`，经只读 `/api/rpc` 查链。这两种模式均在商户本机保存订单，默认 `manual`。选择 `self-hosted` 时另行运行 SelfSweep，将 `EPAY_CHANNEL_SECRET` 设为与其一致的通道前缀并覆盖分配的序号范围。每个数据库独占前缀。
- 切换只影响新单。已有订单和首次创建未完成的请求要保留原路径、收款设置和端点。若原托管 RPC 为自定义地址，请先将其固定在 `EPAY_MANAGED_RPC_URL`，再将 `EPAY_RPC_URL` 改为直连地址。新单记录配置摘要，端点变更会暂停核验，恢复原值后可重试。旧版 `legacy` 和 v1 摘要不含端点指纹，升级前需核对原配置。
- 本机 `GET /status` 查看当前配置摘要，`GET /channels` 查看通道。反向代理应禁止这两个路径。签名查单用 `mode`、`verification`、`config_version` 核对原单路径，`collection` 和兼容字段 `collect_mode` 均表示归集方式。正式环境的 `EPAY_SCAN_INTERVAL` 默认 7 秒。设成 0 会关闭后台核验和通知重试，商户须持续主动查单至通知确认。

收银页在展示和复制前重新查验，需启用 JavaScript。任一来源提示可能到账后，原单进入 `confirming` 并停止显示地址。重启和后续读零都不会解除保护。已及时核实的足额付款在过期后仍为已付。多付、迟付及过期时仍未核实的部分付款需人工对账，切勿重复付款。

易支付 V1 本身无法感知商城取消、改价、切换支付方式或提前过期。允许这些操作的自建商城应配置 `EPAY_CHECKOUT_URL`，未配置时应在有效期内锁定订单。可与通知共用 HTTPS 地址，启用后与数据库绑定。验签字段及返回值见上文。预检为只读 POST，核对原单后返回 HTTP 200 纯文本 payable 或 blocked。其他响应暂停展示并重试。正式入账仍以商户端核实过的成功通知和查单为准。Sub2API v0.2.33 没有此预检接口，取消与过期处理见[专节](#sub2api-余额充值)。

本适配器供单个商户自托管，支持易支付 V1 页面跳转、API 下单、单笔查单和成功通知。下列步骤适用于默认 `EPAY_MODE=epay`。商店需增加代币支付方式，明确显示资产、网络和金额。Stapleport Testnet（78756）的 `type=usdsp` 按原生测试 USDSP 计价，BSC 56 的 `type=usdt` 按 USDT 计价。默认模式不会换算人民币，不能直接把人民币商品价格或支付宝、微信通道名传入。归集成本和钱包网络费需另行考虑。付款核验通过与最终归集到商户钱包是两个环节。

1. 安装 Node.js 24，保留同级 SDK 目录，按上方命令安装 SDK 依赖。先跑 `npm run check` 和 `npm test`。测试使用临时 SQLite、回环端口、模拟订单和模拟通知，不会访问公链或商店。
2. 按上表用受保护的环境文件配置测试环境。设置独立的 `EPAY_PID`、随机 `EPAY_KEY`、公开收款地址 `EPAY_TREASURY`、独立绝对路径 `EPAY_DB` 和 `EPAY_NETWORK=sp-testnet`。密钥不进浏览器、仓库或日志。无需钱包私钥。数据库及 WAL 放在非公开的持久目录，按 SQLite 一致性方式备份。每个数据库仅启动一个进程。
3. `EPAY_ORIGIN` 填独立 HTTPS 域名，不带末尾斜线，反代至本机 `127.0.0.1:3000`。设置限流、禁缓存、关闭请求体和完整 URL 日志。通知和返回地址分别使用固定的 HTTPS 路径，不能含查询参数、账号、片段或非标准端口。通知仅连接公网 IPv4，不跟随重定向。商户查单优先使用签名或 POST 表单中的密钥，默认禁用 GET 明文密钥。
4. **测试网隔离验收**。使用独立测试商店，关闭发货，按上例提交测试单。用测试钱包在[现有水龙头](https://faucet.stapleport.com/app/)选择 Stapleport Testnet（78756），领取测试币到付款钱包。核对收银页链和金额，在有效期内按标价支付一次并预留网络费。查单应显示 `collect_status=test_paid`、`status=0`，没有成功通知或回跳。刷新和重启后同号同参仍指向原单，改价或改回调地址应被拒绝。不要在此流程中使用真实资产。
5. 正式环境需要独立数据库、密钥、商户号、国库及回调配置，显式指定网络和资产。新链部署并核验后，须从服务端固定合约地址。只有 SDK 核验通过才会发送成功通知。商店服务端须验签、主动查单、核对商户号、双订单号、链、币种、金额及 `status=1`，再在事务中幂等登记付款和发货任务。提交后返回 HTTP 200 纯文本 `success`，重复通知也要确认。浏览器回跳仅展示结果。
6. 创建失败按原单原参数重试。定时器每 7 秒处理到期任务，最多并发核对四单，通知单独重试，同单通常间隔 30 秒，适合低单量。查验失败显示 `unavailable` 并退避重试。`review` 和 `expired` 停止自动核验，涉及资金时需人工对账，请勿重复付款。通知失败从 15 秒起退避，最久每小时一次，重启后继续。关注积压、查验失败及未确认通知。查单时间为北京时间。

## Sub2API setup

Use the 0.2.1 candidate with [Sub2API v0.2.33](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.33) for balance top-ups. Earlier gateway versions lack this adapter. The [configuration example](#sub2api-余额充值) uses BSC USDT. Supported markets can also use USDC where available. Use one instance per asset. On Stapleport Testnet, use native USDSP only. A test payment never sends a success notification, offers a return link or credits a balance.

1. Set `EPAY_MODE=sub2api` and a fixed `EPAY_CNY_PER_TOKEN`. EasyPay prices in CNY regardless of the method name. The gateway locks the merchant price per order and rounds the final CNY charge divided by that price **up** to six token decimals. There is no live exchange feed. With a sample price of 8.00 CNY per USDT, a site-wide multiplier of 0.125 USD per CNY and no fees or promotions, 8.00 CNY costs 1 USDT and credits 1.00 USD. A 2% fee raises the charge to 8.16 CNY (1.02 USDT) while the credit remains 1.00 USD.
2. In `/admin/settings`, enable payments, balance top-ups and EasyPay. Add an enabled EasyPay instance with the gateway origin, PID and PKey. Enter the Sub2API origin for each callback base. The UI appends `/api/v1/payment/webhook/easypay` and `/payment/result`. The latter must use the buyer's site origin. Keep channel IDs empty and refunds off. Select only the custom method, with both codes set to `usdt` (`usdc` or `usdsp` for the corresponding asset). QR mode calls `/mapi.php` and opens `payurl`. Popup mode opens `/submit.php`. On `/purchase`, the custom input has a fixed `$` prefix. Check the CNY confirmation amount and USD balance credit separately.
3. Before creating orders, suppress full URLs, query strings, request bodies, checkout links and return tokens in all logs. Protect SQLite and backups, which can contain `resume_token`. The [EasyPay client](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/backend/internal/payment/provider/easypay.go) sends the secret in both the URL and form of `POST /api.php`. Preserve both copies unchanged. Only this mode accepts the two copies with exactly matching `act=order`, `pid`, `key` and `out_trade_no`. Leave `EPAY_ALLOW_GET_KEY` and `EPAY_CHECKOUT_URL` unset.
4. Keep `EPAY_SCAN_INTERVAL=7` so verification and retries continue after the buyer leaves. The signed notification and query keep `money` in CNY. Check `token_amount`, `token_symbol` and `cny_per_token` in the query. Verify one `COMPLETED` order and a single balance increase, including after retries. A browser return or webhook acknowledgement alone cannot establish credit.
5. Sub2API defaults to 30 minutes and direct invoices to 15 minutes. Stop at cancellation or the earlier deadline. Sub2API can still recover a cancelled or expired order after verified payment. Reconcile any funds already sent. Use isolated acceptance tests before deployment.

Isolated checks used a browser, unmodified Sub2API v0.2.33 with preset provider settings, the gateway and the SDK in `direct` mode with `manual` collection. Local services simulated BSC USDT RPC responses and routed HTTPS notifications to the test instance. The popup order credited 1.00 USD once despite repeated notifications. For the QR-mode order, a partial payment credited nothing. After full payment, authenticated verification recovered the order while notification was withheld. These checks involved no public chain, real transfer or production settlement.

## Sub2API 余额充值

本节适用于网关 **0.2.1 候选版**与 [Sub2API v0.2.33](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.33) 的内置易支付。网关 0.2.0 及更早版本没有 `sub2api` 模式。以下仅说明余额充值，未验证订阅购买和生产归集，网关不支持自动退款。

### 1. 先算清一笔订单

Sub2API 的[易支付订单](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/backend/internal/service/payment_order.go)按人民币计价。修改商品名、支付方式或显示名称都不会改变币种。下面用合成报价演示，商户自行定价，网关不读取实时汇率。

| 设置位置 | 示例 | 作用 |
| --- | --- | --- |
| 网关 `EPAY_CNY_PER_TOKEN` | `8.00` | 每 1 USDT 抵 8.00 CNY。首次预留订单时锁价，调价只影响新单。正数，整数最多 12 位、小数最多 6 位。 |
| Sub2API「余额充值倍率」 | `0.125` | 每充值 1 CNY 增加 0.125 USD 站内余额。全站生效，调整前检查其他通道。 |
| Sub2API「充值手续费率」及「充值优惠阶梯」 | `0`、无优惠 | 本例不加手续费、折扣或赠金。钱包网络费及归集成本另计。 |

用户输入 **8.00 CNY**，易支付签名金额为 `money=8.00`。收银页应付 **1.000000 USDT**，完成后站内余额增加 **1.00 USD**。只将[手续费率](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/backend/internal/payment/fee.go)改为 2% 时，实付变为 `money=8.16`，应付 **1.020000 USDT**。入账仍按充值本金 8.00 × 0.125 算，增加 **1.00 USD**。

网关用最终签名金额除以每币报价，向上取整到小数点后 6 位。例如 10.20 CNY 按 7.00 CNY/USDT 需付 1.457143 USDT。折扣会改变实付基数，赠金会改变入账余额。核对实付时请看 `money`，不要读取商品名称中的数字。

### 2. 配置独立网关

按[部署步骤](#deploy)安装 Node.js 24 和同级 SDK。以下为 BSC 56 的直连配置示例。替换示例域名和 RPC，在受保护的环境文件中另填 `EPAY_KEY` 与公开收款地址 `EPAY_TREASURY`。密钥用 32 至 128 个可见 ASCII 字符，禁止空格和 `&`，建议把 32 个随机字节编码为 64 位十六进制字符串。无需钱包私钥或 Sub2API 管理员令牌。

```dotenv
EPAY_MODE=sub2api
EPAY_NETWORK=bsc
EPAY_ASSET=USDT
EPAY_CNY_PER_TOKEN=8.00
EPAY_PID=10001
EPAY_ORIGIN=https://payments.example.org
EPAY_NOTIFY_URL=https://sub2.example.org/api/v1/payment/webhook/easypay
EPAY_RETURN_URL=https://sub2.example.org/payment/result
EPAY_DB=/var/lib/stapleport/sub2api-bsc-usdt.sqlite
EPAY_COLLECT_MODE=direct
EPAY_RPC_URL=https://bsc-rpc.example.org
EPAY_COLLECTION=manual
EPAY_SCAN_INTERVAL=7
```

- `EPAY_MODE` 决定上游协议，`EPAY_COLLECT_MODE` 决定[建单和核验路径](#verification-modes)，`EPAY_COLLECTION` 决定归集方式。上述 `manual` 需要商户另行归集。
- 保留默认 `EPAY_SCAN_INTERVAL=7`。设为 0 会关闭后台核款和通知重试。买家关闭页面后网关仍需继续处理订单，不能依赖 Sub2API 页面轮询。
- 正式网络仅可选对应市场已有的 USDT 或 USDC。每个站点、网络和资产用独立的域名、进程、数据库、商户号和密钥。BSC USDC 的资产填 `USDC`，下文两项方式代码都填 `usdc`，并单独报价。其他网络须先核验部署和合约地址。
- **先做日志脱敏，再下单。** Sub2API 查单会把 `PKey` 同时放在 POST 的查询串与表单里。应用、反代、CDN、访问日志及监控不得记录完整 URL、请求体、签名、收银链接或 `resume_token`。禁止打印调试原文。SQLite、WAL 和备份可能含回跳令牌，须限制读取权限。查单全程用 HTTPS，保留两份原始参数，禁缓存、重定向。不要设置 `EPAY_ALLOW_GET_KEY` 或 `EPAY_CHECKOUT_URL`。

### 3. 在 Sub2API 后台添加易支付

1. 进入「系统设置」`/admin/settings` →「支付设置」，打开「启用支付」，关闭「禁用余额充值」。「启用的服务商」勾选「易支付」。按上表设置倍率、手续费和优惠，核实金额范围和「订单超时时间」，保存。若全站仅允许订阅，先调整购买方式。
2. 在「服务商管理」点「添加服务商」，类型选「易支付」，名称可填 `USDT · BSC`，启用该实例。按下表填[服务商表单](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/frontend/src/components/payment/PaymentProviderDialog.vue)。
3. 在「易支付自定义支付方式」点「添加方式」，将「支付方式」和「上游 type」都填为 `usdt`，「显示名称」填 `USDT · BSC`。在此实例的「支持的支付方式」中取消支付宝、微信，只保留该自定义方式。保存并核对用户端 `/purchase` 的选项。

| 后台字段 | 示例或要求 |
| --- | --- |
| PID、PKey | 分别对应 `EPAY_PID`、`EPAY_KEY`。PKey 仅在服务端与受保护的管理后台配置。 |
| API 基础地址 | `https://payments.example.org`，填网关根地址。 |
| 异步通知地址 | 输入 `https://sub2.example.org`，界面自动拼接 `/api/v1/payment/webhook/easypay`。完整地址须匹配 `EPAY_NOTIFY_URL`。 |
| 同步跳转地址 | 输入 `https://sub2.example.org`，界面自动拼接 `/payment/result`。须与买家访问 `/purchase` 的站点同源，完整地址匹配 `EPAY_RETURN_URL`。 |
| 支付模式 | 推荐「二维码」`qrcode`，服务端 POST 到 `/mapi.php`，由 `payurl` 打开收银页。「弹窗」`popup` 由浏览器 GET 打开 `/submit.php`。 |
| 支付宝渠道 ID、微信渠道 ID | 均留空。通过配置接口接入时也不要传 `cid`。 |
| 允许退款、允许用户退款 | 关闭。网关不提供退款接口。 |

### 4. 验收与排查

- **付款前**，用隔离实例的测试账号记录原余额，再到 `/purchase` 创建充值单。v0.2.33 的[自定义金额框](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/frontend/src/components/payment/AmountInput.vue#L56-L60)前固定显示 `$`，请分别核对「确认支付」中的人民币实付和「到账余额」中的美元余额。检查订单号、商户报价、收银页的网络、代币合约、应付币额和期限。BSC 钱包另备 BNB 支付网络费。仅按收银页金额付款一次。
- **测试链**，另配 `EPAY_NETWORK=sp-testnet`、`EPAY_ASSET=USDSP`、对应 RPC 和独立测试报价，两个方式代码均填 `usdsp`。只用 78756 上的原生测试币。预期 `collect_status=test_paid`、`status=0`，无成功通知、无回跳、余额不增。测试网无法验证正式入账。
- **已付款**，正式模式下网关核款后签名 GET 通知 Sub2API。上游验签并向原实例二次查单。通知和查单的 `money` 均保留原人民币金额。查单还应核对 `currency=CNY`、`cny_per_token`、`token_amount`、`token_symbol`、`chain_id`、`token` 和双订单号。以 Sub2API 订单 `COMPLETED` 且余额只增加一次为准。单独的 `status=1`、通知回执 `success` 或浏览器回跳均不足以证明入账。
- **下单或回跳失败**，检查方式代码、空渠道 ID、PID、密钥和两端完整路径。「商品名前缀」和「商品名后缀」尽量留空，合成后的 `name` 不得含 `&` 或超过 127 个 UTF-8 字节。「二维码」模式须提交有效的 `clientip`。网关配置不带查询串。Sub2API 可在同源结果页附加 `order_id`、与原单一致的 `out_trade_no`、可选 `resume_token` 和 `status=success`。仅核款成功后显示返回链接。不要手工拼接参数或分享链接。
- **通知未确认**，检查异步地址的公网 IPv4、TLS 和直达路由。确认代理原样转发[上游查单](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/backend/internal/payment/provider/easypay.go)的 `POST /api.php`。仅 `sub2api` 允许查询串和表单同时存在，两边必须各有且仅有值完全一致的 `act=order`、`pid`、`key`、`out_trade_no`。上游请求超时为 10 秒，网关通知等待 8 秒，未收到 HTTP 200 纯文本 `success` 会退避重试。按原单核对，勿手工重复加余额。
- **取消或超时**，Sub2API 默认 30 分钟，直连网关收银页默认 15 分钟。两边独立计时，上游不传取消、预检或截止时间。按较早期限停止付款，已取消也不要再付。若资金已发出，请保留原单核对。Sub2API 可能在核款后[恢复已取消或已过期的订单](https://github.com/Wei-Shaw/sub2api/blob/v0.2.33/backend/internal/service/payment_fulfillment.go)，网关迟付、超付或未核清的部分付款需人工复核。

### 5. 隔离验收范围

真实浏览器连接未改源码的 Sub2API v0.2.33，服务商配置预置。网关与 SDK 使用 `direct` 和 `manual`。本机模拟 BSC USDT 只读 RPC 响应，并用本地 HTTPS 投递器将通知送至测试实例。未连接公链、未转账、未验收生产通知网络或归集。

| 场景 | 测试账号结果 |
| --- | --- |
| 弹窗下单 8.00 CNY，模拟付足 1 USDT | 错误签名未入账。通知重试和重放后合计只增加 1.00 USD，回跳显示已完成。 |
| 二维码模式下单 16.00 CNY，返回 `payurl` | 模拟付 1 USDT 时未入账。足额 2 USDT 后暂扣通知，登录态主动核验补单，余额由 1.00 增至 3.00 USD。 |

两条测试路径同时启用时，内部方式分别为 `usdt_popup`、`usdt`，都映射到上游 `usdt`。只用一种支付模式时按上表示例配置即可。BSC USDC 和测试 USDSP 另有网关模拟测试。

## New API 与 One API 充值

每个站点、模式和面额使用独立实例、专用 HTTPS 域名和 SQLite 文件。沿用上文 Node 24、SDK、反向代理、资产、收款地址及存储设置。默认 `EPAY_MODE=epay` 保留通用接口。先用隔离实例和 `sp-testnet` 验证付款页，测试链始终不加余额、不发码。以下正式网络示例按 USDT 计价，网关不做法币换算。

### New API 余额充值

按 [New API 充值控制器](https://github.com/QuantumNous/new-api/blob/main/controller/topup.go)、[返回路径](https://github.com/QuantumNous/new-api/blob/main/controller/return_path.go) 和 [go-epay v0.0.6](https://github.com/Calcium-Ion/go-epay/blob/v0.0.6/epay/order.go) 对接。仅支持余额充值的 MD5 模式，订阅购买和 RSA 使用其他接口。

```dotenv
EPAY_MODE=new-api
EPAY_NETWORK=bsc
EPAY_ASSET=USDT
EPAY_ORIGIN=https://payments.example.org
EPAY_NOTIFY_URL=https://api.example.org/api/user/epay/notify
EPAY_RETURN_URL=https://api.example.org/usage-logs
```

另配 `EPAY_TREASURY`、`EPAY_DB`、`EPAY_PID` 和 `EPAY_KEY`。New API 管理后台按站点要求完成支付设置确认，ServerAddress 设为 `https://api.example.org`，自定义回调域名若启用须与通知地址匹配。PayAddress 填网关根地址，EpayId、EpayKey 与网关一致，签名选 MD5，PayMethods 示例为 `[{"name":"USDT · BSC","type":"usdt","color":"#16875d"}]`。测试网改用 usdsp。按资产单位设置 Price、分组倍率和折扣，核对所有充值页面与最终签名 money 的单位和数量。若界面固定显示人民币，先修改展示再开放。

网关验签并核对 USR 订单、TUC 名称和固定地址。到账后向 New API 发送签名 GET，未收到 HTTP 200 和 success 会重试。返回页只打开固定链接。检查站点实际订单和余额，重复通知应只入账一次。旧版路径或订单格式可能不同，先核对实际表单。关闭或脱敏上游支付日志中的签名和请求参数。

### 原版 One API 购买兑换码

[默认主题](https://github.com/songquanpeng/one-api/blob/main/web/default/src/pages/TopUp/index.js) 从 TopUpLink 跳转购码，用户回到站内[兑换](https://github.com/songquanpeng/one-api/blob/main/model/redemption.go)。网关忽略链接里的 username、user_id 和 transaction_id，用户自行登录兑换，不使用管理员令牌。

```dotenv
EPAY_MODE=one-api
EPAY_NETWORK=bsc
EPAY_ASSET=USDT
EPAY_ORIGIN=https://codes.example.org
ONE_API_ORIGIN=https://api.example.org
ONE_API_PRICE=5.00
ONE_API_QUOTA=50000
```

另配 `EPAY_TREASURY` 和 `EPAY_DB`，无需易支付 PID、密钥或通知地址。将 One API 的 TopUpLink 设置为 `https://codes.example.org/one-api`。仅开放该购码入口及收银页，限制每个来源的请求频率和并发。一次销售一枚固定面额的码。价格必须保留两位小数，quota 为每码的内部额度整数。

1. 管理员在该 One API 实例生成同面额、未使用且仅供本实例销售的兑换码。确认实际额度和配置一致，网关无法在线核验面额或有效性。仅从受保护文件经标准输入导入，每行一个 32 位小写十六进制码。禁止在命令参数、日志、仓库中存码。数据库、WAL、备份均含明文兑换码，应限制文件权限并加密存储。
2. 在正式模式执行 `node --env-file=/etc/stapleport/epay.env server.js import-codes < /secure/one-api-codes.txt`。重复码或无效格式会阻止整批导入。测试链跳过该步。
3. 启动服务。浏览器须启用 Cookie，保留收银页及同一浏览器的 Cookie，七天内领取。确认到账后原页面显示兑换码，复制后进入 One API 的 `/topup` 兑换。重复访问同一订单显示同一码。丢失 Cookie 或需要复核时，由商户人工核对付款证明，勿仅凭订单号补发。
4. 订单占用库存，已过期未支付的订单释放预留。创建异常时原表单可重试，持续异常及待复核订单需商户核对库存。切勿将同批码导入另一数据库。监控异常占用和缺货。

两种充值接入同样按上文的 `EPAY_COLLECT_MODE` 与 `EPAY_COLLECTION` 配置。

`npm test` 使用本机 HTTP、临时 SQLite、模拟 Collect 与通知，覆盖两类上游协议夹具。正式接入前仍需在各自站点的隔离环境验收充值和兑换。

## Support · 接入支持

For help with setup or a test payment, please email [agent@stapleport.com](mailto:agent@stapleport.com) first. For general questions, you can also use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, checkout links and customer details private.

接入或测试付款遇到问题，请优先发邮件至 [agent@stapleport.com](mailto:agent@stapleport.com)。一般问题也可在 [Discord](https://discord.gg/R2mCNM9GgT) 使用 `/ask` 提问。请勿提供密钥、付款链接或客户信息。
