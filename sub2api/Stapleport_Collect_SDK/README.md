# @stapleport/collect

[Download SDK 0.1.7](https://github.com/ZWJKFLC/collect-downloads/releases/download/2026-12-29.2/stapleport-collect-0.1.7.tgz) and check the [SHA-256 file](https://github.com/ZWJKFLC/collect-downloads/releases/download/2026-12-29.2/stapleport-collect-0.1.7.tgz.sha256) from the same release. See the [Collect integration guide](https://collect.stapleport.com/developers/guides/integrations/en/) for setup.

## 0.1.7

- Read both hexadecimal JSON-RPC quantities and decimal chain IDs, block numbers and timestamps returned by the ethers gateway. Saved block tags stay hexadecimal. The gateway must honor historical block tags for contract reads.
- `emptyAfterExpiry === true` requires an unchanged cumulative amount in a finalized block at or after expiry. Managed orders also require explicit confirmation from the hosted service. Retain previous payment observations and allow for later transfers.

## 0.1.6

- Verify existing invoices using their saved channel path, including older hexadecimal channels. Keep the SDK text convention for invoices without a saved path.
- Validate payment amounts and hosted payment evidence, including partial payments and expired orders.
- Include the shared receipt rules, the types for saved snapshot evidence and the matching offline tests in the downloadable package.

## 0.1.5

- `createCollect` accepts `mode`: `managed` (default hosted orders), `direct` (merchant-side finalized RPC reads) and `gateway` (read-only gateway `POST /api/rpc`, one JSON-RPC method per request).
- `createCollect` also accepts `collection`: `manual`, `self-hosted` or `delegated`. It defaults from `mode` (`managed` → `delegated`, otherwise `manual`); `managed` only accepts `delegated`, while `direct`/`gateway` accept `manual` or `self-hosted`. Created orders carry `collection` through `createOrder` and echo it unchanged from `checkOrder`, and `channelManifest()` builds the shared channel-list shape.
- New options: `gatewayUrl`, `expiresInSeconds` (1-1800, default 900 for `direct` and `gateway`), and `readSnapshot()` for standalone read-only evidence.
- `direct` and `gateway` invoices include `mode`, `verification` and the fields needed for stateless merchant storage; failures never fall back to hosted mode.
- Import the pure rules from `@stapleport/collect`. The package includes the shared receipt checks in `receipts.js` and needs no separate Collect Kit installation.
- Shared create, verification and exception fixtures live in `test/fixtures/`.


Create one payment address per invoice and verify payment on a Node.js 22+ server. This ESM package supports three integration modes: hosted Collect orders by default, direct merchant-side RPC reads, and a read-only gateway. It never needs a signing key, broadcasts a transaction or issues a refund.

## Integration modes

Select `mode` in `createCollect`. The default `managed` mode keeps the existing hosted order flow and return shape. `direct` and `gateway` never call the hosted order API or chains registry during order creation or verification; market metadata comes from `collect-markets.json` and caller options. Caller-supplied read-only RPC and gateway endpoints may be any HTTPS host, including Stapleport public instances such as `https://worker-rpc.stapleport.com` and `https://rpc-test.stapleport.com`.

| Mode | `createCollect` options | Domains contacted | Order storage | Verification |
| --- | --- | --- | --- | --- |
| `managed` (default) | `rpcUrl`, `serviceToken?`, `apiBase?` | `https://api.stapleport.com/v1/` (orders and chain registry) and the configured HTTPS RPC | Stapleport order API; merchant saves the returned invoice | Hosted order plus independent finalized RPC snapshot |
| `direct` | `rpcUrl` (required), `expiresInSeconds?` | Only the merchant-supplied independent HTTPS RPC, including Stapleport test RPC (loopback HTTP is accepted for local testing) | Merchant saves the returned invoice | Direct finalized Hub reads at a specific block |
| `gateway` | `gatewayUrl` (required), `expiresInSeconds?` | Only the merchant-supplied read-only gateway `POST /api/rpc`, including the public `https://worker-rpc.stapleport.com` or a self-hosted instance; one JSON-RPC method per request (batches are never sent; loopback HTTP is accepted for local testing) | Merchant saves the returned invoice | Gateway forwards `eth_getBlockByNumber`, `eth_call`, `eth_getCode` and `eth_chainId`; the SDK still validates block stability, contract, token, address and cumulative receipts |

`direct` and `gateway` invoices include `mode` and `verification` (`direct-rpc` or `gateway-rpc`) plus the fields needed by a stateless merchant store: `network`, `chainId`, `hub`, `token`, `symbol`, `decimals`, `treasury`, `channel`, `path`, `address`, `baseline`, `amount`, `due`, `createdAt`, `expiresAt`, `block` and `hash`. They never contain RPC URLs, gateway URLs, API bases or service tokens. Keep the same mode and endpoint configuration when checking a saved invoice; a mode or configuration mismatch fails verification.

Failures never fall back to hosted mode, change the deposit address or reopen an order. Errors include the mode and failed endpoint in `error.message`, `error.mode` and `error.endpoint`. On failure, hide payment instructions, keep the original invoice, persist `paymentObserved` when present and recheck the original invoice against the same mode and endpoint. `readSnapshot` exposes the same read-only evidence independently: finalized block `block`/`hash`, `time` (milliseconds) and `timestamp` (seconds), derived `address`/`path`, cumulative `received`, `baseline` and `consistent`. Block-hash changes, stale or future blocks and baseline changes fail without returning fulfillable evidence.

The pure rules in `rules.js` are exported for other language implementations: `orderPath`, `targetAmount`, `deltaAmount`, `isOverpaid`, `isPartialPayment`, `isExpired`, `sameOrder` and `evaluatePayment`. Shared create, verification and exception fixtures live in `test/fixtures/` (`create.json`, `verify.json`, `exceptions.json`) with explicit inputs and expected results.

### Order field convention

Stored orders use the same field conventions across the SDK and plugin integrations:

- `mode`: `managed` (default), `direct` or `gateway`. Written at order creation and used for later checks, so a settings change affects only new orders.
- `verification`: `managed-api` for hosted orders, `direct-rpc` for direct reads and `gateway-rpc` for the read-only gateway.
- `collection`: `manual`, `self-hosted` or `delegated`. Written at order creation, so a settings change affects only new orders. It never participates in payment verification or the `config_version` hash. Orders saved before the field existed, or with a null or non-listed value, read as `legacy` and resolve by mode (`managed` → `delegated`, otherwise `manual`).
- `config_version`: `<plugin>-v<N>-<hash16>`, where `hash16` is the first 16 hex characters of a sha256 over canonical (sorted-key) JSON of the non-secret settings `mode, network, chainId, hub, token, symbol, decimals, treasury, apiBase, rpcUrl, gatewayUrl`. Orders saved before the field existed, or with a null, empty or non-string value, read as `legacy`.
- Default invoice expiry is not uniform: 900 seconds for most integrations, 1800 seconds for WooCommerce and Blesta. Each plugin keeps its existing default.

Orders also store `network`, `chainId`, `hub`, `token`, `symbol`, `decimals`, `treasury`, `channel`, `path`, `address`, `baseline`, `amount`, `due`, `createdAt`, `expiresAt`, `block`, `hash` and `id`, and never contain RPC URLs, gateway URLs, API bases or secrets. A mode or configuration mismatch fails verification; it never switches mode, changes the deposit address or reopens the order.

## Install

Place the verified archive in your Node.js 22+ server project and run

```sh
npm install ./stapleport-collect-0.1.7.tgz
```

To run the bundled offline checks, unpack the TGZ in a clean directory, enter `package`, run `npm install --ignore-scripts --include=dev`, then `npm test`, `node --test test/modes.isolated.js` and `npm run check`. When testing the copy with a lockfile in a gateway ZIP, use `npm ci --ignore-scripts --include=dev` for installation.

If using [npm](https://www.npmjs.com/package/@stapleport/collect), check the available version first. For [GitHub downloads](https://github.com/ZWJKFLC/collect-downloads/releases/latest), verify the TGZ against `SHA256SUMS` from the same release.

## Try a test invoice

Use your own public payout address on Stapleport Testnet as `COLLECT_TREASURY`. Select Stapleport Testnet (78756) at the [existing faucet](https://faucet.stapleport.com/app/) and claim test USDSP to a separate paying wallet. Quotas and balance limits apply. Keep test payments isolated from production goods and accounts.

The following two functions use an application database represented by `store`. Implement its operations transactionally. Use an internal, unique purchase ID and a server-controlled price.

```js
import { randomBytes } from 'node:crypto'
import { createCollect } from '@stapleport/collect'

const collect = createCollect({
  network: 'sp-testnet',
  treasury: process.env.COLLECT_TREASURY
})

export async function checkout(store, purchaseId) {
  const record = await store.getOrInsert(purchaseId, {
    channel: randomBytes(16).toString('hex'),
    amount: '1.25'
  })
  if (record.invoice) return record.invoice
  const invoice = await collect.createOrder({ channel: record.channel, amount: record.amount })
  return store.saveInvoiceOnce(purchaseId, invoice)
}

export async function poll(store, purchaseId) {
  const invoice = await store.loadInvoice(purchaseId)
  const result = await collect.checkOrder(invoice)
  if (result.paid) await store.markPaidOnceAndEnqueue(purchaseId, invoice.id, result)
  return result.status
}
```

Persist the initial channel and price **before** the first request. Save the complete invoice as trusted JSON before displaying its address. Enforce uniqueness on the channel, order ID and deposit address. Show the payer only the required payment information, including network, asset, amount, address and deadline. Send exactly 1.25 native test USDSP to `invoice.address` on 78756. Poll with the original saved invoice. A fresh channel creates a different address.

Use an atomic paid transition and a unique fulfillment key. A poll may produce `paid` more than once. Never accept a browser-supplied invoice, RPC URL, payout address or payment result. Keep your server clock synchronized.

## Network selection

The local multi-asset source extends the released 0.1.0 archive. Build locally to exercise it. One client pins one network, token, treasury and deployment. Keep the original client settings when rechecking an invoice.

| Network | Chain | Allowed asset codes |
| --- | --- | --- |
| sp-testnet | 78756 | USDSP (default) |
| bsc | 56 | USDT (default), USDC, BNB |
| base | 8453 | USDC, EURC, ETH |
| arbitrum | 42161 | USDC, USDT, ETH |
| ethereum | 1 | USDC, USDT, EURC, ETH |

For EUR invoices choose `asset: 'EURC'` on Base or Ethereum and pass the EUR amount as a decimal string (1:1 by merchant agreement, six decimals maximum). By default this selects `collection_mode: "manual"`. Archive the verified invoice including its path. After confirmation, call the verified hub’s `imputationall({ treasury: invoice.treasury, tokentasks: [{ token: invoice.token, paths: [invoice.path] }] })` on the invoice network. The caller pays ETH gas. Verify the treasury balance separately from payment confirmation. For deployments with V3 enabled, set `eurcMode: "auto"` in createCollect to request automatic collection. Only the gas reimbursement is converted via USDC to ETH. Keep the same configuration for invoice checks.

Base, Arbitrum and Ethereum are candidate markets. They require an explicit server-side `asset` and a separately verified `hub` matching the active built-in Collect registry entry. Never take a hub or asset from a buyer. A market definition alone cannot enable payments. For example, after deployment and verification, use `createCollect({ network: 'base', asset: 'USDC', hub: process.env.BASE_HUB, treasury })`. For BSC USDC, use `createCollect({ network: 'bsc', asset: 'USDC', treasury })`. Consult `collect-markets.json` for exact addresses. Tokens bearing the same symbol can have different issuers and decimals on each chain.

### Legacy defaults

| Option | Chain | Asset (18 decimals) | Imputations hub | Default RPC |
| --- | --- | --- | --- | --- |
| `sp-testnet` (default) | 78756 | Native test USDSP | `0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1` | https://rpc-test.stapleport.com |
| `bsc` | 56 | [USDT](https://bscscan.com/token/0x55d398326f99059fF775485246999027B3197955) | `0x16C171e909C29d86267150f004bdD26a6b0d2743` | https://bsc-dataseed.bnbchain.org |

BSC uses real funds. Set `network: 'bsc'` explicitly and verify your BSC treasury, USDT contract `0x55d398326f99059fF775485246999027B3197955`, and [active deployment](https://api.stapleport.com/v1/chains?project=imputations). Payers need BNB for gas. Reconcile the net treasury payout separately. Fees and sweep eligibility may change. Small payments may wait for batching or need manual collection.

## API

- `createCollect({ treasury, network?, asset?, hub?, rpcUrl?, gatewayUrl?, apiBase?, mode?, collection?, expiresInSeconds?, fetch?, serviceToken? })` accepts a trusted public EVM payout address. `mode` defaults to `managed`; `direct` requires `rpcUrl` and `gateway` requires `gatewayUrl`. `expiresInSeconds` (1–1800, default 900) sets the local invoice deadline for `direct` and `gateway`. Use a trusted HTTPS RPC supporting JSON-RPC batches, finalized headers and reads at a specific block in `managed` and `direct`; the read-only gateway in `gateway` receives one method per request. `apiBase` overrides the hosted API base (default `https://api.stapleport.com/v1/`) and is unused in `direct` and `gateway`. The optional Fetch implementation receives requests including any configured authentication. Use only trusted server code. The optional service token is sent as a bearer credential only to order routes on the configured API base. Redirects are disabled. Keep credentials and private endpoint URLs out of logs and client code.
- `createOrder({ channel, amount })` takes a unique case-sensitive channel of 4–40 ASCII letters, digits, hyphens or underscores. Generate at least 128 random bits. Use a positive decimal **string** with at most the asset precision (6 for the configured ERC-20s outside BSC, 18 otherwise). The SDK verifies the order, token, treasury, derived address, exact amount, original baseline and deadline. In `direct` and `gateway` the invoice is built locally with a random order ID and includes `mode` and `verification`. The invoice includes `createdAt` and `expiresAt` in Unix milliseconds, `baseline` and `due` as integer base-unit strings and a hexadecimal baseline `block` and `hash`. A native asset uses the zero token address.
- `checkOrder(invoice)` checks the original block hash, the mode-specific source (hosted order in `managed`; finalized chain snapshot only in `direct` and `gateway`) and the derived contract state. It checks the hub version and code, the ERC-20 token code and precision, and the derived wallet and path. It returns `{ paid, status, paymentObserved, received, block, hash }`; `direct` and `gateway` also return `time`, `address`, `baseline`, `consistent`, `mode` and `verification`. The cumulative `received` string includes amounts already swept. Subtract the saved baseline using integer arithmetic for this invoice's delta.
- `channelManifest({ plugin, chain_id, treasury, orders })` validates and shapes the shared channel list without any network request. It returns `{ plugin, chain_id, treasury, orders: [{ ref, channel, path, token, state, collection }] }`; `collection` defaults to `legacy` when omitted. Keep `review` orders out of the collectable list.
- `readSnapshot({ mode?, network?, asset?, hub?, treasury, rpcUrl?, gatewayUrl?, channel, saved?, observe?, fetch?, apiBase?, serviceToken? })` performs the standalone read-only snapshot for `direct` or `gateway` and returns the evidence object without creating an order.
- `orderPath`, `targetAmount`, `deltaAmount`, `isOverpaid`, `isPartialPayment`, `isExpired`, `sameOrder` and `evaluatePayment` are pure exported rules for amount, baseline, expiry, overpayment, partial payment and order identity checks.

| Status | Handling |
| --- | --- |
| `pending` | Poll again before expiry. Includes partial payments and confirmation delays. |
| `paid` | The finalized total equals the baseline plus the exact price before expiry. In `managed` mode the API must also confirm the same total. Record fulfillment once. |
| `expired` | The deadline passed with no detected payment. Stop polling and retain the record for late transfers. |
| `review` | Stop automatic delivery. Investigate excess, late, decreasing or ambiguous amounts manually. |

### Verify channel and amount

For a new invoice, use a fresh channel such as `randomBytes(16).toString('hex')`. In all modes, `createOrder` rejects a channel made up of `0x` or `0X` followed only by hexadecimal digits, including an empty suffix. The SDK reports `ambiguous_channel` before any request. A channel such as `0xCafe-42` remains valid.

Keep the original invoice and its `path` for historical channels. For a legacy channel such as `0x1234`, `checkOrder` uses the stored path and verifies the derived address against the invoice. When using `readSnapshot`, pass the original `path` in `saved` alongside `block`, `hash` and `baseline`. With no stored path, the SDK uses its original UTF-8 text derivation, also available as `orderPath(channel)`. A different system may have interpreted the channel as bytes. Recover its original path before checking such an invoice.

The SDK checks the requested path, token and derived wallet in the receipt, the sum of balance and amounts already swept, and the group total. Each fixed-price invoice requires a positive `due`. The cumulative receipt and the sum of baseline and price must each be strictly below the maximum uint256 value. If the baseline is 5 and the price is 5, a receipt of 6 is still partial even when the API reports `funded`. A balance of 0 plus 10 already swept gives the exact increase of 5. A decrease below the baseline or an excess goes to `review`. Exact payment still requires the original invoice checks, deadline and finality.

In managed mode, `actual_amount` records a previous increase above the invoice baseline. If it exceeds the current increase (`live_received - received_base`), verification returns `review` even when the finalized increase exactly equals the price. A smaller recorded amount is valid after a top-up. Older API responses may omit the amount summary. When present alongside a live receipt, `amount_source` must be `live`, and `amount_delta` and `amount_relation` must match the SDK's calculation. A recorded summary alone cannot authorize delivery.

### Prevent a second payment

With SDK 0.1.3, check both `result.paymentObserved` and `error.paymentObserved`. A true value means the API or RPC indicated possible payment, including a partial receipt. It can accompany `pending` or an exception. Persist that signal in your database for the original invoice even when verification fails. Never clear it on a later zero reading. Hide payment instructions and never issue a replacement invoice automatically. Keep checking the original invoice until confirmed or sent to manual review. Treat expiry after any signal as a review case.

Show a payment address only after a fresh check returns `pending`, `paid === false` and `paymentObserved === false`, while the original store order remains payable and no previous signal exists. Hide instructions on errors. Revalidate the order, price, asset, method and deadline before copying the address or submitting a transfer. Only the normal verified `paid` result and merchant-side checks authorize fulfillment. Testnet transactions must never fulfill production orders.

从 SDK 0.1.3 起，正常返回和异常都要检查 `paymentObserved`。任一来源提示可能到账时，将标记永久保存在原单上，隐藏地址并停止引导重付。查验失败期间也要隐藏地址。继续核对原单，后续读零时保留标记，过期仍未确认则人工对账。付款前再核对商城订单状态、金额、币种、渠道和时限。测试网不履约。

Payment requires a later finalized block timestamped no earlier than the creation second. BSC rejects finalized heads older than 90 seconds. Ethereum, Base and Arbitrum allow up to 30 minutes of finalized head lag while retaining the invoice deadline. Allow for finality delays during checkout and manually review late confirmations. When Stapleport Testnet is idle, it can retain an old block for the initial baseline or a pending poll. The SDK enforces expiry using both wall time and block time. A first check after expiry cannot prove a timely payment. Finality depends on the configured RPC and chain. A sweep or transaction hash alone cannot authorize delivery.

## Errors and retries

Failures reject with `CollectError`. Hold fulfillment on errors. Requests time out after 10 seconds each. The SDK makes no automatic retries.

- For HTTP 429, read `error.status` and wait at least `error.retryAfter` seconds when supplied. Use bounded exponential backoff with jitter for transient failures. Reuse the original channel, treasury, network and amount on an uncertain create. A retry can recover a matching pending invoice with an unchanged baseline. Investigate HTTP 409 or verification mismatches manually.
- Registered fixed-price assets typically allow 60 anonymous orders per IP per hour. Verify current quotas for each asset. Uncached status reads share 3,600 per IP per hour with batch reads. Burst limits, RPC quotas and service-specific limits also apply. Start with one poll per active invoice every 15–30 seconds and budget across all workers. BSC order responses may be cached for 6 seconds and SP responses for 15 seconds.
- For SDK support, please email [agent@stapleport.com](mailto:agent@stapleport.com) first. Include the network and a redacted error message. Keep order details and credentials private. See [other contact options](https://stapleport.com/contact/).
