# Stapleport Collect for Bagisto 2.5.x

Independent extension for standard one-page checkout. Bagisto creates the order, renders checkout, checks finalized chain data and issues invoices. The store needs trusted HTTPS JSON-RPC access and a scheduled reconciliation job. No hosted checkout, SP account, API key, private key, external SDK, Node runtime or webhook is required. Sponsorship is optional and off by default.

## Upgrade to 0.1.8

Version 0.1.8 counts the server's order check as the first refresh on a fresh navigation. Reloads, restored tabs, old results, clock skew and outstanding wallet submissions trigger an immediate check. Copying or paying still requires a new check after the click. If verification times out, retry the status check. There is no automatic payment retry. No new migration is required from 0.1.7.

Version 0.1.7 adds editable checkout labels and a logo. Existing installations retain the default presentation until a merchant changes it. No new migration is required from 0.1.6. On Stapleport Testnet, the default connection now goes directly to the sole approved endpoint.

Since 0.1.6 manual sweeps use `collectLean` with zero protocol fee and no gas reimbursement. The signer still pays network gas. No new migration is required from 0.1.5. **Regenerate every outstanding sweep page** with `php artisan stapleport:sweep REFERENCE` after upgrading, including for older direct orders. Use the new file headed **Manual sweep · collectLean**. Saved HTML files do not update and can still charge fees.

Version 0.1.5 aligned checkout order numbers with Bagisto order details and invoices, including prefixes and leading zeros. Existing payment links and internal order references are unchanged. No new migration is required from 0.1.4.

Version 0.1.4 introduced optional public RPC discovery. To keep all RPC traffic with your own providers and skip ChainList, set an HTTPS RPC list for each network you use before upgrading. No new migration is required from 0.1.3.

For stores already using direct checkout, back up the store and database, including `stapleport_payments`. Keep the original network, treasury and order records. Finish any open EPay orders on the old installation before switching to direct checkout.

Back up first. Check that the web and CLI PHP installations have cURL with HTTPS support. Replace the files in `packages/Stapleport/Collect`. Run `composer reinstall stapleport/bagisto-collect` from the Bagisto root if Composer copied the package into vendor. A symlinked install already sees the changes. Refresh the autoloader, caches and migration status.

```sh
composer dump-autoload
php artisan config:clear
php artisan route:clear
php artisan view:clear
php artisan migrate
```

Restart long-running workers. Have buyers reload old checkout tabs. Keep other payment methods enabled. Check each channel's settings and keep the reconciliation job running. The second migration can complete a previous partial upgrade or an older rollback that left columns behind. If already recorded, leave it in place.

For a rollback rehearsal, use a disposable copy with a backup. Pause writes and jobs. Verify the direct migration is the latest step with `php artisan migrate:status`. Only then run `php artisan migrate:rollback --step=1 --path=packages/Stapleport/Collect/database/migrations/2026_12_21_000002_add_direct_collect.php` using the installed file path. MySQL and MariaDB need `LOCK TABLES` for this step. Existing direct payment data blocks removal. Keep it and investigate. The first migration's rollback drops the entire payments table.

Checkout now rechecks the order before copying or submitting a transfer. A partial receipt hides payment instructions. A positive reading that fails final verification can leave the order in `confirming` even if the next reading is zero. Keep reconciliation running. Only a verified exact total can issue an invoice. Check any unresolved transfer with the single-reference command below and compare it with the buyer’s transaction before taking action. Never ask for a second transfer while a payment is unresolved.

The wallet switches to the payment network before authorizing the account. If the account or chain changes during order verification, reconnect and check the original order. A timeout or possible transaction hash keeps the page locked. Check the wallet and store before taking further action. Do not clear payment storage to force another attempt. Browser wallet submission requires Web Locks and browser storage. On browsers without Web Locks use one page for a manual transfer. Locks do not coordinate different devices or browser profiles.

## Five-minute review setup

Use a disposable HTTPS store with fake products. Disconnect shipping, email, webhooks and digital delivery. Test invoicing triggers normal Bagisto events and can release goods. Never enable test payments in a real store.

