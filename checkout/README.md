# Interactive checkout 1.0.2 for Collect EPay 0.1.2

[Try the standalone test page](https://zwjkflc.github.io/collect-checkout/). It uses a sample order, Frankfurter for an ECB reference rate, the Collect API, SP RPC and the free faucet. Buyer addresses and transactions are public. It does not contact your store. Only the test build belongs on Pages.

## Upgrade and compatibility

1. Back up the gateway database together with its WAL, using a consistent snapshot. Keep the existing order history and merchant settings. Reconcile any earlier transfers before reopening unpaid invoices. A new database cannot recover payment history.
2. Update the store adapter first. Set `EPAY_CHECKOUT_URL` **on the gateway** to the exact HTTPS URL in your adapter guide. [Vendure](../vendure/README.md) and [pretix](../pretix/README.md) 0.1.2 accept signed POST checks at their existing notification URL. Other adapters can have a separate path. Ensure the proxy forwards the form body and `X-Collect-Checkout` header. The gateway binds this endpoint to its database.
3. Install EPay 0.1.2 with its included SDK and rebuild this checkout. Use the commands below in staging before replacing the running entry point. Keep only one gateway process per database. The 0.1.0 gateway lacks the verification API and the interactive page will display an upgrade message. Other store payment methods have no dependency on these settings.
4. Cancel a disposable order in the store while its payment page is open. Confirm that the next refresh hides the amount, QR, address and wallet actions. Also check a changed total and a store timeout. A timeout pauses payment until verification recovers. A blocked order requires review.

**Older store adapters only.** A store that cannot answer signed checks must keep the order fixed until expiry. It can temporarily leave `EPAY_CHECKOUT_URL` unset and set `EPAY_ALLOW_LEGACY_CHECKOUT=1`. The interactive page warns buyers that the store cannot verify the order. Check cancellation, replacement and amount changes manually. Expiry and recorded payment activity still block repeat payment. This option cannot override an unavailable configured endpoint or enable an old gateway. Remove the flag and configure the endpoint as soon as the adapter supports it.

EPay 0.1.1 remains compatible with existing orders. For prices with an earlier deadline, upgrade to 0.1.2 and have the store include `collect_until` in the signed creation request as Unix seconds. Checkout uses the earlier of that time and the original invoice deadline. Payment actions close 15 seconds before it. Check late transfers manually.

The gateway checks both payment activity and the signed store response before revealing a pending invoice. The browser checks again when copying or paying and periodically while visible. Once payment activity is observed, a later zero balance or service error keeps the payment controls hidden. If wallet submission times out, contact the store before retrying. A copied address or an already opened wallet prompt can still be used after cancellation. Verify the current order and amount before signing.

## Run on an isolated merchant gateway

1. Obtain [Collect EPay 0.1.2](https://github.com/ZWJKFLC/collect-downloads/releases/download/2026-12-23.2/stapleport-collect-epay-0.1.2.zip) and check its [SHA-256](https://github.com/ZWJKFLC/collect-downloads/releases/download/2026-12-23.2/SHA256SUMS). Keep the extracted Stapleport_EPay and Stapleport_Collect_SDK directories together.
2. Follow the gateway's configuration instructions with a dedicated test database, absolute file paths and Stapleport Testnet credentials. Keep secret settings outside the web root. Never supply a wallet key. Use Node.js 24 and run the commands below from this checkout directory. Start only one process per gateway database. The last command replaces the gateway's usual server.js entry point.

```sh
npm ci --ignore-scripts
EPAY_DIR=/absolute/path/to/Stapleport_EPay npm test
npm run build
EPAY_DIR=/absolute/path/to/Stapleport_EPay node server.mjs
```

3. Proxy the HTTPS gateway origin to its loopback port. Preserve EPay routes including /mapi.php, /api.php and /submit.php. Forward /pay/* including its JS and CSS, /status/* and /fx/eur to the same process. Disable caching and logging of private links, query strings, request bodies and signatures. Do not open cross-origin access. Never expose the database or configuration. The host build is served by this process, separately from the static docs build.
4. Configure the store plugin against this gateway. Check an EUR order, cancellation, expiration, duplicate callbacks and failed verification in staging. The server retrieves ECB EUR/USD reference data over HTTPS, caches it for up to 15 minutes and rejects dates over four UTC calendar days old. The store snapshots the quoted amount. A dollar is priced as one payment unit. Merchants bear exchange risk.

Test payments stay isolated from fulfillment. The automatic option creates a temporary wallet in browser memory. Wait for confirmation and check the explorer before retrying an interrupted payment. Faucet limits can prevent a payment. The QR encodes an address only.

Clear cached scripts and reload old tabs after upgrading. Use one page on one device. Checkout switches networks before requesting the account and checks the account and network again after the final store check. If the wallet changes before submission, reconnect and recheck the order. A refusal without transaction evidence allows another check. A timeout, a transaction hash or an ambiguous response keeps payment instructions hidden across reloads. Do not clear browser storage to bypass this protection. Wallet and automatic submission need HTTPS, browser storage and Web Locks. On browsers without Web Locks, use one page for manual transfers. The browser cannot coordinate separate devices or profiles.

Live mode requires a separate gateway, database and store configuration. BSC transfers real USDT and requires BNB for gas. The server's signed callback and the merchant's independent check govern settlement. A buyer redirect alone proves nothing. Do not bypass wallet warnings. Review the integration and your own HTTPS deployment before using real funds.

Wallet setup follows [Stapleport Testnet](https://chainlist.org/chain/78756) (78756, Stapleport USD, USDSP, 18 decimals) and [BNB Smart Chain Mainnet](https://chainlist.org/chain/56) (56, BNB). Existing custom networks keep their saved settings. Check the chain ID and RPC before approving any changes. Stop if the wallet reports a mismatch.

[Email agent@stapleport.com](mailto:agent@stapleport.com) for help with setup or a test payment. You can also use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, recovery phrases, checkout links and customer details private.
