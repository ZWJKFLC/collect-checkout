# Interactive checkout for Collect EPay 0.1.0

[Try the standalone test page](https://zwjkflc.github.io/collect-checkout/). It uses a sample order, Frankfurter for an ECB reference rate, the Collect API, SP RPC and the free faucet. Buyer addresses and transactions are public. It does not contact your store. Only the test build belongs on Pages.

## Run on an isolated merchant gateway

1. Obtain [Collect EPay 0.1.0](https://collect.stapleport.com/downloads/stapleport-collect-epay-0.1.0.zip). The archive used for testing had SHA-256 `000b6310d5a4b58f236b13dfcb5110e860e0eff0ac223f8729d4f3138712a261`. Keep the extracted Stapleport_EPay and Stapleport_Collect_SDK directories together. This add-on depends on this version's routing and database schema.
2. Follow the gateway's configuration instructions with a dedicated test database, absolute file paths and Stapleport Testnet credentials. Keep secret settings outside the web root. Never supply a wallet key. Use Node.js 24 and run the commands below from this checkout directory. Start only one process per gateway database. The last command replaces the gateway's usual server.js entry point.

```sh
npm ci --ignore-scripts
npm test
npm run build
EPAY_DIR=/absolute/path/to/Stapleport_EPay node server.mjs
```

3. Proxy the HTTPS gateway origin to its loopback port. Preserve EPay routes including /mapi.php, /api.php and /submit.php. Forward /pay/* including its JS and CSS, /status/* and /fx/eur to the same process. Disable caching and logging of private links, query strings, request bodies and signatures. Do not open cross-origin access. Never expose the database or configuration. The host build is served by this process, separately from the static docs build.
4. Configure the store plugin against this gateway. Check an EUR order, cancellation, expiration, duplicate callbacks and failed verification in staging. The server retrieves ECB EUR/USD reference data over HTTPS, caches it for up to 15 minutes and rejects dates over four UTC calendar days old. The store snapshots the quoted amount. A dollar is priced as one payment unit. Merchants bear exchange risk.

Test payments stay isolated from fulfillment. The automatic option creates a temporary wallet in browser memory. Wait for confirmation and check the explorer before retrying an interrupted payment. Faucet limits can prevent a payment. The QR encodes an address only.

Live mode requires a separate gateway, database and store configuration. BSC transfers real USDT and requires BNB for gas. The server's signed callback and the merchant's independent check govern settlement. A buyer redirect alone proves nothing. Do not bypass wallet warnings. Review the integration and your own HTTPS deployment before using real funds.

Wallet setup follows [Stapleport Testnet](https://chainlist.org/chain/78756) (78756, Stapleport USD, USDSP, 18 decimals) and [BNB Smart Chain Mainnet](https://chainlist.org/chain/56) (56, BNB). Existing custom networks keep their saved settings. Check the chain ID and RPC before approving any changes. Stop if the wallet reports a mismatch.

Need help with setup or a test payment? Use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, checkout links and customer details private.
