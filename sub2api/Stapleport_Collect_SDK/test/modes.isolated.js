import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { AbiCoder, id, toQuantity, ZeroAddress } from 'ethers'
import { createCollect, CollectError, readSnapshot } from '@stapleport/collect'

const treasury = '0x1111111111111111111111111111111111111111'
const address = '0x2222222222222222222222222222222222222222'
const hub = '0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1'
const token = ZeroAddress
const channel = '0xCafe-42'
const amount = '0.00000000000000001'
const path = id(channel)
const coder = AbiCoder.defaultAbiCoder()
const encode = (type, value) => coder.encode([type], [value])
const hash = n => id(String(n))
const load = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'))

function rpcHandler(state, call) {
  const { method, params } = call
  if (method === 'eth_chainId') return toQuantity(state.chainId)
  if (method === 'eth_getBlockByNumber') {
    const tag = params[0]
    const n = tag === 'finalized' ? state.block : Number(tag)
    if (!Number.isSafeInteger(n)) throw new Error('unexpected block tag ' + tag)
    const blockHash = state.reorg && n === state.block && tag !== 'finalized'
      ? hash(n + 1)
      : n === state.baselineBlock ? state.oldHash : hash(n)
    return { number: toQuantity(n), hash: blockHash, timestamp: toQuantity(Math.floor(state.currentTime / 1000)) }
  }
  if (params[1] !== toQuantity(state.block)) throw new Error('unexpected block tag ' + params[1])
  if (method === 'eth_getCode') return state.code
  if (method !== 'eth_call') throw new Error('unexpected method ' + method)
  const { to, data } = params[0]
  if (to === token && token !== ZeroAddress && data === '0x313ce567') return encode('uint8', state.decimals)
  if (to !== hub) throw new Error('unexpected target ' + to)
  if (data === '0xe51a9fea') return encode('uint256', state.version)
  if (data.startsWith('0xe79bd9dd')) return encode('address', state.wallet)
  const total = state.balance + state.swept
  return encode('((bytes32,address,address,uint256,uint256,uint256)[],uint256)[]',
    [[[[state.path, token, state.row, state.balance, state.swept, total]], total]])
}

