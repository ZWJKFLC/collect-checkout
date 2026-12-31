import test from 'node:test'
import assert from 'node:assert/strict'
import { AbiCoder, id, keccak256, MaxUint256, ZeroAddress, ZeroHash, toQuantity } from 'ethers'
import { createCollect, CollectError, orderPath, readSnapshot } from '@stapleport/collect'

const treasury = '0x1111111111111111111111111111111111111111'
const address = '0x2222222222222222222222222222222222222222'
const order = { channel: '0xCafe-42', amount: '0.00000000000000001' }
const coder = AbiCoder.defaultAbiCoder()
const encode = (type, value) => coder.encode([type], [value])
const api = 'https://api.stapleport.com/v1/'
const rpcUrl = 'https://rpc.example.test/private'
const serviceToken = 'test-only'
const hash = n => id(String(n))

function fixture(network, market = {}) {
  const order = { channel: '0xCafe-42', amount: market.amount ?? '0.00000000000000001' }
  const path = id(order.channel)
  const decimals = market.decimals ?? 18
  const symbol = market.asset ?? (network === 'bsc' ? 'USDT' : 'USDSP')
  const bsc = network === 'bsc'
  const chainId = market.chainId ?? (bsc ? 56 : 78756)
  const token = market.token ?? (bsc ? '0x55d398326f99059fF775485246999027B3197955' : ZeroAddress)
  const hub = market.hub ?? (bsc ? '0x16C171e909C29d86267150f004bdD26a6b0d2743' : '0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1')
  const deployment = { chain_id: chainId, status: 'active', source: 'builtin', contracts: { Imputations: hub },
    native_symbol: symbol, native_decimals: 18 }
  const now = Date.now()
  const record = {
    ...(symbol === 'EURC' ? { collection_mode: market.eurcMode ?? 'manual' } : {}),
    channel: order.channel, kind: 'order', status: 'pending', chain_id: chainId,
    treasury, id: 'test-id', path, wallet_address: address, expect_amount: '10', received_base: '2',
    token: { decimals, symbol, is_native: token === ZeroAddress, address: token },
    created_at: { ms: now - 5000 }, expires_at: { ms: now + 900000 }
  }
  const state = {
    deployment, record, block: 42, chainId, balance: 0n, swept: 2n, version: 1, decimals, code: '0x6001',
    currentTime: now, oldHash: hash(42), wallet: address, row: address, path, sends: 0, requests: 0
  }
  function rpc({ method, params }) {
    if (method === 'eth_chainId') return state.chainResult ?? toQuantity(state.chainId)
    if (method === 'eth_getBlockByNumber') {
      const n = params[0] === 'finalized' ? state.block : Number(params[0])
      assert.ok([42, state.block].includes(n))
      const blockHash = state.reorg && n === state.block && params[0] !== 'finalized' ? hash(n + 1) : n === 42 ? state.oldHash : hash(n)
      const timestamp = Math.floor(state.currentTime / 1000)
      return { number: state.decimal ? n : toQuantity(n), hash: blockHash,
        timestamp: state.decimal ? timestamp : toQuantity(timestamp), ...state.headerOverride }
    }
    assert.equal(params[1], toQuantity(state.block))
    if (method === 'eth_getCode') return state.code
    assert.equal(method, 'eth_call')
    const { to, data } = params[0]
    if (to === token && token !== ZeroAddress && data === '0x313ce567') return encode('uint8', state.decimals)
    assert.equal(to, hub)
    if (data === '0xe51a9fea') return encode('uint256', state.version)
    const { path } = state
    if (data.startsWith('0xe79bd9dd')) {
      assert.equal(data.slice(10), coder.encode(['address', 'bytes32'], [treasury, path]).slice(2))
      return encode('address', state.wallet)
    }
    assert.equal(data, '0x25b9516b' + coder.encode(['address', '(address,bytes32[])[]'], [treasury, [[token, [path]]]]).slice(2))
    const total = state.balance + state.swept
    const row = [state.rowPath ?? path, state.rowToken ?? token, state.row, state.balance, state.swept, state.rowReceived ?? total]
    return encode('((bytes32,address,address,uint256,uint256,uint256)[],uint256)[]',
      [[[row], state.total ?? total]]) + (state.trailing ?? '')
  }
  const fetch = async (url, init) => {
    state.requests++
    if (state.apiDown && url.startsWith(api)) return Response.json({}, { status: 503 })
    if (state.orderDown && url.endsWith('/test-id')) return Response.json({}, { status: 429, headers: { 'Retry-After': '77' } })
    if (state.rpcDown && url === rpcUrl) throw new Error('offline')
    assert.equal(init.redirect, 'error')
    const body = init.body && JSON.parse(init.body)
    if (url === api + 'orders' || url === api + 'orders/test-id') {
      assert.equal(init.headers.Authorization, 'Bearer ' + serviceToken)
      if (init.method === 'POST') {
        assert.equal(url, api + 'orders')
        state.sends++
        assert.deepEqual(body, { ...(symbol === 'EURC' ? { collection_mode: market.eurcMode ?? 'manual' } : {}), channel: order.channel, kind: 'order', treasury, chain_id: chainId, token, expect_amount: order.amount })
        return Response.json({ success: true, order: record }, { status: 201 })
      }
      assert.equal(url, api + 'orders/test-id')
      return Response.json({ success: true, order: record })
    }
    assert.equal(init.headers.Authorization, undefined)
    if (url === api + 'chains?project=imputations') return Response.json({ success: true, chains: [deployment] })
    if (market.mode === 'gateway') {
      assert.equal(url, rpcUrl + '/api/rpc')
      assert.equal(body.chainId, chainId)
      return Response.json({ success: true, result: rpc(body.request) })
    }
    assert.equal(url, rpcUrl)
    const results = body.map(call => ({ id: call.id, jsonrpc: '2.0', result: rpc(call) }))
    if (state.duplicate && results.length > 1) results[0] = results[1]
    return Response.json(results.reverse())
  }
  const options = { network, asset: market.asset, eurcMode: market.eurcMode, hub: market.hub, fetch, treasury, serviceToken,
    ...(market.mode === 'gateway' ? { gatewayUrl: rpcUrl } : { rpcUrl }),
    ...(market.mode ? { mode: market.mode } : {}),
    ...(market.collection === undefined ? {} : { collection: market.collection }) }
  const client = createCollect(options)
  state.create = () => client.createOrder(order)
  state.check = client.checkOrder
  state.read = (channel, saved) => readSnapshot({ ...options, channel, saved })
  return state
}

