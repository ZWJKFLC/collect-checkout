# Stapleport Collect for Sub2API

[中文接入指南](Stapleport_EPay/README.md#sub2api-余额充值) · [English setup](Stapleport_EPay/README.md#sub2api-setup)

通过 Sub2API v0.2.33 内置易支付接收余额充值。独立运行 Collect EPay 0.2.1 候选版和 SDK 0.1.7，无需修改 Sub2API 源码。

Use the built-in EasyPay provider in Sub2API v0.2.33 for balance top-ups. Run the Collect EPay 0.2.1 candidate with SDK 0.1.7 as a separate gateway. No Sub2API source changes are required.

## 安装与自测 · Install and test

使用 Node.js 24。将 `Stapleport_EPay` 和 `Stapleport_Collect_SDK` 复制到同一父目录，或用以下命令检出。已复制时，从 `Stapleport_EPay` 目录执行第一条 `npm` 命令及后续步骤。

Use Node.js 24. Keep `Stapleport_EPay` and `Stapleport_Collect_SDK` side by side. Use the sparse checkout below or copy both folders and start at the first `npm` command inside `Stapleport_EPay`.

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/ZWJKFLC/collect-checkout.git
cd collect-checkout
git sparse-checkout set sub2api
cd sub2api/Stapleport_EPay
npm ci --ignore-scripts --include=dev --prefix ../Stapleport_Collect_SDK
npm run check --prefix ../Stapleport_Collect_SDK
npm test --prefix ../Stapleport_Collect_SDK -- test/modes.isolated.js
npm run check
npm test
```

## 配置与核对

1. 按[网关部署说明](Stapleport_EPay/README.md#deploy)启动独立实例。显式设置 `EPAY_MODE=sub2api`，用 `EPAY_DB` 指向专用 SQLite 文件。查单会在 URL 和表单中传密钥，下单前先对应用与代理日志脱敏。
2. 以 BSC USDT 为例，易支付自定义方式和上游 `type` 都填 `usdt`，渠道 ID 留空。网关的 `EPAY_CNY_PER_TOKEN` 是商户每枚代币的固定人民币报价。Sub2API 的余额充值倍率决定每元增加多少美元余额，对全站生效。
3. 示例报价为 8.00 CNY/USDT，倍率为 0.125，未设手续费或优惠时，8.00 CNY 应付 1.000000 USDT。核对订单为 `COMPLETED`，重试通知后余额合计只增加 1.00 USD。测试链不会入账。

[隔离验收](Stapleport_EPay/README.md#5-隔离验收范围)使用原版 Sub2API、模拟 BSC RPC 和本地 HTTPS 通知。未实付，未验证公网通知、生产归集或订阅。

## Configure and verify

1. Follow the [deployment guide](Stapleport_EPay/README.md#deploy) for a dedicated instance. Explicitly set `EPAY_MODE=sub2api` and point `EPAY_DB` to a separate SQLite file. Order lookups send the key in both the URL and form. Redact application and proxy logs before creating orders.
2. For BSC USDT, set both the custom EasyPay method and upstream `type` to `usdt`. Leave channel IDs blank. The merchant sets a fixed CNY price per token with `EPAY_CNY_PER_TOKEN`. The site-wide Sub2API top-up multiplier controls USD credit per CNY across all payment methods.
3. With a sample price of 8.00 CNY/USDT, a multiplier of 0.125 and no fees or promotions, 8.00 CNY costs 1.000000 USDT. Verify a `COMPLETED` order and a single 1.00 USD credit even after notification retries. Testnet payments never credit balances.

[Isolated checks](Stapleport_EPay/README.md#sub2api-setup) used unmodified Sub2API, simulated BSC RPC and local HTTPS notifications. They did not cover real transfers, public notification delivery, production settlement or subscriptions.
