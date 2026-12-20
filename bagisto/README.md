# Stapleport Collect for Bagisto

[Try a standalone Stapleport Testnet payment](https://zwjkflc.github.io/collect-checkout/) · [Install the interactive checkout and EUR endpoint](../checkout/README.md)

An unofficial Bagisto 2.5 payment extension from the Stapleport side. Bagisto and Webkul do not maintain or endorse it. Customers pay a quoted amount of **USDT on BNB Smart Chain (BSC, chain 56)** through a merchant-operated [Stapleport Collect](https://collect.stapleport.com/) gateway. The extension never asks for wallet keys.

**Wallet safety** — Coinbase Wallet has previously displayed a risk warning for Stapleport. If any wallet or browser shows a warning, stop and investigate before proceeding. Never bypass a warning. Check the network, token, destination, amount and expiry before paying. Network fees and treasury settlement costs are separate. Refunds require manual reconciliation and payment.

## Compatibility and pricing

Tested with [Bagisto 2.5 at 629b1ca](https://github.com/bagisto/bagisto/tree/629b1cac60d447dd8504e732e94165add19c8aa6), Laravel 13, PHP 8.5, MariaDB and the standard one-page basket checkout. Requires PHP 8.4+ with BCMath, Laravel package discovery, a session and shared cache with atomic locks, and a transactional database. Check your own dependencies with `composer audit` before deployment. The tests below use simulated chain results.

- The cart, channel and base currency codes must each be USD or EUR. Positive order and base totals must be exact to the cent. USD orders use 1 USD = 1 USDT.
- EUR orders require an additional HTTPS `GET /fx/eur` on the gateway origin. The stock [Collect EPay 0.1.0 archive](https://collect.stapleport.com/downloads/stapleport-collect-epay-0.1.0.zip) handles checkout and order queries. Serve the FX endpoint separately on that origin for EUR support.
- An example response is `{"currency":"EUR","usd":"1.1723","date":"2026-12-18"}`. The positive decimal string gives USD per EUR. Its date must fall within today or the preceding four UTC calendar days. With that rate EUR 12.50 becomes 14.66 USDT, rounding up to the next cent. A valid quote can be reused for five minutes in the same cart session. On a failed or invalid lookup the method is unavailable. Check the final amount on the payment page.
- An order locks its original and base amounts, currencies, rate, reference date and token amount. Retries and callbacks use this snapshot. Bagisto invoices retain their order currency and transaction amounts use Bagisto's base currency.

## Install in a test store

**Use a separate store with its own inventory.** Test payments cannot settle a live invoice, but creating a pending order still reserves stock. For a physical SKU with ten units, one test checkout can leave nine available. Check for any real payment before canceling an unpaid order in Bagisto. Cancellation releases the reservation. A late payment after cancellation needs manual reconciliation. [Inventory and replay checks](https://github.com/ZWJKFLC/collect-checkout/blob/main/VERIFICATION.md#bagisto-inventory-and-replay)

1. Run a separate self-hosted EPay gateway following its bundled instructions. Isolate the test store, gateway database, treasury, merchant ID and secret from production. Disable external fulfillment and customer notifications. Use HTTPS on both public origins.
2. Copy the extension folder to `packages/Stapleport/Collect` under the Bagisto root so it contains this README and `composer.json`. Bagisto 2.5 includes a Composer path repository for `packages/*/*`. With that entry in place, run these commands in the Bagisto root.

```sh
composer require 'stapleport/bagisto-collect:@dev'
php artisan config:clear
php artisan route:clear
php artisan migrate
php artisan route:list --path=stapleport
```

3. Configure the store's environment. The empty secret below keeps checkout unavailable. Inject the same dedicated random 32–128 printable ASCII character secret as the gateway's `EPAY_KEY` through your secret manager. Keep it out of source control and logs.

```dotenv
APP_URL=https://store.example.org
APP_DEBUG=false
STAPLEPORT_ENABLED=true
STAPLEPORT_NETWORK=sp-testnet
STAPLEPORT_ORIGIN=https://pay.example.org
STAPLEPORT_PID=1234
STAPLEPORT_KEY=
```

4. Match `EPAY_ORIGIN`, `EPAY_NETWORK` and `EPAY_PID` to the corresponding store values. Use canonical HTTPS origins without port, path or trailing slash. Set the gateway endpoints to the exact public URLs shown below with your store domain.

```dotenv
EPAY_NOTIFY_URL=https://store.example.org/stapleport/notify
EPAY_RETURN_URL=https://store.example.org/stapleport/return
```

5. Refresh configuration with `php artisan config:cache` and reload long-running workers. Secure the origin behind your ingress, reject direct HTTP, strip client-supplied forwarding headers and set trusted forwarding headers yourself. Keep TLS certificate verification enabled. Avoid caching these routes or logging callback query strings, checkout URLs and request bodies.

## Checkout and operations

- **Test mode** uses test USDSP on Stapleport Testnet (78756). Never send real assets. Place a test basket order, check the quoted amount and follow the redirect. A test payment can reach gateway state `test_paid` with status 0. The extension rejects all test notifications and never invoices or fulfills test orders.
- **Stock** is reserved by Bagisto for stock-managed products as soon as it creates the pending order, before the gateway redirect. This includes test and abandoned checkouts. Native pending-order events can trigger emails or third-party automations. Never ship based on order creation. Reconcile test, expired, failed and late payments against the gateway. Cancel unpaid pending orders through Bagisto when safe to release their reservations. The extension does not automatically cancel orders or release inventory.
- **Retries** use the same session-bound checkout URL and merchant reference. If a redirect fails, retry that page in the original session. Check both systems before placing another order or manually changing an order. The gateway receives a random order reference, a generic name, amount, client IP and fixed URLs.
- **Live mode** requires separate production configuration with both network settings set to `bsc`. The return page only displays information. Only a valid HTTPS EPay callback followed by a signed server-side order query can trigger payment. The extension checks both order IDs, merchant, asset, network, exact amount, paid state and stored Bagisto totals. It locks payment and order records before creating a paid invoice and transaction. Replays are acknowledged without creating duplicates. A paid physical order still needs shipment. Payment confirmation concerns the invoice address. Verify treasury settlement separately.
- **Reconciliation** uses `stapleport_payments.order_id`, `reference` (EPay `out_trade_no`) and `trade` (EPay `trade_no`). A missing `paid_at` means the extension has not confirmed payment. Investigate unacknowledged notifications, canceled orders and mismatches before acting. To stop new checkouts set `STAPLEPORT_ENABLED=false` and refresh configuration. Keep routes, merchant settings and the secret available for outstanding notifications. Drain pending payments before changing gateway identity.

## Local verification

Run the offline protocol and pricing checks from this package.

```sh
php tests/protocol.php
```

For the integration test use a **disposable**, migrated and seeded Bagisto 2.5 installation with development dependencies, this extension installed, PHP cURL, Node.js 24+, `APP_ENV=testing`, `APP_URL=https://store.example.org` and a database name ending in `_test`. Use a default USD channel with an active inventory source. Run from the Bagisto root, passing the extracted directory containing EPay's `gateway.js`.

```sh
node packages/Stapleport/Collect/tests/gateway.mjs /absolute/path/to/Stapleport_EPay
```

The test uses the real gateway with in-memory SQLite, simulated Collect and FX responses and a loopback transport on ports 17351–17353. It exercises Bagisto's payment registry, order creation, inventory reservation and cancellation, redirect retry, callback and return routes, invoice creation, replay protection and testnet isolation. It rolls back its database transaction. It does not verify live TLS, browser checkout, chain settlement or production integrations.

Need help with setup or a test payment? Use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, checkout links and customer details private.