test('gateway accepts ethers decimal quantities while preserving canonical block tags and hash checks', async () => {
  const f = fixture('bsc', { mode: 'gateway' })
  f.chainResult = '56'
  f.decimal = true
  const invoice = await f.create()
  assert.equal(invoice.block, '0x2a')
  f.block++
  f.balance = 10n
  f.currentTime = Date.now()
  assert.equal((await f.check(invoice)).paid, true)
  assert.equal((await f.read(order.channel, invoice)).block, '0x2b')
  f.oldHash = hash(8)
  await assert.rejects(f.check(invoice), /Baseline block changed/)
})

test('gateway rejects wrong chains and invalid decimal quantities and direct RPC still requires hex', async () => {
  const f = fixture('bsc', { mode: 'gateway' })
  for (const value of ['57', '056', '56.0', '56e0', ' 56', 56.5, [56], true, Number.MAX_SAFE_INTEGER + 1]) {
    f.chainResult = value
    await assert.rejects(f.create(), /Wrong RPC chain or block/)
  }
  f.chainResult = '56'
  for (const value of [{ number: 1.5 }, { number: '0042' }, { timestamp: -1 }, { timestamp: '1e9' }]) {
    f.headerOverride = value
    await assert.rejects(f.create(), /Wrong RPC chain or block/)
  }
  const direct = fixture('bsc', { mode: 'direct' })
  direct.decimal = true
  await assert.rejects(direct.create(), /Wrong RPC chain or block/)
})

