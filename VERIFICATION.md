# Stapleport Testnet payment checks

## One-product Shop demo

On 2026-12-28 the [Shop demo](https://zwjkflc.github.io/collect-checkout/shop/?lang=en) used the [SP testnet faucet](https://faucet.stapleport.com/app/?chainId=78756) to pay one order directly. A mobile-size browser preview created a fresh order and made one request to `POST /v1/claim/amount`. The [faucet transaction](https://blockscan-test.stapleport.com/tx/0x9305996647e4a48e4432081854b6b04b6396ccc57c9f5a0a71eee270ee0b952a) in block 2157 recorded a single distribution of 1 USDSP. The receiving balance rose from 0 to 1 USDSP. The browser signed no transaction. Three reloads and a language change showed the same demo code with no further payment.

The initial Pages version used the standard faucet and a temporary wallet for [a separate 1 USDSP test](https://blockscan-test.stapleport.com/tx/0x36c011e46e38e6b340325443bbedbe6d679bb26b60c12c7a255617a2e75a382d). The Shop page now requests the exact amount only. It never retries an uncertain submission or falls back to the default claim. The standard checkout's independent test flow still uses its own temporary wallet.

The page checks the order ID, chain, native asset, treasury, channel, receiving address, exact amount, expiry and finalized on-chain receipt. A pending order or mismatched amount releases no code. The demo code is a browser-generated illustration. It cannot be redeemed and uses no inventory. A real shop must verify receipts and assign stock on its own server. This exercise does not test merchant payout, refunds or settlement.

Rebuild with `npm run build` from `checkout/`. The Shop route and its entry link belong to the public Pages build only. The hosted merchant checkout excludes them.

See [direct Bagisto verification](bagisto/README.md#verification) for the independent RPC version. The Bagisto EPay results below cover the earlier adapter.

On 2026-12-19 we exercised order creation through adapter probes and isolated EPay 0.1.0 instances, then sent free native USDSP on chain 78756. These are protocol checks. They do not cover an end-to-end purchase in every storefront. Each row below reached Collect `test_paid`, EPay status 0, and zero notification attempts. No mainnet transfers were made.

| Integration | Test route | USDSP | Transaction |
| --- | --- | ---: | --- |
| Bagisto | Adapter test mode | 1.00 | [0x02c6679179…](https://blockscan-test.stapleport.com/tx/0x02c6679179246759590397445f2ab1c3709e503dedabdda3d8fc66293fd74dea) |
| Vendure | Adapter test mode | 1.00 | [0xb96e5cc733…](https://blockscan-test.stapleport.com/tx/0xb96e5cc733884bf938b4113f97bc5e0920ade8bd7f9ba98861cd630cf509164f) |
| pretix | Adapter test mode | 1.00 | [0xe7e252a276…](https://blockscan-test.stapleport.com/tx/0xe7e252a2760198116e293b9474181859b7a23f67af08323c42598627497d6fbe) |
| KitfoxPay | Adapter test mode | 1.01 | [0xe64fc216b4…](https://blockscan-test.stapleport.com/tx/0xe64fc216b4014be91d539e38683a32ac4646c863a40786fff0b6567fe7a96178) |
| Xboard | Adapter test mode | 1.01 | [0xb6564c7c43…](https://blockscan-test.stapleport.com/tx/0xb6564c7c43f0c1a13a6b7a9bd385983c43b74e1b3f7033bf34a3ae7f31935801) |
| acg-faka | Adapter test mode | 1.01 | [0xaec41130b1…](https://blockscan-test.stapleport.com/tx/0xaec41130b1873e6c54b89217a5566d3436dca682de8c44a98c07fbfdac70685a) |
| Panelica | Adapter test mode | 1.00 | [0x79021511c9…](https://blockscan-test.stapleport.com/tx/0x79021511c9283b401bb4daee499d24be69774b022e99399913a074dc3ecc9320) |
| Dujiao-Next | Transport substitution | 1.00 | [0x4a482668a0…](https://blockscan-test.stapleport.com/tx/0x4a482668a0f7abf7007a767ed2664660f948fb08994657e8e6ee98c9c8ea023b) |
| getcodex-plus/store | Transport substitution | 1.01 | [0x14984fd388…](https://blockscan-test.stapleport.com/tx/0x14984fd388d8c46c6c159032e14dce51845ef123273c8d372e615d309ec03d39) |

The original Dujiao-Next and getcodex-plus/store adapters targeted BSC only. For those two checks only, a temporary test transport verified the outgoing signature, substituted the test asset and signed the test request again. Those two historical runs have been superseded by native orders below.

The [public demonstration](https://zwjkflc.github.io/collect-checkout/) was checked separately in a mobile-sized browser. A €9.90 sample at 1.0704 USD per EUR rounded up to [10.60 test USDSP](https://blockscan-test.stapleport.com/tx/0xd0446fd98f6ddc7a99b819023daa337304857afc7a831e786e508d987d77dee6). The page verified receipt without a wallet extension or any store connection. Injected wallet behavior was tested using a simulated provider. BSC settlement used simulated chain results.

A second desktop browser run checked the displayed amount, rendered QR, clipboard address, [manual faucet request](https://blockscan-test.stapleport.com/tx/0xbb3ad893fdd36700e931394d8200eaafcb5f8b1f50b06b2142710c9d37b76360) and [wallet payment](https://blockscan-test.stapleport.com/tx/0x4c85b13b4863027a1db9409a671bc77c5578605b97e96eb9fcd772ac56ffb10c). The test injected an EIP-1193 provider that simulated adding and switching networks. An isolated wallet signed the real 78756 transfer and the page reached “Test payment confirmed”. We did not test a specific wallet extension.

## Native sandbox orders

All four adapters issued their own signed USDSP orders on 2026-12-19. The test harness routed the requests to isolated local gateways without rewriting payment fields or signatures. EUR orders used the gateway’s ECB quote. The CNY storefront used 720 fen per unit. Each payment ran in a 390 × 844 browser on the interactive merchant checkout, including QR rendering, clipboard, countdown, explorer links and automatic confirmation.

| Adapter | Order | USDSP | Payment | Block and receipt |
| --- | ---: | ---: | --- | --- |
| [Dujiao-Next](verification/dujiao-test-channel.png) | €0.99 | 1.06 | No extension | [895](https://blockscan-test.stapleport.com/tx/0xe93e49e8f9caa6706465ddfefd463a1221dba17dd8ed267002873fd9d800bcfb) |
| AI store | ¥7.21 | 1.01 | Wallet | [901](https://blockscan-test.stapleport.com/tx/0xcced390a7983ca7a3536bfb03131956bdf4cb8b55d76ce442d51671cda201e1d) |
| ERPNext | €0.99 | 1.06 | No extension | [892](https://blockscan-test.stapleport.com/tx/0x314c539208f0d7f52475fb0640a4b8c1e014e2a6cf6eedb6e8da03d6e3dc06a7) |
| Odoo | €0.99 | 1.06 | Wallet | [897](https://blockscan-test.stapleport.com/tx/0xbc53283adf2f74f26dcb332adcbc3af74b1462ff30a0748ec81e995dcc1020ba) |

The no-extension flow created a one-use payer and requested free coins in the browser. The wallet flow called the faucet by address, simulated network addition and switching through an injected EIP-1193 provider and used a temporary signer for a real transfer. RPC receipts matched the destination and amount on chain 78756. The checkout showed “Test payment confirmed”. A signed gateway query returned `test_paid`, status 0 and no notification for each order. No production credit, stock movement or fulfillment was tested. Wallet prompts may differ in a real extension.

## Standalone PHP integrations

These mobile browser runs used free USDSP on Stapleport Testnet (78756). The server recorded test payments only. No fulfillment or live settlement was exercised.

| Integration | Order | USDSP | Receipt | Scope |
| --- | --- | ---: | --- | --- |
| Rainbow EPay | 6.66 CNY | 1.00 | [0x4c78e0add9…](https://blockscan-test.stapleport.com/tx/0x4c78e0add9d0d1edd2939f09e15e7ee04d005670e518c1da3e344fb41a97da3b) | Isolated PHP host components and MariaDB |
| acg-faka 3.8.8 | 6.66 CNY | 1.00 | [0xba518fbf0f…](https://blockscan-test.stapleport.com/tx/0xba518fbf0f3e6ee8d55992fa66ebc6177cd490097a314e6572683aa6f015375e) | Standalone plugin, PayFactory and Smarty with a SQLite order fixture |
| Omnipay 3 | 0.85 EUR | 0.91 | [0x1aecdb5bf3…](https://blockscan-test.stapleport.com/tx/0x1aecdb5bf32927617e1cffbfb2844ef361f4c0f2c671f43402ffefba13684243) | Local gateway with omnipay/common 3.5.1 and SQLite |
| MPAY V1.4.0 | 6.66 CNY | 1.00 | [0xe88363ac86…](https://blockscan-test.stapleport.com/tx/0xe88363ac862a98491af56a161542b5c692d75a6c01d6bb2d9232825d389b8fa9) | Host request and result classes with SQLite. Replayed the same checkout after assigning a distinct payment code |
| MPAY V2 [884a061](https://github.com/techhaha/mpay_v2/tree/884a06193d0059288437cba788f169d1ceb747fe) | 6.66 CNY | 1.00 | [0x643d847274…](https://blockscan-test.stapleport.com/tx/0x643d84727433f577e887f89950ec01ff1a0414d876d81bed2fd09db58e275789) | Mobile checkout recognized the transfer. Plugin query returned pending without a paid amount. |

The [MPAY V2 tests](https://github.com/ZWJKFLC/mpay-v2-stapleport/tree/v0.1.0/tests) separately exercised the host query, callback and payment lifecycle with SQLite and simulated external services. Query, callback and repeated query credited the business order once. No live merchant notifications were sent.

## Jeepay

The [Jeepay extension](https://github.com/ZWJKFLC/jeepay-stapleport/tree/v0.1.0) created a 0.85 EUR order from Java. The PHP checkout showed [0.91 USDSP received](https://blockscan-test.stapleport.com/tx/0x4f5653ace9858dc9687f0f23a84916ca40be07175c3f923593fc62ab969a571b) on chain 78756. The Java channel still returned WAITING. Seven Maven modules compiled and the registration SQL ran against two upstream tables on MariaDB 10.11. Reissue tests used simulated external responses, database updates and notifications. This run did not start the complete merchant site.

## Bagisto inventory and replay

An isolated [Bagisto 2.5](https://github.com/bagisto/bagisto/tree/629b1cac60d447dd8504e732e94165add19c8aa6) installation with PHP 8.5, Laravel 13 and MariaDB 10.11 passed 79 assertions with simulated gateway responses. One physical SKU had ten units throughout. Available counts reflect a refreshed inventory index.

| Step | Reserved | Available | Result |
| --- | ---: | ---: | --- |
| Create a pending order before redirect | 1 | 9 | No payment yet |
| Cancel that unpaid order | 0 | 10 | Reservation released |
| Deliver a late payment notification | 0 | 10 | HTTP 400. Order stays canceled and needs reconciliation |
| Pay a second order and repeat its notification | 1 | 9 | One paid invoice, one transaction and no shipment |
| Create a test order for the same SKU and simulate test payment | 2 | 8 | Pending, no invoice or transaction for the test order |
| Cancel the test order | 1 | 9 | The paid order stays in processing |

Use separate test inventory. This check excludes concurrent requests, live settlement, queues and physical shipment.

## Host checks separate from the public transfers

- Dujiao-Next passed Go checks across 194 packages, 79 admin tests, the admin build and a browser check of the channel editor. A pending order may reserve stock.
- The AI store passed 312 tests against an isolated PostgreSQL database and a production-build browser check of saving and reopening the channel. It uses CNY and a configured unit price.
- On ERPNext 15 with MariaDB we submitted a USD Payment Request and exercised the guest endpoints. A status-zero notification left the invoice outstanding. With a simulated live gateway, two notifications produced one submitted Payment Entry.
- On Odoo 19 with PostgreSQL all nine module tests passed on installation and again on upgrade. Live payment events were simulated.

We compared the network name, chain ID, native currency, RPC and explorer passed to the wallet against the [chain registry](https://chainid.network/chains.json) for both networks. This does not verify the approval screen or guarantee that an installed wallet will accept the request without a warning.

## Before staging

The local Bagisto installation reported 73 Composer advisories affecting 20 packages. Installing the Vendure development workspace reported 11 npm findings (5 moderate, 6 high). These counts include the test environments and do not establish which findings affect a deployed store. Audit the actual dependency tree and address applicable issues before going live. Do not use these test results as a security review.
