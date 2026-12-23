# Changelog

## 0.1.2 (2026-12-23)

- Check gateway issuance before recovering an interrupted EUR checkout. Refresh stale rates only for verified missing references.
- Allow an explicit retry of an expired invoice only after the gateway confirms no payment. Keep prior attempts and verify settlement against each saved quote.

## 0.1.1 (2026-12-23)

- Add a signed read-only POST order check at the notification URL for Collect EPay 0.1.1.
- Block stale checkout links after a change of channel, method, payment state, total or currency.
- Cover disabled payment methods, canceled orders and repeat settlement in the Vendure integration test.

## 0.1.0 (2026-12-19)

- Add hosted Stapleport Collect checkout for USD and EUR orders in Vendure 3.9.
- Persist original totals, EUR quotes and rounded amounts before invoice creation.
- Verify BSC USDT payments with a signed notification and a signed gateway query.
- Support isolated SP testnet USDSP invoices with settlement disabled.