for (const mode of ['managed', 'direct', 'gateway']) {
  test(mode + ' verifies the exact increase after a sweep and keeps a short payment pending', async () => {
    const f = fixture('bsc', { mode })
    const invoice = await f.create()
    f.block++
    f.currentTime = Date.now()
    f.balance = 1n
    Object.assign(f.record, { status: 'funded', live_received: '3' })
    const short = await f.check(invoice)
    assert.equal(short.paid, false)
    assert.equal(short.status, 'pending')
    assert.equal(short.paymentObserved, true)
    f.balance = 0n
    f.swept = 12n
    if (mode === 'managed') assert.equal((await f.check(invoice)).paid, false)
    f.record.live_received = '12'
    assert.equal((await f.check(invoice)).paid, true)
    f.swept = 1n
    assert.equal((await f.check(invoice)).status, 'review')
    f.swept = 13n
    assert.equal((await f.check(invoice)).status, 'review')
  })

  test(mode + ' keeps the saved path of a legacy hex channel and the SDK text fallback', async () => {
    const f = fixture('bsc', { mode })
    const invoice = await f.create()
    const channel = '0x1234'
    const textPath = orderPath(channel)
    assert.equal(textPath, id(channel))
    const path = keccak256(channel)
    assert.notEqual(path, textPath)
    f.block++
    f.currentTime = Date.now()
    f.swept = 12n
    f.path = path
    Object.assign(f.record, { channel, path, status: 'funded', live_received: '12' })
    const legacy = { ...invoice, channel, path }
    assert.equal((await f.check(legacy)).paid, true)
    await assert.rejects(f.check({ ...legacy, path: ZeroHash }), CollectError)
    await assert.rejects(f.check({ ...legacy, address: treasury }), CollectError)
    if (mode !== 'managed') assert.equal((await f.read(channel, legacy)).path, path)
    f.path = f.record.path = textPath
    const { path: original, ...withoutPath } = legacy
    assert.equal((await f.check(withoutPath)).paid, true)
    assert.equal(legacy.path, original)
    assert.equal(Object.hasOwn(withoutPath, 'path'), false)
    if (mode !== 'managed') assert.equal((await f.read(channel)).path, textPath)
    await assert.rejects(f.check({ ...invoice, path: textPath }), CollectError)
  })
}

for (const network of ['bsc', 'sp-testnet']) {
  test(network + ' validates serialized invoices, partial payments and sweeps', async () => {
    const f = fixture(network)
    if (network === 'sp-testnet') f.currentTime -= 86400000
    const invoice = JSON.parse(JSON.stringify(await f.create()))
    assert.equal(invoice.address, address)
    assert.equal(invoice.due, '10')
    assert.equal(invoice.baseline, '2')
    assert.equal(invoice.network, network)
    assert.ok(!JSON.stringify(invoice).includes(serviceToken) && !JSON.stringify(invoice).includes(rpcUrl))
    const check = async (live, status) => {
      Object.assign(f.record, { live_received: String(live), status: 'executed' })
      const result = await f.check(invoice)
      assert.equal(result.paid, status === 'paid')
      assert.equal(result.status, status)
    }
    await check(2, 'pending')
    f.block++
    f.currentTime = Date.now()
    f.balance = 6n
    await check(8, 'pending')
    f.balance = 0n
    f.swept = 8n
    await check(8, 'pending')
    f.balance = 4n
    await check(8, 'pending')
    await check(12, 'paid')
    f.swept = 12n
    f.balance = 0n
    await check(12, 'paid')
    await check(13, 'review')
    f.swept = 13n
    await check(12, 'review')
    f.swept = 0n
    await check(0, 'review')
    assert.equal(f.sends, 1)
  })
}

test('managed verification rejects regressed amounts and inconsistent live summaries on any baseline', async () => {
  for (const base of [0n, 100n]) {
    const f = fixture('bsc')
    f.swept = base
    f.record.received_base = String(base)
    const invoice = await f.create()
    f.block++
    f.swept += 10n
    Object.assign(f.record, { status: 'funded', live_received: String(f.swept) })
    assert.equal((await f.check(invoice)).paid, true)
    f.record.actual_amount = '13'
    assert.equal((await f.check(invoice)).status, 'review')
    const live = { actual_amount: '10', amount_delta: '10', amount_relation: 'exact', amount_source: 'live',
      arrived: true, live_balance: '0' }
    for (const actual_amount of [null, '4', '10']) {
      Object.assign(f.record, live, { actual_amount })
      assert.equal((await f.check(invoice)).paid, true)
    }
    for (const patch of [{ actual_amount: '13' }, { actual_amount: '-1' }, { actual_amount: 10 },
      { amount_delta: '11' }, { amount_delta: undefined }, { amount_relation: 'short' }, { amount_source: 'recorded' },
      { amount_source: undefined }, { arrived: false }, { live_balance: String(f.swept + 1n) }]) {
      Object.assign(f.record, live, patch)
      const result = await f.check(invoice)
      assert.deepEqual([result.status, result.paid, result.paymentObserved], ['review', false, true])
    }
  }
})

