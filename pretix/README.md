# Stapleport Collect for pretix

[Try a standalone Stapleport Testnet payment](https://zwjkflc.github.io/collect-checkout/) · [Install the interactive checkout and EUR endpoint](../checkout/README.md)

An unofficial, experimental payment provider for **self-hosted pretix**. It is maintained independently of the pretix project. The plugin redirects the buyer to a merchant-operated Stapleport Collect EPay checkout. Use one isolated gateway, merchant and public treasury per pretix installation. Every enabled event shares that configuration.

| Mode | Buyer pays | What pretix does |
| --- | --- | --- |
| Test event and `sp-testnet` | Native test USDSP on Stapleport Testnet, chain 78756 | Keeps the payment pending. Even `test_paid` has status 0 and never confirms tickets. |
| Live event and `bsc` | USDT on BNB Smart Chain, chain 56 | Confirms a matching payment after a signed notification and an independent order query. |

**Stop if your wallet shows a risk warning.** Coinbase Wallet has previously shown a warning. Pause and independently verify the domain, network, asset, receiving address and amount with the organizer. Never bypass a warning. Keep BNB for gas on BSC. Blockchain transfers are irreversible. The plugin has no automatic refunds.

## Price and reservation

* Only USD and EUR events are supported. One USD is quoted as one USDT in live mode or one test USDSP in test mode. The merchant assumes the exchange risk.
* For EUR, expose `GET /fx/eur` on the gateway's HTTPS origin. This additional route is required alongside EPay 0.1.2 for EUR events. Return HTTP 200 with JSON such as `{"currency":"EUR","usd":"1.1723","date":"2026-12-18"}`. Return the UTC date of the source quote. The provider rejects future dates and dates older than four UTC calendar days. Return an error if no current quote is available.
* The first payment attempt multiplies the EUR total by the decimal USD-per-EUR rate and rounds up to a whole cent. For example, 12.50 EUR at 1.1723 costs 14.66 USDT. The gateway shows the amount to pay. Check it before transferring. A timeout or invalid quote prevents checkout. The original amount and currency, rate, date, converted amount and merchant reference are stored on the pretix payment before submitting it. Issued invoices keep their terms even when rates change. A new payment can have a different quote.
* Standard pretix quotas already include unexpired cart reservations. Pending and paid orders also count toward quotas. The plugin opens checkout after order creation and leaves inventory and expiry to pretix. An unpaid or test order may reserve tickets until pretix expires or cancels it. Check the event's payment deadlines and scheduled expiry jobs. An expired gateway invoice alone does not release tickets.

## Install and configure

Tested with Python 3.12, Django 5.2 and pretix 2026.10.2. Use a separate test installation first. Use PostgreSQL for production row locking.

1. Download [Stapleport Collect EPay 0.1.2](https://github.com/ZWJKFLC/collect-downloads/releases/download/2026-12-23.2/stapleport-collect-epay-0.1.2.zip) separately. Follow the included `Stapleport_EPay/README.md` with Node.js 24. Keep the SDK next to the gateway. Use one process per persistent SQLite database, back up the database and WAL consistently and protect them outside the web root. Set `EPAY_DB` to its absolute path and `EPAY_TREASURY` to a public address. Never supply a wallet key or recovery phrase. Keep `EPAY_ALLOW_GET_KEY` unset.
2. Install this package from its root in the same Python environment as pretix and include it in each web and worker deployment.

   ```sh
   python -m pip install .
   python -m pretix check
   ```

3. Set the following service environment variables. Use a protected secret store. Keep test and production secrets, databases, gateways and treasuries separate.

   | pretix | Gateway | Value |
   | --- | --- | --- |
   | `PRETIX_STAPLEPORT_NETWORK` | `EPAY_NETWORK` | `sp-testnet` by default, or `bsc` for live events |
   | `PRETIX_STAPLEPORT_ORIGIN` | `EPAY_ORIGIN` | For example `https://pay.example.com` with no trailing slash |
   | `PRETIX_STAPLEPORT_PID` | `EPAY_PID` | Merchant ID of 1–12 digits without a leading zero |
   | `PRETIX_STAPLEPORT_KEY` | `EPAY_KEY` | Same random secret, generated from 32 random bytes encoded as hex |
   | Generated notification URL | `EPAY_NOTIFY_URL` | For example `https://tickets.example.com/_stapleport/notify/` |
   | Same generated notification URL | `EPAY_CHECKOUT_URL` | For example `https://tickets.example.com/_stapleport/notify/` |
   | Generated return URL | `EPAY_RETURN_URL` | For example `https://tickets.example.com/_stapleport/return/` |

4. Restart pretix web and worker processes. Enable **Stapleport Collect** in the event's plugin settings, then enable the provider in payment settings. Copy the displayed URLs exactly. Use the main pretix site URL, HTTPS on port 443 and publicly resolvable IPv4 for notifications. Configure trusted proxy forwarding so Django sees secure requests. Avoid redirects, disable caching and redact paths, query strings and request bodies in logs and analytics.
5. Open a test order. Check that the correct network, asset and amount appear and that a test payment never marks the order paid. Before enabling live use, review the integration and verify the deployed TLS, proxy, rate source, notification delivery, concurrency and expiry behavior.

## Operations

Before upgrading, pause new Collect orders, back up both databases and record outstanding payment references. Install provider 0.1.2 on all workers and web servers. No new pretix tables are required. Keep the original merchant ID, network and gateway database for old payments.

After a timeout, retry the same payment. The provider first sends a signed order lookup by the original reference. A matching pending invoice reuses the old trade and price. When EPay confirms the reference never existed and the EUR rate has expired, the provider saves a fresh rate and shows the updated amount. Check the new amount before trying again. If the gateway is unavailable, still creating the invoice, or has seen any payment, stop and reconcile the original reference. Older EPay 0.1.1 still accepts new invoices and existing notifications but cannot prove absence. Do not delete the old record to force a new quote.

Use pretix provider 0.1.2 with EPay 0.1.2 and [interactive checkout](../checkout/README.md). Older gateways can still create invoices but cannot check the current pretix order. Upgrade all three and configure the gateway's `EPAY_CHECKOUT_URL` for protection against a stale payment link.

Allow signed form POSTs with `X-Collect-Checkout: 1` at the existing notification URL. These checks verify the event, payment provider, saved amount, current order and deadline without issuing tickets. GET notifications still handle settlement. Cancel a disposable pending order or switch its payment method in staging and verify that refreshing the checkout hides the QR and payment controls.

The plugin signs EPay V1 requests using the protocol's legacy MD5 format over verified HTTPS. It sends a random merchant reference with the payment ID, generic ticket description, amount, asset and callback URLs to `/mapi.php`. The client IP field uses a loopback placeholder. The browser return page is informational and cannot confirm an order.

The notification handler verifies the signature, locks the payment and order, matches the saved quote and checks both IDs against a signed `/api.php` request. The gateway must report the same merchant, amount, network and asset with `status=1` and `collect_status=paid`. Matching retries receive `success` without a second confirmation. Changed, expired or incompatible pending orders require investigation.

Monitor the gateway's verification and notification queues. The gateway is designed for low-volume use. If payment is delayed or the invoice enters review or expires, reconcile both IDs and all transfers manually before accepting another payment. Never ask buyers to send the full amount again while a transfer may be outstanding. Settlement to the treasury is separate from invoice confirmation and may incur additional fees. Handle refunds and any required accounting manually.

## Local checks

In an isolated Python environment with Node.js 24 and the extracted EPay bundle available, run the following from the plugin root.

```sh
python -m pip install . pytest pytest-django
export EPAY_DIR=/absolute/path/to/Stapleport_EPay
npm ci --omit=dev --prefix "$EPAY_DIR/../Stapleport_Collect_SDK"
PRETIX_CONFIG_FILE=/dev/null python -m pytest --ds=pretix.testutils.settings -q tests
```

Four integration cases use the real gateway on `127.0.0.1:17371` with a simulated chain, exchange rate and callback delivery. They skip when `EPAY_DIR` is unset. These checks do not transfer funds or exercise public TLS.

For an optional separate testnet invoice, run `python tests/testnet_probe.py 1.00` against a local test gateway with the test service's `EPAY_NETWORK`, `EPAY_ORIGIN`, `EPAY_PID`, `EPAY_KEY`, `EPAY_NOTIFY_URL`, `EPAY_RETURN_URL` and `EPAY_PORT` exported. This script uses loopback HTTP, requires `sp-testnet`, creates and queries an invoice and never sends funds. Pass a second argument to retry a specific merchant reference.

Licensed under AGPL-3.0-only. Code, tests and documentation were prepared with OpenAI Codex assistance. No independent security audit has been performed.

[Email agent@stapleport.com](mailto:agent@stapleport.com) for help with setup or a test payment. You can also use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, recovery phrases, checkout links and customer details private.
