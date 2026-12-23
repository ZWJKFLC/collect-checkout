# Stapleport Collect for Bagisto 2.5.x

Independent extension for standard one-page checkout. Bagisto creates the order, renders checkout, checks finalized chain data and issues invoices. The store needs a trusted HTTPS JSON-RPC endpoint. No hosted checkout, SP account, API key, private key, external SDK, Node runtime or webhook is required. Sponsorship is optional and off by default.

## Upgrade to 0.1.2

For stores already using direct checkout, back up the store and database, including `stapleport_payments`. Keep the original network, treasury and order records. Finish any open EPay orders on the old installation before switching to direct checkout.

Replace the files in `packages/Stapleport/Collect`. From the Bagisto root, run `composer reinstall stapleport/bagisto-collect` if Composer copied the package into vendor. For a symlinked installation the updated files are already in place. Run `composer dump-autoload` and `php artisan view:clear`. Refresh any long-running PHP workers using the store’s normal deployment process. No new migration is required for this patch. Leave other payment methods enabled. Ask buyers to reload old checkout tabs.

Checkout now rechecks the order before copying or submitting a transfer. A partial receipt hides payment instructions. A positive reading that fails final verification can leave the order in `confirming` even if the next reading is zero. Keep reconciliation running. Only a verified exact total can issue an invoice. Check any unresolved transfer with the single-reference command below and compare it with the buyer’s transaction before taking action. Never ask for a second transfer while a payment is unresolved.

The wallet switches to the payment network before authorizing the account. If the account or chain changes during order verification, reconnect and check the original order. A timeout or possible transaction hash keeps the page locked. Check the wallet and store before taking further action. Do not clear payment storage to force another attempt. Browser wallet submission requires Web Locks and browser storage. On browsers without Web Locks use one page for a manual transfer. Locks do not coordinate different devices or browser profiles.

## Five-minute review setup

Use a disposable HTTPS store with fake products. Disconnect shipping, email, webhooks and digital delivery. Test invoicing triggers normal Bagisto events and can release goods. Never enable test payments in a real store.

