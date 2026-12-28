export function copy(zh) {
  const t = (en, cn) => zh ? cn : en
  const words = {
    brand: t('Shop demo','Shop 体验'),
    language: t('中文','English'),
    headline: t('Pay with test coins. Get a demo code.','付一笔测试币，领一个示例码'),
    sub: t('No signup, wallet app or real money needed.','免注册、免装钱包，不花真钱。'),
    net: t('SP Testnet · 78756','SP 测试链 · 78756'),
    count: t('Qty 1','共 1 件'),
    item: t('Demo pass','体验通行证'),
    stubTitle: t('Sample code','示例码'),
    label0: t('Order','建单'),
    label1: t('Pay','试付'),
    label2: t('Code','取码'),
    start: t('Create free test order','创建免费测试订单'),
    pay: t('Get free coins & pay 1 USDSP','水龙头领币并试付 1 USDSP'),
    again: t('New test order','再体验一笔'),
    refresh: t('Check order again','重新核对订单'),
    receipt: t('View transaction ↗','查看链上交易 ↗'),
    merchant: t('Still checking payment screenshots?','还在靠截图核款、手动发码？'),
    offer: t('Tell us what you sell and how you deliver it. We can walk through one sample for free. Leave out customer data, keys and real stock.','只需说卖什么、现在怎么交付。我们可以免费帮你用一款样品走一遍。请勿发送客户资料、密钥或真码。'),
    help: t('Try this with my product','用我的商品试一笔'),
    email: 'agent@stapleport.com',
    shop: t('Set up a one-product CloudShop','用 CloudShop 试开一家单品店'),
    collect: t('Test receipts with your own wallet','在 Collect 用自己的测试钱包验收款'),
    notice: t('Free test coins only. Transactions are public. The code has no value and cannot be redeemed.','仅用免费测试币，交易公开可查。示例码无价值，不能兑换。'),
    more: t('What does this test prove?','这次体验能验证什么？'),
    technical: t('Each order gets its own Collect address. The page checks the order and the exact amount on the finalized SP chain before showing a sample code. The code is generated in your browser. This demo has no store backend, real inventory or merchant payout. Keep real fulfillment on your server.','每笔订单有独立 Collect 地址。页面核对订单和 SP 测试链最终确认的实收金额，足额后在本页生成示例码。体验不连接商户后台、不占真实库存，也不验证商户净到账。真实商品应由商家服务端核验后交付。'),
    privacy: t('The testnet faucet sends 1 USDSP straight to your order. No wallet is created in your browser. This tab keeps the public order and shares a submission marker with other tabs to prevent repeat payments. Refreshing rechecks the order until it expires. Never send real funds to a demo address.','测试链水龙头直接向订单地址发送 1 USDSP，浏览器无需创建钱包。当前标签页保存公开订单，其他标签页可读取提交标记以防重复付款。过期前刷新会重查原单。请勿向演示地址转入真实资产。'),
    source: t('Read the demo source ↗','看体验页源码 ↗'),
    back: t('Try the standard checkout','体验普通收银台'),
    share: t('Copy demo link','复制体验链接')
  }
  const states = {
    ready: [t('Try one sale','先创建一笔订单'), t('Create an order for this pass. Then use the faucet to pay with free test coins.','这张通行证有独立的测试收款地址。建单后就能用水龙头领免费测试币。')],
    creating: [t('Creating your order…','正在创建订单…'), t('Collect is assigning a new test address. No payment has been sent.','Collect 正在分配本单的测试收款地址，还没有发起付款。')],
    pending: [t('Try the buyer’s checkout','现在当一次买家'), t('Tap below to send 1 free test USDSP from the faucet to this order. Keep this tab open.','点下方按钮，水龙头会直接向这笔订单支付 1 USDSP 测试币。请保持本页打开。')],
    checking: [t('Checking the order…','正在核对订单…'), t('Checking the payment address, amount and time limit.','正在核对收款地址、应付金额和有效期。')],
    funding: [t('Preparing the test payment…','正在准备试付…'), t('We’re checking the order address and amount.','正在核对订单地址与金额。')],
    sending: [t('Sending 1 USDSP…','正在试付 1 USDSP…'), t('The faucet is paying this order directly. No further action is needed.','水龙头正在直接向订单地址付款，无需再次操作。')],
    confirming: [t('Waiting for confirmation','等待链上确认'), t('We’re checking the order and the finalized on-chain receipt automatically. Please don’t pay again.','页面会自动核对订单与链上最终确认的实收金额。请勿重复付款。')],
    test_paid: [t('1 USDSP confirmed','已确认收到 1 USDSP'), t('Your demo code is on the pass. Refresh before expiry to check the same order and see the same code.','通行证上已显示示例码。过期前可刷新页面，重新验款后仍会拿到同一个码。')],
    review: [t('Amount doesn’t match','实收金额不符'), t('No code was issued. Do not send another payment for this order.','这笔订单不发码，请勿继续转账。')],
    closing: [t('Checkout is closing','订单即将过期'), t('Payment is paused for the last 15 seconds. Wait for the final check.','最后 15 秒已停止试付，请等待核对。')],
    expired: [t('This order has expired','本次体验已过期'), t('The payment window has closed. You can start a new demo order.','这笔订单已停止收款和取码。可以重新体验。')],
    unavailable: [t('Can’t verify yet','暂时无法核对'), t('We’ll check again automatically. You can also check the original order below.','页面稍后会自动重查，也可以点击下方按钮核对原单。')],
    unsupported: [t('Open in a full browser','请在系统浏览器打开'), t('Use a current browser with site storage and Web Locks enabled. Copy this link and open it in Chrome, Safari or Firefox.','需要支持网站存储和网页锁的浏览器。请复制体验链接，在新版 Chrome、Safari 或 Firefox 中打开。')]
  }
  const errors = {
    createFailed: t('No payment was sent. Check your connection or try creating an order later.','没有发起付款。请检查网络或稍后重新建单。'),
    invalid: t('This tab’s saved order is invalid. Start a fresh test order.','当前标签保存的订单无效，请新建测试订单。'),
    otherTab: t('This order is open in another tab. Finish there.','另一页正在处理相同订单，请回到那一页完成。'),
    sent: t('Payment may have been sent. Do not pay again.','付款可能已经发出，请勿再次付款。'),
    faucetFailed: t('No order payment was sent. The faucet may be busy or at its limit. Try later.','本次没有向订单付款。可能是水龙头繁忙、额度受限或网络中断，请稍后再试。')
  }
  return {t, words, states, errors}
}