test('managed verification preserves a recorded increase through RPC failure and expiry', async t => {
  let now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const f = fixture('sp-testnet')
  const invoice = await f.create()
  f.record.actual_amount = '1'
  f.rpcDown = true
  await assert.rejects(f.check(invoice), { paymentObserved: true })
  f.rpcDown = false
  now += 900000
  f.currentTime = now
  f.block++
  Object.assign(f.record, { status: 'expired', amount_source: 'recorded', amount_relation: 'short', amount_delta: '1' })
  for (const live_received of [undefined, invoice.baseline]) {
    f.record.live_received = live_received
    const result = await f.check(invoice)
    assert.deepEqual([result.status, result.paymentObserved, result.emptyAfterExpiry], ['review', true, undefined])
  }
  Object.assign(f.record, { live_received: undefined, actual_amount: '0', amount_delta: '0', amount_relation: 'none' })
  assert.equal((await f.check(invoice)).status, 'expired')
})

test('either source can pause checkout during disagreement or an outage', async () => {
  const f = fixture('bsc')
  const invoice = await f.create()
  f.block++
  f.record.live_received = '2'
  assert.equal((await f.check(invoice)).paymentObserved, false)
  f.record.live_received = '3'
  const apiOnly = await f.check(invoice)
  assert.equal(apiOnly.paymentObserved, true)
  assert.equal(apiOnly.paid, false)
  assert.equal(apiOnly.status, 'pending')
  assert.equal(apiOnly.received, '2')
  f.rpcDown = true
  await assert.rejects(f.check(invoice), { paymentObserved: true, message: 'RPC request failed' })
  f.record.live_received = '2'
  await assert.rejects(f.check(invoice), error => !error.paymentObserved && error instanceof CollectError)
  f.rpcDown = false
  f.balance = 2n
  const chainOnly = await f.check(invoice)
  assert.equal(chainOnly.paymentObserved, true)
  assert.equal(chainOnly.paid, false)
  f.orderDown = true
  await assert.rejects(f.check(invoice), { paymentObserved: true, status: 429, retryAfter: 77 })
  f.apiDown = true
  await assert.rejects(f.check(invoice), { paymentObserved: true, status: 503 })
  f.apiDown = f.orderDown = false
  f.reorg = true
  await assert.rejects(f.check(invoice), { paymentObserved: true, message: 'Block changed during verification' })
  f.reorg = false
  f.balance = 0n
  f.record.status = 'funded'
  assert.equal((await f.check(invoice)).paymentObserved, true)
})

test('default testnet requires a later finalized block within the invoice window', async () => {
  const f = fixture()
  const invoice = await f.create()
  assert.equal(invoice.network, 'sp-testnet')
  f.record.live_received = '12'
  f.balance = 10n
  assert.equal((await f.check(invoice)).status, 'review')
  f.block++
  f.currentTime -= 100000
  assert.equal((await f.check(invoice)).status, 'review')
})

test('invalid input never sends a request', async () => {
  const fetch = assert.fail
  for (const options of [{ network: 'eth' }, { treasury: ZeroAddress }, { treasury: 'foo' }, { rpcUrl: 'http://rpc.test' },
    { rpcUrl: api }, { serviceToken: 'bad\nheader' }]) {
    assert.throws(() => createCollect({ fetch, treasury, ...options }), CollectError)
  }
  const client = createCollect({ treasury, fetch })
  for (const amount of [1, '', '.2', '0', '-2', '01', '1e-2', '0.0000000000000000001', String(MaxUint256)]) {
    await assert.rejects(client.createOrder({ ...order, amount }), /amount/i)
  }
  for (const channel of ['abc', 'bad space', '/', 'x'.repeat(41)]) {
    await assert.rejects(client.createOrder({ ...order, channel }), /channel/)
  }
})

test('failed chain or receipt verification prevents order creation', async () => {
  for (const patch of [{ chainId: 1 }, { duplicate: true }, { version: 2 }, { code: '0x' }, { decimals: 6 },
    { row: treasury }, { wallet: ZeroAddress }, { wallet: treasury, row: treasury }, { rowPath: ZeroHash },
    { rowToken: ZeroAddress }, { rowReceived: 3n, total: 3n }, { trailing: '00'.repeat(32) },
    { total: 3n }, { currentTime: Date.now() - 100000 },
    { currentTime: Date.now() + 100000 }, { oldHash: ZeroHash }, { swept: MaxUint256 }, { reorg: true }]) {
    const f = Object.assign(fixture('bsc'), patch)
    await assert.rejects(f.create(), CollectError)
    assert.equal(f.sends, 0)
  }
  const f = fixture('bsc')
  f.deployment.contracts.Imputations = treasury
  await assert.rejects(f.create(), /deployment/)
  assert.equal(f.sends, 0)
})

