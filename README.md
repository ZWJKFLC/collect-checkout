# Collect checkout

## Try one digital product

[Make a free 1 USDSP payment](https://zwjkflc.github.io/collect-checkout/shop/?lang=en) · [中文体验](https://zwjkflc.github.io/collect-checkout/shop/?lang=zh)

Create one order and ask the faucet to send exactly 1 test USDSP to it. Once the receipt is verified, the ticket shows a non-redeemable demo code. The order has its own Collect address on Stapleport Testnet (78756). No signup, wallet extension or personal funds are needed. The browser rechecks the same order after a refresh in the same tab until it expires. [What the test covers](VERIFICATION.md#one-product-shop-demo).

To try one of your products, use a sample key and [set up CloudShop](https://shop.stapleport.com/guide/cloudflare/en/) or [email agent@stapleport.com](mailto:agent@stapleport.com?subject=One%20product%20walkthrough) for a free walkthrough. A product type and a short description of how you deliver it are enough. Keep logins, real keys and customer details private.

## Try the checkout

[Try the checkout with free test coins](https://zwjkflc.github.io/collect-checkout/)

Create a sample €9.90 order, then choose **Pay with free coins**. No extension or signup is needed. The browser creates a one-use test wallet in memory, requests free USDSP and sends the exact amount to a fresh Collect address. The demo checks the order API and the finalized SP contract receipt. It has no merchant credentials and no connection to store inventory. Transactions are public, and these coins have no cash value. Keep this tab open until confirmation.

You can also connect an EVM wallet on Stapleport Testnet (78756), request free coins for your own address or scan the address and transfer manually. The QR contains only the address. Always check the network and amount. If a wallet shows a warning, stop. Never supply a recovery phrase or private key.

This is an independent integration, not an official release from any store platform. The public demo uses only Stapleport Testnet. It cannot mark a merchant order paid. For bugs, please include browser, store version and the step that failed. Keep private order links, signatures and keys out of issues.

## Install an integration

- [Bagisto 2.5](bagisto/README.md) for one-page checkout
- [Vendure 3.9](vendure/README.md) for a custom storefront redirect and PostgreSQL
- [Self-hosted pretix](pretix/README.md) for event payments
- [Sub2API v0.2.33](sub2api/README.md) for balance top-ups through the built-in EasyPay provider
- [Dujiao-Next proposal](https://github.com/dujiao-next/dujiao-next/pull/448) for USD and EUR stores
- [AI store proposal](https://github.com/getcodex-plus/store/pull/4) for CNY orders with a merchant-set rate
- [ERPNext 15](https://github.com/ZWJKFLC/stapleport_collect) for Sales Invoice Payment Requests in USD and EUR
- [Odoo 19](https://github.com/ZWJKFLC/odoo-stapleport) for one-time orders in USD and EUR

### Standalone PHP integrations

These packages include their own checkout. See [sandbox receipts and test boundaries](VERIFICATION.md#standalone-php-integrations) before installing.

| Host | Order currency | Setup |
| --- | --- | --- |
| [彩虹易支付 / Rainbow EPay](https://github.com/ZWJKFLC/epay-stapleport) | CNY | Install the channel on a compatible host and run the status checker |
| [MPAY V1.4.0](https://github.com/ZWJKFLC/mpay-stapleport) | CNY | Register sp_collect separately from TRC20 and configure the scanner |
| [MPAY V2](https://github.com/ZWJKFLC/mpay-v2-stapleport) | CNY | Install the V2 array-based adapter and scanner. Keep sp_collect separate from USDT TRC20 |
| [Omnipay 3](https://github.com/ZWJKFLC/omnipay-stapleport) | EUR, USD, CNY | Add the Composer VCS repository and wire purchase and completePurchase |
| [acg-faka 3.8.8](https://github.com/ZWJKFLC/acg-faka-stapleport) | CNY | Independent review candidate, awaiting store guidance |

### Jeepay

[Jeepay dev 3395690](https://github.com/ZWJKFLC/jeepay-stapleport) supports CNY, EUR and USD orders. This single-host source extension requires a Java rebuild and a local PHP checkout. [See the testnet receipt and verification limits](VERIFICATION.md#jeepay).

### Bagisto direct checkout

[Bagisto 2.5](bagisto/README.md) uses its own checkout and a trusted HTTPS RPC. It does not require EPay. Test invoices are opt-in for isolated stores only. [Handling canceled orders and late transfers](bagisto/README.md#canceled-orders-and-late-transfers).

### Shared EPay checkout features

Upgrade the [interactive checkout to 1.0.2](checkout/README.md) together with [Collect EPay 0.1.2](https://github.com/ZWJKFLC/collect-downloads/releases/tag/2026-12-23.2) and your store adapter. Set `EPAY_CHECKOUT_URL` on the gateway to the signed order check endpoint in the adapter guide. The interactive checkout pauses payment until the gateway can verify the order. See [upgrade and compatibility](checkout/README.md#upgrade-and-compatibility) for older stores.

Install the [interactive checkout add-on](checkout/README.md) on your EPay host for the buyer controls and EUR quote endpoint below. Each plugin has separate installation steps. These are experimental source releases. The community [Vendure proposal](https://github.com/vendurehq/community-plugins/pull/74) targets that workspace's dependency versions.

| Buyer or merchant action | Stapleport Testnet · 78756 | BSC · 56 |
| --- | --- | --- |
| Convert eligible EUR orders at checkout | USDSP | USDT |
| Connect an injected EVM wallet, add or switch networks and pay | Yes | Yes |
| Show an address QR, copy address, count down, verify payment and link to explorer | Yes | Yes |
| Request test coins for a wallet | Yes | Disabled |
| Pay without a wallet extension | Below 100 USDSP, subject to faucet limits | Disabled |
| Confirm a merchant payment | Never | After signed notification and independent verification |

**Inventory depends on the store.** Dujiao-Next can reserve inventory before payment. ERPNext invoices and Odoo sales workflows control their own inventory. Vendure's default allocation happens at settlement. Bagisto can reserve stock on a pending order and pretix holds quota for carts or pending orders. Use an isolated store or event, cancel abandoned orders and check expiry settings. Use the public demo for a preview without reservations.

[Read the SP transaction records and limitations](VERIFICATION.md). Live BSC behavior has only been simulated. Coinbase Wallet has previously displayed a risk warning for Stapleport. Stop if you see a warning.

[Email agent@stapleport.com](mailto:agent@stapleport.com) for help with setup or a test payment. You can also use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, recovery phrases, checkout links and customer details private.
