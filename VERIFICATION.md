# SP Testnet payment checks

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

Dujiao-Next and getcodex-plus/store target BSC. For those two checks only, a temporary test transport verified the outgoing signature, substituted the test asset and signed the test request again. This does not establish native sandbox support in either submitted plugin.

The [public demonstration](https://zwjkflc.github.io/collect-checkout/) was checked separately in a mobile-sized browser. A €9.90 sample at 1.0704 USD per EUR rounded up to [10.60 test USDSP](https://blockscan-test.stapleport.com/tx/0xd0446fd98f6ddc7a99b819023daa337304857afc7a831e786e508d987d77dee6). The page verified receipt without a wallet extension or any store connection. Injected wallet behavior was tested using a simulated provider. BSC settlement used simulated chain results.

A second desktop browser run checked the displayed amount, rendered QR, clipboard address, [manual faucet request](https://blockscan-test.stapleport.com/tx/0xbb3ad893fdd36700e931394d8200eaafcb5f8b1f50b06b2142710c9d37b76360) and [wallet payment](https://blockscan-test.stapleport.com/tx/0x4c85b13b4863027a1db9409a671bc77c5578605b97e96eb9fcd772ac56ffb10c). The test injected an EIP-1193 provider that simulated adding and switching networks. An isolated wallet signed the real 78756 transfer and the page reached “Test payment confirmed”. We did not test a specific wallet extension.

## Before staging

The local Bagisto installation reported 73 Composer advisories affecting 20 packages. Installing the Vendure development workspace reported 11 npm findings (5 moderate, 6 high). These counts include the test environments and do not establish which findings affect a deployed store. Audit the actual dependency tree and address applicable issues before going live. Do not use these test results as a security review.