test('refuses changed orders, stale blocks and missing live receipts', async () => {
  for (const patch of [{ status: 'executed' }, { received_base: '1' }, { expect_amount: '11' },
    { token: {} }, { chain_id: 1 }, { channel: 'xxxx' }, { path: ZeroHash }, { wallet_address: treasury },
    { expires_at: { ms: Date.now() + 7200000 } }]) {
    const f = fixture('bsc')
    Object.assign(f.record, patch)
    await assert.rejects(f.create(), CollectError)
  }
  const f = fixture('bsc')
  const invoice = await f.create()
  await assert.rejects(f.check(invoice), /cumulative/)
  f.record.live_received = '12'
  f.block++
  f.balance = 10n
  for (const patch of [{ baseline: '0' }, { expiresAt: 0 }, { hash: hash(1) }, { amount: '1' }, { id: '../wrong' }]) {
    await assert.rejects(f.check({ ...invoice, ...patch }), CollectError)
  }
  f.oldHash = hash(1)
  await assert.rejects(f.check(invoice), /Baseline/)
})

test('expired status and late payments require conservative handling', async t => {
  let now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const f = fixture('sp-testnet')
  const invoice = await f.create()
  now += 900000
  f.record.status = 'expired'
  assert.equal((await f.check(invoice)).status, 'expired')
  assert.equal((await f.check(invoice)).emptyAfterExpiry, undefined)
  f.currentTime = now
  f.block++
  assert.equal((await f.check(invoice)).emptyAfterExpiry, undefined)
  f.record.live_received = invoice.baseline
  assert.equal((await f.check(invoice)).emptyAfterExpiry, true)
  f.record.live_received = '3'
  assert.equal((await f.check(invoice)).emptyAfterExpiry, undefined)
  delete f.record.live_received
  f.balance = 10n
  assert.equal((await f.check(invoice)).status, 'review')
  Object.assign(f.record, { status: 'executed', live_received: '12' })
  assert.equal((await f.check(invoice)).status, 'review')
})

test('reports retry delays and redacts network errors', async () => {
  const fetch = async () => Response.json({ detail: { retry_after_sec: 32 } }, { status: 429, headers: { 'Retry-After': '60' } })
  await assert.rejects(createCollect({ treasury, fetch }).createOrder(order), { status: 429, retryAfter: 60 })
  const quota = async () => Response.json({ detail: { retry_after_sec: 32 } }, { status: 429 })
  await assert.rejects(createCollect({ treasury, fetch: quota }).createOrder(order), { status: 429, retryAfter: 32 })
  const failed = async () => { throw new Error(serviceToken) }
  await assert.rejects(createCollect({ treasury, serviceToken, fetch: failed }).createOrder(order), { message: 'Collect request failed' })
})