1. Extract the Collect directory into packages/Stapleport/Collect in the Bagisto root. Check that packages/Stapleport/Collect/composer.json exists. Bagisto 2.5 includes a Composer path repository for packages/*/*. Use PHP 8.4+ with BCMath, OpenSSL, HTTPS streams (allow_url_fopen), Laravel 13 package discovery, transactional storage, a session and a shared cache with atomic locks.
2. Configure the store .env as below. Replace the placeholder with a separate test wallet's public receiving address, lowercase 0x plus 40 hex characters. Keep all keys in your own wallet. Set APP_URL to your HTTPS store and configure proxy trust correctly.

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
php artisan migrate
php artisan route:list --path=stapleport
```

4. Make a small USD basket, for example USD 1.25 including shipping and tax. Choose Stapleport Collect and place the order. Record the reference. Use **Get free test USDSP** on the payment screen or the [test faucet](https://faucet.stapleport.com/app/). Request native USDSP for your buyer wallet. Leave some for gas. The faucet is an external convenience with limits. A prefunded wallet works without it.
5. Connect a browser wallet, check chain 78756, then pay once. Alternatively, transfer exactly the displayed amount to the order address. The QR contains only the address. The page checks automatically. If a wallet shows a warning, stop. Coinbase Wallet has previously shown a risk warning for Stapleport. Never enter a seed phrase or secret key.
6. Check Sales → Orders for one paid invoice and one transaction. Repeat the status check to confirm idempotency. Physical orders normally move to processing and virtual orders may complete. With STAPLEPORT_TEST_INVOICES=false (default), test payments end at test_received and create no invoice. The flag must be true both when opening and when confirming an order for test invoicing.

## Canceled orders and late transfers

Pending orders reserve stock even in a test store. Before canceling an abandoned order, check the finalized payment and the order status. Canceling releases its inventory. A checkout timeout alone does not cancel a Bagisto order.

If funds arrive after cancellation, stop fulfillment and run the single-reference check below. Compare the chain, amount, invoice history and unswept balance. Bagisto cannot reopen a canceled order. Arrange a verified manual refund, or, if the buyer still wants the goods, check stock and use **Sales → Orders → Create Order**. Record the existing payment against the new order only once and cross-reference both orders. Do not ask the buyer to pay again. A sweep transfers funds to the treasury and does not refund the buyer.

See the [Bagisto maintainer's guidance](https://github.com/bagisto/bagisto/discussions/11689#discussioncomment-20588656) and [earlier inventory checks](../VERIFICATION.md#bagisto-inventory-and-replay).

## Checking orders after disabling or changing Collect

Use the store console before changing the network or treasury. The following commands also work while checkout is disabled. Keep their output private. Substitute your last order ID, checkout reference and staff ID.

```sh
php artisan stapleport:reconcile --history --limit=25
php artisan stapleport:reconcile --history --after=123 --limit=25
php artisan stapleport:reconcile REFERENCE --inspect --operator=staff42
```

History lists the last scheduled check time in Unix seconds, the recorded amount in base units and why a direct payment is pending or needs review. It makes no network requests. Zero check time means no completed scan. A scheduled scan warns about other configurations instead of treating them as current.

Inspection verifies the original network, treasury, token, contract, address and block history. For the configured network it uses the configured RPC. For another network it uses the built-in HTTPS endpoint for that chain. It can put an order on hold when funds appear. It cannot issue an invoice, change the payment method, release inventory or move funds. The Laravel log records the operator label, operation and reference digest. Successful checks include the order ID, state and observed amount. Protect log access and use distinct operator labels.

Compare the result with the buyer's transaction and **Sales → Orders**. Keep changed, canceled, expired or ambiguous orders under manual review. For an eligible pending payment, verify the original settings, restore them in the correct store and clear the config cache. Run `php artisan stapleport:reconcile REFERENCE --operator=staff42` once, then verify the invoice and transaction. This command can invoice a matching order. Resolve payments under newer settings before changing configuration again. Never enable test invoicing in a real store.

## Reconciliation and gas

Run the first command every minute from the store root with overlap prevention, even when the buyer closes the page. Monitor failures and size the batch to clear the queue within 30 minutes. Replace REFERENCE with the 32-character checkout reference. The second command checks one order and prints cumulative receipts and the current unswept balance in base units (10^18 per coin).

```sh
php artisan stapleport:reconcile --limit=25
php artisan stapleport:reconcile REFERENCE
php artisan stapleport:sweep REFERENCE
```

Payment confirmation and sweeping are separate. The buyer pays gas for their transfer. The last command generates a private HTML file for an order with a finalized positive balance. It sends nothing. Copy it securely to a trusted signing device. Inspect it, open with a wallet extension that supports local files or serve just this file on localhost. Check network, contract, treasury, expected net amount, protocol fees and gas before signing. The merchant or a trusted third party can pay sweep gas. The order address needs no gas top-up. Use native USDSP on testnet or BNB on BSC. The contract does not reimburse gas. Recheck after finalization. Never publish these files or accept an unverified signing page.

Optional STAPLEPORT_SPONSOR=true uses phpseclib/phpseclib 4 to register a channel before payment at https://api.stapleport.com/v1/orders. This shares the chain, treasury, token, random channel and expected amount. A missing library or failed registration leaves manual sweeping available. Registered means registration succeeded. Executor eligibility, fees, liquidity and gas availability determine execution. Check the unswept balance. Leave this off for fully independent operation.

## Operation and limits

- Trusted RPC defaults are https://rpc-test.stapleport.com on Stapleport Testnet (78756, native USDSP, hub 0xc8e7104416d30bd58782d373ec59b4d4066fc8f1) and https://bsc-dataseed.bnbchain.org on BSC (56, USDT 0x55d398326f99059ff775485246999027b3197955, hub 0x16c171e909c29d86267150f004bdd26a6b0d2743). Override STAPLEPORT_RPC with a trusted HTTPS endpoint supporting batches, finalized blocks, historical headers, code and calls. The wallet uses its own network provider. A dishonest RPC can misreport payments.
- BSC uses STAPLEPORT_NETWORK=bsc and STAPLEPORT_TEST_INVOICES=false. Verify treasury ownership and deployment independently. Use a separate store and database. BSC uses real money. No mainnet funds are needed for review.
- One USD maps to one payment unit. For EUR set STAPLEPORT_EUR_RATE in USD per EUR and STAPLEPORT_EUR_DATE in YYYY-MM-DD format, today UTC or up to four days earlier. Maintain and verify rates locally. Quotes round up to cents. Other currencies or fractional-cent cart totals are unsupported. Clear config cache after changes.
- Only an exact finalized total verified within 30 minutes can trigger invoicing. Partial payments remain pending. Overpayments, changed orders and receipts first verified after the deadline need manual review. An empty expired order stops polling. Inspect late transfers with the single-reference command. Check chain records and order status before manual action. Refunds and cancellation are manual. Cancel abandoned orders in Bagisto to release reserved inventory.
- Back up stapleport_payments including paths and treasury before changes. Keep network and treasury unchanged until all orders are reconciled and swept. For older EPay installations finish all outstanding payments on the old version first. Old callbacks are absent here. Do not roll back payment tables or discard records.

## Verification

For the checkout regression test, export `SP_RENDER` pointing to an empty temporary directory before running the simulated Bagisto test below. Run `node packages/Stapleport/Collect/tests/checkout.mjs` with `playwright-core` and Chromium available in the test environment. The test uses the rendered pages with a simulated wallet and status endpoint. Remove the temporary files afterwards.

Tested on Bagisto 2.5 at 629b1ca, Laravel 13, PHP 8.5 and MariaDB. Run composer audit on the host before deployment. Run php tests/protocol.php from this folder for simulated RPC checks or append --live for read-only probes. php tests/sweep.php uses Node only for development tests. From a seeded disposable Bagisto root with development factories, APP_ENV=testing, APP_URL=https://store.example.org and a database ending in _test, run php packages/Stapleport/Collect/tests/bagisto.php. It rolls back its test records.

On SP Testnet we verified a [1.25 USDSP payment](https://blockscan-test.stapleport.com/tx/0x59fe65243c7bdc8bcba67da271e628ab548e362ac519bdcfe58f88ee006eed81) and a [third-party sweep](https://blockscan-test.stapleport.com/tx/0x9a3ecabdfb8958195df40649767b8dd530b5bb167bd4d295321e799c368499ed). The treasury received 1.25 USDSP. BSC transfers and automatic sponsorship were simulated. Live BSC checks were read-only.

For setup help use `/ask` in [Collect support on Discord](https://discord.gg/R2mCNM9GgT). Keep keys, checkout links and customer details private.