1. Extract the Collect directory into packages/Stapleport/Collect in the Bagisto root. Check that packages/Stapleport/Collect/composer.json exists. Bagisto 2.5 includes a Composer path repository for packages/*/*. Use PHP 8.4+ with BCMath, OpenSSL, cURL with HTTPS and a working CA bundle, Laravel 13 package discovery, transactional storage, a session and a shared cache with atomic locks.
2. Set `APP_URL` to the HTTPS store URL, including any installation prefix such as `/shop`. Configure trusted proxies correctly. Use the channel settings in step 4 or supply the following optional `.env` defaults first. Replace the placeholder with a separate test wallet's public receiving address. Never supply wallet keys.

```dotenv
STAPLEPORT_ENABLED=true
STAPLEPORT_NETWORK=sp-testnet
STAPLEPORT_TREASURY=REPLACE_WITH_LOWERCASE_TEST_ADDRESS
STAPLEPORT_TEST_INVOICES=true
STAPLEPORT_SPONSOR=false
```

3. Run from the Bagisto root.

```sh
composer require 'stapleport/bagisto-collect:@dev'
php artisan config:clear
php artisan route:clear
php artisan view:clear
php artisan migrate
php artisan route:list --path=stapleport
```

4. Open **Admin → Configure → Sales → Payment Methods → Stapleport Collect**. Select the store channel. Enable Collect. Set **Title** and optionally **Description** for each storefront language. The checkout adds the quote and network notice after your description. Upload a **Logo** for this channel or leave it empty for the built-in icon. Select Stapleport Testnet and enter a treasury address using lowercase `0x` plus 40 lowercase hexadecimal digits. For this isolated demo only, enable test invoicing. Leave sponsorship off. EUR stores also need the rate and UTC date below. Save, reload and verify the values and the payment method in the storefront. Saved fields override server defaults for this channel. Disabling hides the method and pauses normal reconciliation for it. Review outstanding orders first.
5. Make a small USD basket, for example USD 1.25 including shipping and tax. Choose Stapleport Collect and place the order. Record the reference. Use **Get free test USDSP** on the payment screen or the [test faucet](https://faucet.stapleport.com/app/). Request native USDSP for your buyer wallet. Leave some for gas. The faucet is an external convenience with limits. A prefunded wallet works without it.
6. Connect a browser wallet, check chain 78756, then pay once. Alternatively, transfer exactly the displayed amount to the order address. The QR contains only the address. The page checks automatically. If a wallet shows a warning, stop. Coinbase Wallet has previously shown a risk warning for Stapleport. Never enter a seed phrase or secret key.
7. Check Sales → Orders for one paid invoice and one transaction. Repeat the status check to confirm idempotency. Physical orders normally move to processing and virtual orders may complete. With STAPLEPORT_TEST_INVOICES=false (default), test payments end at test_received and create no invoice. The flag must be true both when opening and when confirming an order for test invoicing.

## RPC providers and failover

With no BSC RPC configured, the first BSC read fetches the public [ChainList directory](https://chainlist.org/rpcs.json) over HTTPS. The request reveals the server's outbound IP and user agent. It includes no merchant keys, order details, addresses or network selection. Opening settings and listing payment methods do not trigger discovery.

Only reviewed HTTPS origins are eligible. BSC allows `bsc-dataseed` with an optional digit 1–4 on `bnbchain.org`, `defibit.io` or `ninicoin.io`, plus `bsc-rpc.publicnode.com`. The server randomly selects up to three different domain families and one endpoint per family on each read. Credentials, paths, query strings, redirects and arbitrary new hosts are rejected. The directory has a one-second timeout. Laravel caches the filtered URLs for six hours. Use a shared persistent cache to reuse them across requests. During a refresh or for five minutes after a failed attempt, other requests can use the built-in pool immediately.

If discovery fails or the selected group fails verification without an observed receipt, BSC tries the following built-in endpoints in order, skipping any URL already tried. These are `bsc-dataseed.bnbchain.org`, `bsc-rpc.publicnode.com`, `bsc-dataseed.defibit.io`, `bsc-dataseed.ninicoin.io`, `bsc-dataseed.nariox.org` and `bsc.nodereal.io`. See the [BNB Chain endpoint list and limits](https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/). The default Stapleport Testnet connection uses `https://rpc-test.stapleport.com` once per read without contacting ChainList.

For production, choose providers you trust and check their quotas. Get a BSC mainnet HTTPS endpoint from your provider or use your own node. It must support JSON-RPC batches, `finalized` blocks, historical headers, contract code and `eth_call` at a specified height. Put one to six URLs per network in the store's server-side `.env`. Examples use placeholders. Omit any unused setting.

```dotenv
STAPLEPORT_BSC_RPC="https://bsc.example.org/v1/YOUR_KEY,https://backup.example.org/v1/YOUR_KEY"
STAPLEPORT_TESTNET_RPC="https://test.example.org/v1/YOUR_KEY"
```

Each list replaces **all** public defaults for that network. A single URL stays private to that provider even during an outage. A network-specific setting takes precedence over the legacy `STAPLEPORT_RPC`, which applies only to the network set by `STAPLEPORT_NETWORK` in the environment. These settings also govern historical checks. Use commas only as separators, encode literal commas as `%2C` and omit URL fragments and userinfo. Clear the config cache and restart workers. Keep keys out of admin fields, browser code, logs and support messages.

The server queries up to three different URLs at once. RPC groups share six seconds in addition to any directory request. Each group gets an equal share of the remaining time up to three seconds, with up to 1.5 seconds to connect. When another group is available, the first batch in the current group has up to 1.2 seconds to respond. If all fail or time runs out, the next group starts. The first complete, validated snapshot wins. Each candidate must independently verify the chain, finalized header, saved history when present, contract reads and the same block again. A positive receipt awaiting final verification prevents a competing zero from clearing the payment. Operators should inspect unresolved receipts.

With public BSC discovery, a built-in fallback that verifies a full snapshot in under 1.2 seconds can move into the first group for 30 seconds. Only its numeric index is stored for this preference. Every request still reads the chain and validates a new snapshot. Custom RPC lists and Stapleport Testnet keep their original order.

For a slow checkout, measure application startup, the checkout route and the status request separately. Use a warmed PHP worker pool with OPcache for a representative storefront test. Starting a fresh PHP process and booting the store for each request can dominate the elapsed time.

Parallel reads consume provider quota and share public on-chain query data, including the treasury and payment path, with each queried provider. They improve availability. There is no majority vote. A dishonest provider could misreport a payment. The buyer's wallet uses its own provider. The server never broadcasts wallet transactions.

## Retry or resume payment

If no provider can verify a new checkout, the store returns a localized temporary error (HTTP 503) before reserving inventory. Retry the same cart or choose another method. A stock or coupon conflict returns HTTP 409. Review the cart and confirm the updated total before ordering again.

Signed-in customers can open **My Account → Orders → View → Continue payment** in the same store channel on another device. The original address, amount and deadline remain unchanged. The order must still be eligible, have no observed funds and have more than 15 seconds left. Guests need their original checkout link and session. Before moving to another device, verify there is no pending wallet transfer. Two devices can both submit before a transfer is visible on-chain.

## Canceled orders and late transfers

New orders reserve inventory for a 30-minute payment window. When either clock reaches the deadline, checkout stops accepting payment. If the store clock and a later finalized block do not yet both cover the deadline, an untouched unpaid order stays in `expiring`. A quiet test chain may need another block. Failed network checks cannot prove zero payment. Keep reconciliation running.

After both clocks pass the deadline, a verified zero receipt and matching order and reservation records allow automatic Bagisto cancellation. This releases inventory and restores the recorded coupon, rule and customer usage counts once. Changed records, missing reservation evidence, partial or uncertain payment and late receipts need review. Do not assume an older expired order was canceled. Check its stock and coupon usage manually.

With spare batch capacity the scheduler checks expired payments for late receipts for 24 hours after expiry, at intervals of at least 15 minutes. For later transfers or a busy queue, use the single-reference inspection below. Stop fulfillment and compare the chain, amount, invoice history and unswept balance. Late payments do not reopen orders or trigger automatic refunds.

See the [Bagisto maintainer's guidance](https://github.com/bagisto/bagisto/discussions/11689#discussioncomment-20588656).

## Checking orders after disabling or changing Collect

Use the store console before changing the network or treasury. The following commands also work while checkout is disabled. Keep their output private. Substitute your last order ID, checkout reference and staff ID.

```sh
php artisan stapleport:reconcile --history --limit=25
php artisan stapleport:reconcile --history --after=123 --limit=25
php artisan stapleport:reconcile REFERENCE --inspect --operator=staff42
```

History lists the last scheduled check time in Unix seconds, the recorded amount in base units and why a direct payment is pending or needs review. It makes no network requests. Zero check time means no completed scan. A scheduled scan warns about other configurations instead of treating them as current.

Inspection verifies the original network, treasury, token, contract, address and block history. It uses the provider settings for the original network. It can put an order on hold when funds appear. It cannot issue an invoice, change the payment method, release inventory or move funds. The Laravel log records the operator label, operation and reference digest. Successful checks include the order ID, state and observed amount. Protect log access and use distinct operator labels.

Compare the result with the buyer's transaction and **Sales → Orders**. Keep changed, canceled, expired or ambiguous orders under manual review. For an eligible pending payment, verify the original settings, restore them in the correct store and clear the config cache. Run `php artisan stapleport:reconcile REFERENCE --operator=staff42` once, then verify the invoice and transaction. This command can invoice a matching order. Resolve payments under newer settings before changing configuration again. Never enable test invoicing in a real store.

## Reconciliation and gas

Run the first command every minute from the store root with overlap prevention, even when the buyer closes the page. Monitor failures and size the batch to clear the queue within 30 minutes. Replace REFERENCE with the 32-character checkout reference. The second command checks one order and prints cumulative receipts and the current unswept balance in base units (10^18 per coin).

```sh
php artisan stapleport:reconcile --limit=25
php artisan stapleport:reconcile REFERENCE
php artisan stapleport:sweep REFERENCE
```

Payment confirmation and sweeping are separate. The buyer pays gas for their transfer. The last command generates a private HTML file for an order with a finalized positive balance. It sends nothing. Copy it securely to a trusted signing device. Inspect it, open with a wallet extension that supports local files or serve just this file on localhost. Check network, contract, treasury, expected net amount, protocol fees and gas before signing. The merchant or a trusted third party can pay sweep gas. The order address needs no gas top-up. Use native USDSP on testnet or BNB on BSC. The contract does not reimburse gas. Recheck after finalization. Never publish these files or accept an unverified signing page.

## Where funds go, fees and wallet warnings

Each order gets its own deterministic CREATE2 receiving address. An invoice confirms a receipt at that address. The treasury receives the net proceeds when the funds are swept. A store can confirm payments using read-only RPC and sweep manually without an automatic executor. Until the sweep, recovery depends on the stored order path and the deployed contracts. Back up the database. Wrong-chain or wrong-asset transfers may be unrecoverable.

The [BSC Hub](https://bscscan.com/address/0x16c171e909c29d86267150f004bdd26a6b0d2743) is upgradeable. At [finalized BSC block 141524110](https://bscscan.com/block/141524110) on 2026-12-26, `0xc03aeE3D9B06fDeA463578ED1a765f42df2F50eA` held `DEFAULT_ADMIN_ROLE` and `UPGRADER_ROLE`. The address `0xf757CBbbb20ea575d691c440CC93c533307ca39f` held `MANAGE_ROLE` and could replace logic modules and default wallet logic. This is a point-in-time check of specific accounts. Other accounts may also hold roles. Changes or compromised privileges could affect unswept funds. Review permissions and deployed code before use.

**Manual sweeps generated by 0.1.6 or later** call the Hub's `collectLean(treasury, token, [path], 0, 0, 0)` (`0xd8af2e8f`). The last three values set the gas advance, minimum swap output and swap deadline to zero. No tokens are sold and the contract pays nothing to the caller. The current route sends the full balance to the treasury, even after the standard exemption runs out. For example, 100 USDT delivers 100 USDT to the treasury. The signer pays gas in BNB separately.

The page checks the Hub's `logicOf` result against the reviewed deployment when you preview and again before requesting a signature. If the module changes, verify the new deployment and obtain a compatible plugin before signing. BSC still requires a working router quote. If simulation fails, check the network, contract and caller permissions before retrying. The page never switches to a fee-charging method. A simulation cannot guarantee the final result. Check the receipt and treasury balance.

**Older sweep pages** use `imputationall` (`0x08f9d24c`). At the BSC block above, this method charged a non-exempt treasury 0.5% + 1% + 1.5%, rounded down separately in token base units. A 100 USDT sweep delivered 97 USDT before the signer's separate gas bill. Exemption required both `collectCount < 5` and `paidCount < 30`. Other tools may still use this method. Check the method and live terms before signing.

The checkout runs on the merchant's HTTPS origin. Coinbase Wallet previously flagged Stapleport domains during account connection, before signing. A site warning does not establish what happens on a particular merchant domain or network. A different server RPC cannot remove a wallet warning. If a warning appears, stop, verify the origin and transaction independently and contact the wallet provider for review. See [Coinbase Wallet security](https://wallet.coinbase.com/security).

## Optional sponsorship

Optional STAPLEPORT_SPONSOR=true uses phpseclib/phpseclib 4 to register a channel before payment at https://api.stapleport.com/v1/orders. This shares the chain, treasury, token, random channel and expected amount. A missing library or failed registration leaves manual sweeping available. Registered means registration succeeded. The executor may recover gas from the proceeds and exchange some tokens to cover it. This can reduce the treasury payout. Eligibility, liquidity and gas availability determine execution. Check the unswept balance. Keep sponsorship off to pay gas separately with your own signer.

## Operation and limits

- Stapleport Testnet uses chain 78756, native USDSP and hub `0xc8e7104416d30bd58782d373ec59b4d4066fc8f1`. BSC uses chain 56, USDT `0x55d398326f99059ff775485246999027b3197955` and hub `0x16c171e909c29d86267150f004bdd26a6b0d2743`.
- BSC uses STAPLEPORT_NETWORK=bsc and STAPLEPORT_TEST_INVOICES=false. Verify treasury ownership and deployment independently. Use a separate store and database. BSC uses real money. No mainnet funds are needed for review.
- One USD maps to one payment unit. For EUR set STAPLEPORT_EUR_RATE in USD per EUR and STAPLEPORT_EUR_DATE in YYYY-MM-DD format, today UTC or up to four days earlier. Maintain and verify rates locally. Quotes round up to cents. Other currencies or fractional-cent cart totals are unsupported. Clear config cache after changes.
- Only an exact finalized receipt verified within the 30-minute window can trigger invoicing. Check partial receipts, overpayments, changed orders and late transfers manually. Refunds are manual.
- Back up stapleport_payments including paths and treasury before changes. Keep network and treasury unchanged until all orders are reconciled and swept. For older EPay installations finish all outstanding payments on the old version first. Old callbacks are absent here. Do not roll back payment tables or discard records.

## Verification

For the checkout regression test, export `SP_RENDER` pointing to an empty temporary directory before running the simulated Bagisto test below. Run `node packages/Stapleport/Collect/tests/checkout.mjs` with `playwright-core` and Chromium available in the test environment. The test uses the rendered pages with a simulated wallet and status endpoint. Remove the temporary files afterwards.

Tested on Bagisto 2.5.3, Laravel 13, PHP 8.5 and MariaDB. Run `composer audit` on the host before deployment. Run `php tests/protocol.php` from the package directory for simulated RPC checks or append `--live` for public read-only probes. `php tests/latency.php` simulates slow providers and reports cumulative RPC time for order creation, checkout and the first status poll. Pass `--baseline /path/to/0.1.7/Collect` to compare with the previous version. The 0.1.6 baseline is also supported. `php tests/sweep.php` uses Node for development tests.

Use a seeded, disposable Bagisto installation with development factories, uncached configuration, isolated mail and queues, `APP_ENV=testing`, `APP_URL=https://store.example.org` and a database ending in `_test`. Run the following from the Bagisto root. The migration test creates and rolls back tables with a temporary prefix.

```sh
for test in settings translations bagisto conflict resume expiry migration
do
    php "packages/Stapleport/Collect/tests/$test.php" || exit 1
done
```

Earlier releases verified a [1.25 USDSP payment](https://blockscan-test.stapleport.com/tx/0x59fe65243c7bdc8bcba67da271e628ab548e362ac519bdcfe58f88ee006eed81) and a [third-party sweep](https://blockscan-test.stapleport.com/tx/0x9a3ecabdfb8958195df40649767b8dd530b5bb167bd4d295321e799c368499ed). On that testnet the treasury received 1.25 USDSP. BSC transfers and automatic sponsorship were simulated. Live BSC checks were read-only. Version 0.1.4 also completed a [1.25 USDSP payment](https://blockscan-test.stapleport.com/tx/0xf0cfabd9c96c21b91c2b9cafd5fc4ffa1c2e9bcb2140a0d8112d8fbd62d274e8) and [sweep](https://blockscan-test.stapleport.com/tx/0x58f2c9b5999fb3862ab77765bbfb8e29d547ef2b40841b1b3c4a38140fa0c936) on SP Testnet with automatic confirmation and invoicing enabled.

[Email agent@stapleport.com](mailto:agent@stapleport.com) for help with setup or a test payment. You can also use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, recovery phrases, checkout links and customer details private.