for (const [network, chainId, asset, token, decimals] of [
  ['base', 8453, 'EURC', '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', 6],
  ['ethereum', 1, 'EURC', '0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c', 6],
  ['bsc', 56, 'USDC', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 18],
  ['base', 8453, 'USDC', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6],
  ['arbitrum', 42161, 'USDT', '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 6],
  ['ethereum', 1, 'USDT', '0xdAC17F958D2ee523a2206206994597C13D831ec7', 6],
  ['ethereum', 1, 'ETH', ZeroAddress, 18],
  ['bsc', 56, 'BNB', ZeroAddress, 18]
]) {
  test(network + ' ' + asset + ' binds chain, token and decimals and accepts only finalized payments', async () => {
    const hub = chainId === 56 ? undefined : '0x' + '4'.repeat(40)
    const f = fixture(network, { chainId, asset, token, decimals, hub, amount: '0.' + '0'.repeat(decimals - 2) + '10' })
    if (chainId !== 56) f.currentTime -= 720000
    const invoice = await f.create()
    assert.equal(invoice.due, '10')
    assert.equal(invoice.token, token)
    assert.equal(invoice.chainId, chainId)
    f.record.live_received = '12'
    assert.equal((await f.check(invoice)).status, 'pending')
    f.block++
    f.balance = 10n
    f.currentTime = Date.now()
    assert.equal((await f.check(invoice)).status, 'paid')
    await assert.rejects(f.check({ ...invoice, decimals: 7 }), /configuration/)
    await assert.rejects(f.check({ ...invoice, token: treasury }), /configuration/)
  })
}

test('reject absent deployment, unknown asset and excess decimals before creating an order', async () => {
  const input = { network: 'base', treasury, asset: 'USDC', hub: '0x' + '4'.repeat(40), fetch: assert.fail }
  for (const patch of [{ hub: undefined }, { asset: undefined }, { asset: 'USDT' }, { network: 'bsc' }]) {
    assert.throws(() => createCollect({ ...input, ...patch }), CollectError)
  }
  await assert.rejects(createCollect(input).createOrder({ ...order, amount: '0.0000001' }), /precision/)
})

test('EURC auto is opt-in and bound to the original invoice', async () => {
  const f = fixture('base', {
    chainId: 8453, asset: 'EURC', eurcMode: 'auto', decimals: 6, amount: '100',
    token: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', hub: '0x' + '4'.repeat(40)
  })
  f.currentTime -= 720000
  f.record.expect_amount = "100000000"
  const invoice = await f.create()
  assert.equal(invoice.eurcMode, 'auto')
  f.record.collection_mode = 'manual'
  await assert.rejects(f.check(invoice), /terms mismatch/)
})

for (const network of ['bsc', 'sp-testnet']) {
  test(network + ' merchant fulfillment replay after a lost acknowledgement', async () => {
    const f = fixture(network, { amount: '10' })
    const unit = 10n ** 18n
    f.record.expect_amount = String(10n * unit)
    const invoice = await f.create()
    f.block++
    f.currentTime = Date.now()
    const jobs = new Map()
    const ledger = new Map()
    let balance = 0
    const observe = async amount => {
      f.balance = BigInt(amount) * unit
      f.record.live_received = String(f.swept + f.balance)
      const result = await f.check(invoice)
      if (invoice.network === 'bsc' && result.paid && !jobs.has(invoice.id)) {
        jobs.set(invoice.id, { credits: 100, done: false })
      }
      return result.status
    }
    const deliver = (key, loseAck) => {
      const job = jobs.get(key)
      if (job.done) return
      if (!ledger.has(key)) {
        ledger.set(key, job.credits)
        balance += job.credits
      }
      if (loseAck) throw new Error('acknowledgement lost')
      job.done = true
    }
    assert.equal(await observe(6), 'pending')
    assert.equal(jobs.size, 0)
    assert.equal(await observe(10), 'paid')
    assert.equal(await observe(10), 'paid')
    if (network === 'sp-testnet') {
      assert.equal(jobs.size, 0)
      return
    }
    assert.equal(jobs.size, 1)
    assert.throws(() => deliver(invoice.id, true), /acknowledgement lost/)
    assert.equal(jobs.get(invoice.id).done, false)
    assert.equal(await observe(10), 'paid')
    deliver(invoice.id, false)
    assert.equal(jobs.get(invoice.id).done, true)
    assert.equal(balance, 100)
    assert.deepEqual([...ledger.entries()], [[invoice.id, 100]])
  })
}

test('merchant fulfillment rejects mismatched and excess BSC payments', async () => {
  const f = fixture('bsc')
  const invoice = await f.create()
  f.block++
  f.balance = 11n
  f.record.live_received = '13'
  const result = await f.check(invoice)
  assert.equal(result.status, 'review')
  assert.equal(result.paid, false)
  f.record.channel = 'other-order'
  await assert.rejects(f.check(invoice), /Order terms mismatch/)
})

test('orders carry the mode-derived collection through create and check', async () => {
  const managed = fixture('bsc')
  const invoice = await managed.create()
  assert.equal(invoice.collection, 'delegated')
  managed.record.live_received = '2'
  assert.equal((await managed.check(invoice)).collection, 'delegated')
  const direct = fixture('bsc', { mode: 'direct' })
  const local = await direct.create()
  assert.equal(local.mode, 'direct')
  assert.equal(local.collection, 'manual')
  assert.equal((await direct.check(local)).collection, 'manual')
})