async function start(t) {
  const state = {
    chainId: 78756, block: 42, baselineBlock: 42, oldHash: hash(42), currentTime: Date.now(),
    balance: 0n, swept: 0n, version: 1n, decimals: 18, code: '0x6001',
    wallet: address, row: address, path, reorg: false, forceGateway400: false, requests: []
  }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : undefined
    state.requests.push({ url: req.url, body })
    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    try {
      if (req.method !== 'POST') return send(405, { success: false, error: 'Method not allowed' })
      if (req.url === '/rpc') {
        if (Array.isArray(body)) return send(200, body.map(call => ({ jsonrpc: '2.0', id: call.id, result: rpcHandler(state, call) })))
        return send(200, { jsonrpc: '2.0', id: body.id, result: rpcHandler(state, body) })
      }
      if (req.url === '/api/rpc') {
        if (Array.isArray(body)) return send(400, { success: false, error: 'Batch JSON-RPC requests are not supported: send one method per request' })
        if (state.forceGateway400) return send(400, { success: false, error: 'Batch JSON-RPC requests are not supported: send one method per request' })
        if (!body || !body.request || !body.chainId) return send(400, { success: false, error: 'Missing required parameters' })
        if (body.chainId !== state.chainId) return send(400, { success: false, error: 'Wrong chain' })
        return send(200, { success: true, result: rpcHandler(state, body.request) })
      }
      return send(404, { success: false, error: 'Not found' })
    } catch (error) {
      return send(500, { success: false, error: error.message })
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { port } = server.address()
  return { state, server, port, base: `http://127.0.0.1:${port}` }
}

function instrument() {
  const calls = { total: 0, api: 0, urls: [] }
  const fetch = async (url, init) => {
    calls.total++
    calls.urls.push(url)
    const host = new URL(url).hostname.toLowerCase()
    if (host === 'api.stapleport.com' || host.endsWith('.api.stapleport.com')) {
      calls.api++
      throw new Error('SP order API blocked: ' + url)
    }
    return globalThis.fetch(url, init)
  }
  return { fetch, calls }
}

function makeClient(env, mode, fetch, extra = {}) {
  const options = { mode, network: 'sp-testnet', treasury, fetch, ...extra }
  if (mode === 'direct') options.rpcUrl = env.base + '/rpc'
  else options.gatewayUrl = env.base
  return createCollect(options)
}

for (const mode of ['direct', 'gateway']) {
  test(mode + ' mode creates and verifies orders without calling the order API', async t => {
    const env = await start(t)
    const { fetch, calls } = instrument()
    const client = makeClient(env, mode, fetch)

    async function freshInvoice() {
      env.state.balance = 0n
      env.state.swept = 0n
      env.state.block += 1
      env.state.currentTime = Date.now()
      return client.createOrder({ channel, amount })
    }

    const invoice = await freshInvoice()
    assert.equal(invoice.mode, mode)
    assert.equal(invoice.verification, mode === 'direct' ? 'direct-rpc' : 'gateway-rpc')
    for (const key of ['mode', 'verification', 'network', 'chainId', 'hub', 'token', 'symbol', 'decimals', 'treasury',
      'channel', 'path', 'address', 'baseline', 'amount', 'due', 'createdAt', 'expiresAt', 'block', 'hash', 'id']) {
      assert.ok(invoice[key] !== undefined, 'missing ' + key)
    }
    assert.equal(invoice.baseline, '0')
    assert.ok(!JSON.stringify(invoice).includes(env.base))
    assert.ok(!JSON.stringify(invoice).includes('rpcUrl'))
    assert.ok(!JSON.stringify(invoice).includes('gatewayUrl'))
    assert.ok(!JSON.stringify(invoice).includes('serviceToken'))

    env.state.block += 1
    env.state.currentTime = Date.now()
    env.state.balance = 10n
    const paid = await client.checkOrder(invoice)
    assert.equal(paid.status, 'paid')
    assert.equal(paid.paid, true)
    assert.equal(paid.paymentObserved, true)
    assert.equal(paid.received, '10')
    assert.equal(paid.block, toQuantity(env.state.block))
    assert.equal(paid.hash, hash(env.state.block))
    assert.equal(paid.mode, mode)
    assert.equal(paid.consistent, true)
    assert.equal(paid.address, address)

    const partialInvoice = await freshInvoice()
    env.state.block += 1
    env.state.currentTime = Date.now()
    env.state.balance = 5n
    const partial = await client.checkOrder(partialInvoice)
    assert.equal(partial.status, 'pending')
    assert.equal(partial.paid, false)
    assert.equal(partial.paymentObserved, true)
    assert.equal(partial.received, '5')

    const overInvoice = await freshInvoice()
    env.state.block += 1
    env.state.currentTime = Date.now()
    env.state.balance = 11n
    const over = await client.checkOrder(overInvoice)
    assert.equal(over.status, 'review')
    assert.equal(over.paid, false)
    assert.equal(over.paymentObserved, true)
    assert.equal(over.received, '11')

    const reorgInvoice = await freshInvoice()
    env.state.block += 1
    env.state.currentTime = Date.now()
    env.state.balance = 5n
    env.state.reorg = true
    await assert.rejects(client.checkOrder(reorgInvoice), error => {
      assert.ok(error instanceof CollectError)
      assert.equal(error.mode, mode)
      assert.ok(error.endpoint.startsWith(env.base))
      assert.match(error.message, /Block changed during verification/)
      assert.ok(error.message.includes(mode))
      assert.ok(error.message.includes(error.endpoint))
      assert.equal(error.paymentObserved, true)
      return true
    })
    env.state.reorg = false

    assert.equal(calls.api, 0)
    assert.ok(calls.total > 0)
    for (const url of calls.urls) assert.ok(url.startsWith(env.base), url)
    assert.ok(!calls.urls.some(url => url.includes('/orders') || url.includes('chains?project')))
    for (const request of env.state.requests) {
      if (mode === 'direct') {
        assert.equal(request.url, '/rpc')
        assert.ok(Array.isArray(request.body))
      } else {
        assert.equal(request.url, '/api/rpc')
        assert.ok(!Array.isArray(request.body))
        assert.equal(request.body.chainId, 78756)
        assert.equal(typeof request.body.request.method, 'string')
      }
    }
  })

  test(mode + ' mode reports expiry with an unchanged baseline', async t => {
    const env = await start(t)
    const { fetch, calls } = instrument()
    let now = 1800000000000
    t.mock.method(Date, 'now', () => now)
    env.state.currentTime = now
    const client = makeClient(env, mode, fetch, { expiresInSeconds: 60 })
    const invoice = await client.createOrder({ channel, amount })
    now += 61000
    env.state.block += 1
    const stale = await client.checkOrder(invoice)
    assert.equal(stale.status, 'expired')
    assert.equal(stale.emptyAfterExpiry, undefined)
    env.state.block += 1
    env.state.currentTime = now
    const result = await client.checkOrder(invoice)
    assert.equal(result.status, 'expired')
    assert.equal(result.paid, false)
    assert.equal(result.paymentObserved, false)
    assert.equal(result.emptyAfterExpiry, true)
    assert.equal(result.received, invoice.baseline)
    assert.equal(calls.api, 0)
  })
}

test('gateway 400 batch rejection is not retried or converted into a batch', async t => {
  const env = await start(t)
  const { fetch, calls } = instrument()
  env.state.forceGateway400 = true
  const client = createCollect({ mode: 'gateway', network: 'sp-testnet', treasury, gatewayUrl: env.base, fetch })
  const before = env.state.requests.length
  await assert.rejects(client.createOrder({ channel, amount }), error => {
    assert.ok(error instanceof CollectError)
    assert.equal(error.status, 400)
    assert.equal(error.mode, 'gateway')
    assert.match(error.endpoint, /\/api\/rpc$/)
    assert.match(error.message, /gateway mode/)
    assert.ok(error.message.includes(error.endpoint))
    return true
  })
  assert.equal(env.state.requests.length, before + 1)
  assert.equal(calls.total, 1)
  assert.equal(calls.api, 0)
  const request = env.state.requests.at(-1)
  assert.equal(request.url, '/api/rpc')
  assert.ok(!Array.isArray(request.body))
  assert.equal(request.body.chainId, 78756)
  assert.equal(request.body.request.method, 'eth_chainId')
})

test('readSnapshot returns evidence and fails on stale blocks or block changes', async t => {
  const env = await start(t)
  const { fetch, calls } = instrument()
  const options = { mode: 'direct', network: 'sp-testnet', treasury, rpcUrl: env.base + '/rpc', fetch, channel }
  const evidence = await readSnapshot(options)
  assert.equal(evidence.address, address)
  assert.equal(evidence.block, '0x2a')
  assert.equal(evidence.hash, hash(42))
  assert.equal(evidence.time, Math.floor(env.state.currentTime / 1000) * 1000)
  assert.equal(evidence.timestamp, Math.floor(env.state.currentTime / 1000))
  assert.equal(evidence.received, '0')
  assert.equal(evidence.baseline, '0')
  assert.equal(evidence.consistent, true)
  assert.equal(evidence.path, path)

  env.state.block = 43
  env.state.balance = 10n
  env.state.currentTime = Date.now()
  const next = await readSnapshot({ ...options, saved: { block: evidence.block, hash: evidence.hash, baseline: '0' } })
  assert.equal(next.block, '0x2b')
  assert.equal(next.received, '10')
  assert.equal(next.baseline, '0')
  assert.equal(next.consistent, true)

  env.state.block = 44
  env.state.reorg = true
  await assert.rejects(readSnapshot(options), error => {
    assert.ok(error instanceof CollectError)
    assert.equal(error.mode, 'direct')
    assert.ok(error.endpoint.startsWith(env.base))
    assert.match(error.message, /Block changed during verification/)
    assert.ok(error.message.includes('direct mode'))
    return true
  })
  env.state.reorg = false

  env.state.currentTime = Date.now() + 60000
  await assert.rejects(readSnapshot(options), error => {
    assert.ok(error instanceof CollectError)
    assert.match(error.message, /Stale or future block/)
    assert.ok(error.message.includes('direct mode'))
    return true
  })
  assert.equal(calls.api, 0)
})

for (const item of load('create.json').cases) {
  test('shared create fixture ' + item.name, async t => {
    const env = await start(t)
    const { fetch, calls } = instrument()
    const { input, expected } = item
    const now = input.now
    t.mock.method(Date, 'now', () => now)
    env.state.block = Number(input.snapshot.block)
    env.state.baselineBlock = env.state.block
    env.state.oldHash = input.snapshot.hash
    env.state.currentTime = input.snapshot.time
    env.state.balance = BigInt(input.snapshot.received)
    env.state.swept = 0n
    env.state.wallet = input.snapshot.address
    env.state.row = input.snapshot.address
    env.state.path = id(input.channel)
    const options = {
      mode: input.mode, network: input.network, asset: input.asset, treasury: input.treasury,
      fetch, expiresInSeconds: input.expiresInSeconds
    }
    if (input.mode === 'direct') options.rpcUrl = env.base + '/rpc'
    else options.gatewayUrl = env.base
    const client = createCollect(options)
    const invoice = await client.createOrder({ channel: input.channel, amount: input.amount })
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(invoice[key], value, item.name + ' ' + key)
    assert.match(invoice.id, /^[0-9a-f]{32}$/)
    assert.equal(calls.api, 0)
    assert.ok(!JSON.stringify(invoice).includes(env.base))
  })
}
