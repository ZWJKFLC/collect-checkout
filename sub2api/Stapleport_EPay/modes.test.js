import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Interface, AbiCoder, id, toQuantity, parseUnits, ZeroAddress } from '../Stapleport_Collect_SDK/node_modules/ethers/lib.esm/index.js'
import { createCollect } from '../Stapleport_Collect_SDK/index.js'
import { gateway } from './gateway.js'
import { configuration, sign } from './protocol.js'

const treasury = '0x' + '2'.repeat(40)
const coder = AbiCoder.defaultAbiCoder()
const encode = (type, value) => coder.encode([type], [value])
const blockHash = n => id('block-' + n)
const walletFor = path => '0x' + id('wallet:' + path).slice(2, 42)
const hubAbi = new Interface([
  'function Stapleport_version() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function getwalletadd(address,bytes32) view returns (address)',
  'function gettokensreceiveds(address,(address,bytes32[])[]) view returns (((bytes32 path,address token,address account,uint256 balance,uint256 paid_total,uint256 received)[] accountinfos,uint256 total_received)[])'
])

function rpcResult(state, call) {
  const { method, params } = call
  if (method === 'eth_chainId') return toQuantity(state.chainId)
  if (method === 'eth_getBlockByNumber') {
    const tag = params[0]
    const n = ['finalized', 'latest', 'safe'].includes(tag) ? state.block : Number(tag)
    let hash = blockHash(n)
    if (state.override.has(n)) hash = state.override.get(n)
    else if (state.reorg && tag !== 'finalized' && n === state.block) hash = blockHash(n + 1)
    return { number: toQuantity(n), hash, timestamp: toQuantity(Math.floor(state.currentTime / 1000)) }
  }
  if (method === 'eth_getCode') return state.code
  if (method === 'eth_call') {
    const { to, data } = params[0]
    if (state.token !== ZeroAddress && to.toLowerCase() === state.token.toLowerCase()) {
      if (data === hubAbi.getFunction('decimals').selector) return encode('uint8', state.decimals)
    }
    if (to.toLowerCase() !== state.hub.toLowerCase()) throw new Error('Unexpected call target')
    const parsed = hubAbi.parseTransaction({ data })
    if (parsed.name === 'Stapleport_version') return encode('uint256', state.version)
    if (parsed.name === 'getwalletadd') return encode('address', walletFor(parsed.args[1].toLowerCase()))
    if (parsed.name === 'gettokensreceiveds') {
      const path = parsed.args[1][0][1][0].toLowerCase()
      const total = state.received.get(path) ?? 0n
      return encode('((bytes32,address,address,uint256,uint256,uint256)[],uint256)[]',
        [[[[path, state.token, walletFor(path), total, 0n, total]], total]])
    }
  }
  throw new Error('Unexpected RPC method ' + method)
}

async function startFake(t, { chainId, token, decimals, hub }) {
  const state = {
    chainId, token, decimals, hub, block: 40, currentTime: Date.now(),
    received: new Map(), override: new Map(), reorg: false,
    version: 1n, code: '0x6001', requests: []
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
        if (Array.isArray(body)) {
          return send(200, body.map(call => ({ jsonrpc: '2.0', id: call.id, result: rpcResult(state, call) })))
        }
        return send(200, { jsonrpc: '2.0', id: body.id, result: rpcResult(state, body) })
      }
      if (req.url === '/api/rpc') {
        if (Array.isArray(body)) return send(400, { success: false, error: 'Batch not supported' })
        if (!body || body.chainId !== state.chainId) return send(400, { success: false, error: 'Wrong chain' })
        return send(200, { success: true, result: rpcResult(state, body.request) })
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
  return { state, server, base: `http://127.0.0.1:${server.address().port}` }
}

function readRow(cfg, tradeNo) {
  const db = new DatabaseSync(cfg.database)
  try {
    db.exec('PRAGMA busy_timeout=5000')
    return db.prepare('SELECT * FROM orders WHERE trade_no=?').get(tradeNo)
  } finally {
    db.close()
  }
}

function signedOrder(cfg, extra = {}) {
  const fields = {
    pid: cfg.pid, type: cfg.type, name: 'Modes test', money: '10.20',
    out_trade_no: 'shop-A', notify_url: cfg.notify, return_url: cfg.back,
    clientip: '192.0.2.1', param: '0', ...extra
  }
  return { ...fields, sign_type: 'MD5', sign: sign(fields, cfg.key) }
}

async function modeFixture(t, mode) {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-modes-'))
  const env = {
    EPAY_NETWORK: 'bsc', EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return',
    EPAY_COLLECT_MODE: mode, EPAY_RPC_URL: 'https://rpc.example.org', EPAY_GATEWAY_URL: 'https://gateway.example.org/fake'
  }
  const seed = configuration(env)
  const fake = await startFake(t, {
    chainId: seed.market.chainId, token: seed.market.token,
    decimals: seed.market.decimals, hub: seed.market.hub
  })
  env.EPAY_RPC_URL = fake.base + '/rpc'
  env.EPAY_GATEWAY_URL = fake.base
  const cfg = configuration(env)
  let clock = Date.now()
  fake.state.currentTime = clock
  t.mock.method(Date, 'now', () => clock)
  const counts = { total: 0, order: 0, urls: [] }
  const transport = async (url, init) => {
    counts.total++
    counts.urls.push(String(url))
    const target = new URL(url)
    if (target.hostname === 'api.stapleport.com' || /\/v1\/(?:orders|chains)/.test(target.pathname)) {
      counts.order++
      throw new Error('Order service request blocked: ' + url)
    }
    return globalThis.fetch(url, init)
  }
  const client = createCollect({
    network: cfg.network, asset: cfg.market.symbol, hub: cfg.market.hub, treasury: cfg.treasury, mode,
    ...(mode === 'direct' ? { rpcUrl: env.EPAY_RPC_URL } : { gatewayUrl: env.EPAY_GATEWAY_URL }),
    fetch: transport
  })
  const notifications = []
  const logs = []
  t.mock.method(console, 'warn', (...args) => logs.push(args.join(' ')))
  const app = gateway(cfg, client, {
    deliver: async url => { notifications.push(url); return true },
    preflight: async () => 'payable',
    now: () => clock
  })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const base = 'http://127.0.0.1:' + app.server.address().port
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const advance = ms => {
    fake.state.block += 1
    clock += ms
    fake.state.currentTime = clock
  }
  return {
    cfg, env, fake, client, app, base, counts, notifications, logs,
    get clock() { return clock },
    setClock(value) { clock = value; fake.state.currentTime = value },
    advance,
    setReceived: (row, value) => fake.state.received.set(row.order_path.toLowerCase(), BigInt(value)),
    submit: async (extra = {}) => {
      const res = await fetch(base + '/mapi.php', {
        method: 'POST', body: new URLSearchParams(signedOrder(cfg, extra)), redirect: 'manual'
      })
      return res.json()
    },
    query: async outTradeNo => {
      const res = await fetch(base + '/api.php', {
        method: 'POST', body: new URLSearchParams({ act: 'order', pid: cfg.pid, out_trade_no: outTradeNo, key: cfg.key })
      })
      return res.json()
    },
    row: tradeNo => readRow(cfg, tradeNo)
  }
}

for (const mode of ['direct', 'gateway']) {
  test(mode + ' mode verifies and notifies without any order service request', async t => {
    const f = await modeFixture(t, mode)
    const due = parseUnits('10.20', f.cfg.market.decimals)
    const kind = mode === 'direct' ? 'rpc endpoint' : 'gateway endpoint'

    const paidOrder = await f.submit({ out_trade_no: 'shop-A' })
    assert.equal(paidOrder.code, 1)
    let row = f.row(paidOrder.trade_no)
    const invoice = JSON.parse(row.invoice)
    assert.equal(row.collect_mode, mode)
    assert.equal(row.verification, mode === 'direct' ? 'direct-rpc' : 'gateway-rpc')
    assert.equal(row.config_version, f.cfg.configVersion)
    assert.equal(row.order_path, id(paidOrder.trade_no))
    assert.equal(row.network, 'bsc')
    assert.equal(row.chain_id, 56)
    assert.equal(row.token, f.cfg.market.token)
    assert.equal(row.symbol, 'USDT')
    assert.equal(row.treasury, f.cfg.treasury)
    assert.equal(row.channel, paidOrder.trade_no)
    assert.equal(row.baseline, '0')
    assert.equal(row.amount, '10.20')
    assert.equal(row.due, due.toString())
    assert.equal(row.expires_at, invoice.expiresAt)
    assert.ok(!row.invoice.includes(f.fake.base))
    assert.ok(!row.invoice.includes(f.cfg.key))
    assert.ok(!row.invoice.includes('serviceToken'))

    f.setReceived(row, due)
    f.advance(31000)
    await f.app.tick()
    row = f.row(paidOrder.trade_no)
    assert.equal(row.state, 'paid')
    assert.equal(f.notifications.length, 1)
    const callbackParams = Object.fromEntries(f.notifications[0].searchParams)
    assert.equal(callbackParams.out_trade_no, 'shop-A')
    assert.equal(callbackParams.trade_status, 'TRADE_SUCCESS')
    assert.equal(callbackParams.sign, sign(callbackParams, f.cfg.key))
    f.advance(7000)
    await f.app.tick()
    f.advance(7000)
    await f.app.tick()
    assert.equal(f.notifications.length, 1)

    const partialOrder = await f.submit({ out_trade_no: 'shop-B' })
    row = f.row(partialOrder.trade_no)
    f.setReceived(row, parseUnits('5', f.cfg.market.decimals))
    f.advance(31000)
    await f.app.tick()
    row = f.row(partialOrder.trade_no)
    assert.equal(row.state, 'confirming')
    assert.equal(f.notifications.length, 1)

    const overOrder = await f.submit({ out_trade_no: 'shop-C' })
    row = f.row(overOrder.trade_no)
    f.setReceived(row, due + 1n)
    f.advance(31000)
    await f.app.tick()
    row = f.row(overOrder.trade_no)
    assert.equal(row.state, 'review')
    assert.equal(f.notifications.length, 1)

    const expiredOrder = await f.submit({ out_trade_no: 'shop-D' })
    row = f.row(expiredOrder.trade_no)
    f.setReceived(row, 0n)
    f.advance(901000)
    await f.app.tick()
    row = f.row(expiredOrder.trade_no)
    assert.equal(row.state, 'expired')
    assert.equal(row.retry_guard, 2)
    const expiredQuery = await f.query('shop-D')
    assert.equal(expiredQuery.collect_status, 'expired')
    assert.equal(expiredQuery.collect_retryable, true)
    assert.equal(f.notifications.length, 1)

    const baselineOrder = await f.submit({ out_trade_no: 'shop-E' })
    row = f.row(baselineOrder.trade_no)
    const baselineInvoice = JSON.parse(row.invoice)
    const baselineBlock = Number(baselineInvoice.block)
    f.fake.state.override.set(baselineBlock, blockHash(baselineBlock + 100))
    f.advance(1000)
    await f.app.tick()
    row = f.row(baselineOrder.trade_no)
    assert.equal(row.state, 'unavailable')
    assert.equal(row.invoice, JSON.stringify(baselineInvoice))
    assert.ok(f.logs.some(line => line.includes(mode + ' mode') && line.includes(kind)))
    const rpcCount = f.fake.state.requests.length
    const replay = await f.submit({ out_trade_no: 'shop-E' })
    assert.equal(replay.code, 1)
    assert.equal(replay.trade_no, baselineOrder.trade_no)
    assert.equal(f.fake.state.requests.length, rpcCount)
    assert.equal(f.row(baselineOrder.trade_no).invoice, JSON.stringify(baselineInvoice))
    f.fake.state.override.clear()
    f.advance(61000)
    await f.app.tick()
    assert.equal(f.row(baselineOrder.trade_no).state, 'pending')
    assert.equal(f.notifications.length, 1)

    const reorgOrder = await f.submit({ out_trade_no: 'shop-F' })
    row = f.row(reorgOrder.trade_no)
    const reorgInvoice = JSON.parse(row.invoice)
    f.fake.state.reorg = true
    f.advance(1000)
    await f.app.tick()
    row = f.row(reorgOrder.trade_no)
    assert.equal(row.state, 'unavailable')
    assert.equal(row.invoice, JSON.stringify(reorgInvoice))
    assert.equal(JSON.parse(row.invoice).address, reorgInvoice.address)
    assert.ok(f.logs.filter(line => line.includes(mode + ' mode') && line.includes(kind)).length >= 2)
    assert.equal(f.notifications.length, 1)
    f.fake.state.reorg = false
    f.advance(61000)
    await f.app.tick()
    assert.equal(f.row(reorgOrder.trade_no).state, 'pending')

    assert.equal(f.counts.order, 0)
    assert.ok(f.counts.total > 0)
    for (const url of f.counts.urls) {
      assert.ok(url.startsWith(f.fake.base), url)
      assert.doesNotMatch(url, /\/orders|\/chains/)
    }
    assert.equal(f.notifications.length, 1)
  })
}

test('legacy database keeps old orders and verifies them through the hosted path', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-legacy-'))
  const env = {
    EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'cache', 'legacy.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return'
  }
  const cfg = configuration(env)
  const { mkdirSync } = await import('node:fs')
  mkdirSync(join(dir, 'cache'))
  const now = Date.now()
  const invoice = {
    id: 'legacy-invoice', address: '0x' + '3'.repeat(40), network: 'sp-testnet', chainId: 78756,
    hub: cfg.market.hub, token: cfg.market.token, symbol: 'USDSP', decimals: 18, treasury: cfg.treasury,
    channel: 'legacy-trade-0001', path: id('legacy-trade-0001'), amount: '1.00', due: parseUnits('1', 18).toString(),
    baseline: '0', createdAt: now, expiresAt: now + 900000, block: '0x28', hash: blockHash(40)
  }
  const orderData = { out_trade_no: 'legacy-1', name: 'Old order', money: '1.00', param: '', redirect: false }
  const db = new DatabaseSync(cfg.database)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE merchant (id INTEGER PRIMARY KEY, identity TEXT NOT NULL);
    CREATE TABLE orders (
      out_trade_no TEXT PRIMARY KEY, trade_no TEXT UNIQUE NOT NULL, page_id TEXT UNIQUE NOT NULL,
      order_data TEXT NOT NULL, invoice TEXT, state TEXT NOT NULL,
      created INTEGER NOT NULL, paid_at INTEGER, check_at INTEGER,
      notify_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX collect_id ON orders(json_extract(invoice, '$.id'));
    CREATE UNIQUE INDEX wallet ON orders(lower(json_extract(invoice, '$.address')));
    CREATE INDEX due_check ON orders(check_at);
    CREATE INDEX due_deadline ON orders(min(json_extract(invoice, '$.expiresAt'), coalesce(json_extract(order_data, '$.collect_until')*1000, 9007199254740991))) WHERE check_at IS NOT NULL;
    CREATE INDEX due_notify ON orders(notify_at);
  `)
  db.prepare('INSERT INTO merchant VALUES (1, ?)').run(
    JSON.stringify([cfg.network, cfg.pid, cfg.treasury.toLowerCase(), cfg.origin, cfg.notify, cfg.back]))
  db.prepare(`INSERT INTO orders (out_trade_no, trade_no, page_id, order_data, invoice, state, created, check_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('legacy-1', 'legacy-trade-0001', 'a'.repeat(32),
    JSON.stringify(orderData), JSON.stringify(invoice), 'pending', now, now)
  db.close()
  let clock = now
  t.mock.method(Date, 'now', () => clock)
  const checked = []
  const managed = {
    async createOrder() { throw new Error('Unexpected new order') },
    async checkOrder(value) {
      checked.push(value)
      return { paid: true, status: 'paid', paymentObserved: true }
    }
  }
  const app = gateway(cfg, managed, { deliver: async () => true, now: () => clock })
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const row = readRow(cfg, 'legacy-trade-0001')
  assert.ok(row)
  assert.equal(row.invoice, JSON.stringify(invoice))
  assert.equal(row.collect_mode, 'managed')
  assert.equal(row.config_version, 'legacy')
  assert.equal(row.verification, 'managed')
  assert.equal(row.retry_guard, 0)
  assert.equal(row.order_path, invoice.path)
  assert.equal(row.network, 'sp-testnet')
  assert.equal(row.chain_id, 78756)
  assert.equal(row.token, cfg.market.token)
  assert.equal(row.symbol, 'USDSP')
  assert.equal(row.decimals, 18)
  assert.equal(row.treasury, cfg.treasury)
  assert.equal(row.channel, 'legacy-trade-0001')
  assert.equal(row.baseline, '0')
  assert.equal(row.amount, '1.00')
  assert.equal(row.due, invoice.due)
  assert.equal(row.expires_at, invoice.expiresAt)
  await app.tick()
  assert.equal(checked.length, 1)
  assert.equal(checked[0].id, 'legacy-invoice')
  assert.equal(readRow(cfg, 'legacy-trade-0001').state, 'test_paid')
})

test('switching modes keeps each saved order on its original verification path', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-switch-'))
  const env = {
    EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return'
  }
  const cfgManaged = configuration(env)
  const fake = await startFake(t, {
    chainId: cfgManaged.market.chainId, token: cfgManaged.market.token,
    decimals: cfgManaged.market.decimals, hub: cfgManaged.market.hub
  })
  let clock = Date.now()
  fake.state.currentTime = clock
  t.mock.method(Date, 'now', () => clock)
  const advance = ms => { fake.state.block += 1; clock += ms; fake.state.currentTime = clock }
  const submit = async (base, cfg, extra) => {
    const res = await fetch(base + '/mapi.php', {
      method: 'POST', body: new URLSearchParams(signedOrder(cfg, { type: 'usdsp', money: '1.00', ...extra })),
      redirect: 'manual'
    })
    return res.json()
  }
  const managedOrders = []
  const managed = {
    async createOrder({ channel, amount }) {
      const index = managedOrders.length + 1
      const address = '0x' + index.toString(16).padStart(40, '0')
      managedOrders.push({ channel, amount, id: 'managed-' + index, address })
      return {
        id: 'managed-' + index, address, channel, amount, network: cfgManaged.network,
        chainId: cfgManaged.market.chainId, hub: cfgManaged.market.hub, token: cfgManaged.market.token,
        symbol: cfgManaged.market.symbol, decimals: cfgManaged.market.decimals, treasury: cfgManaged.treasury,
        path: id(channel), baseline: '0', due: parseUnits(amount, cfgManaged.market.decimals).toString(),
        createdAt: clock, expiresAt: clock + 900000
      }
    },
    async checkOrder() { throw new Error('Unexpected managed check in this phase') }
  }
  const app1 = gateway(cfgManaged, managed, { deliver: async () => true, now: () => clock })
  app1.server.listen(0, '127.0.0.1')
  await once(app1.server, 'listening')
  const base1 = 'http://127.0.0.1:' + app1.server.address().port
  const oldOrder = await submit(base1, cfgManaged, { out_trade_no: 'switch-old' })
  assert.equal(oldOrder.code, 1)
  const oldRow = readRow(cfgManaged, oldOrder.trade_no)
  assert.equal(oldRow.collect_mode, 'managed')
  assert.equal(oldRow.config_version, cfgManaged.configVersion)
  assert.equal(oldRow.verification, 'managed-api')
  assert.equal(JSON.parse(oldRow.invoice).mode, undefined)
  await app1.close()

  const cfgDirect = configuration({ ...env, EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: fake.base + '/rpc' })
  assert.notEqual(cfgDirect.configVersion, cfgManaged.configVersion)
  const directCounts = { order: 0, total: 0, urls: [] }
  const directFetch = async (url, init) => {
    directCounts.total++
    directCounts.urls.push(String(url))
    const target = new URL(url)
    if (target.hostname === 'api.stapleport.com' || /\/v1\/(?:orders|chains)/.test(target.pathname)) {
      directCounts.order++
      throw new Error('Order service blocked')
    }
    return globalThis.fetch(url, init)
  }
  const direct = createCollect({
    network: cfgDirect.network, asset: cfgDirect.market.symbol, hub: cfgDirect.market.hub,
    treasury: cfgDirect.treasury, mode: 'direct', rpcUrl: fake.base + '/rpc', fetch: directFetch
  })
  const managedChecks = []
  const managedAfter = {
    async createOrder() { throw new Error('Unexpected managed create after switch') },
    async checkOrder(invoice) {
      managedChecks.push(invoice)
      return { paid: true, status: 'paid', paymentObserved: true }
    }
  }
  const app2 = gateway(cfgDirect, direct, { collects: { managed: managedAfter }, deliver: async () => true, now: () => clock })
  app2.server.listen(0, '127.0.0.1')
  await once(app2.server, 'listening')
  const base2 = 'http://127.0.0.1:' + app2.server.address().port
  const newOrder = await submit(base2, cfgDirect, { out_trade_no: 'switch-new', money: '2.00' })
  assert.equal(newOrder.code, 1)
  const newRow = readRow(cfgDirect, newOrder.trade_no)
  assert.equal(newRow.collect_mode, 'direct')
  assert.equal(newRow.config_version, cfgDirect.configVersion)
  assert.equal(JSON.parse(newRow.invoice).mode, 'direct')
  assert.equal(readRow(cfgDirect, oldOrder.trade_no).config_version, cfgManaged.configVersion)
  await app2.tick()
  assert.equal(readRow(cfgDirect, oldOrder.trade_no).state, 'test_paid')
  assert.equal(readRow(cfgDirect, newOrder.trade_no).state, 'pending')
  assert.equal(managedChecks.length, 1)
  assert.equal(managedChecks[0].id, 'managed-1')
  assert.equal(directCounts.order, 0)
  await app2.close()

  const cfgGateway = configuration({ ...env, EPAY_COLLECT_MODE: 'gateway', EPAY_GATEWAY_URL: fake.base, EPAY_RPC_URL: fake.base + '/rpc' })
  const directAfterChecks = []
  const directAfter = {
    async createOrder() { throw new Error('Unexpected direct create after switch') },
    async checkOrder(invoice) {
      directAfterChecks.push(invoice)
      return { paid: true, status: 'paid', paymentObserved: true }
    }
  }
  const gatewayClient = createCollect({
    network: cfgGateway.network, asset: cfgGateway.market.symbol, hub: cfgGateway.market.hub,
    treasury: cfgGateway.treasury, mode: 'gateway', gatewayUrl: fake.base,
    fetch: async (url, init) => {
      const target = new URL(url)
      if (target.hostname === 'api.stapleport.com' || /\/v1\/(?:orders|chains)/.test(target.pathname)) {
        directCounts.order++
        throw new Error('Order service blocked')
      }
      directCounts.total++
      directCounts.urls.push(String(url))
      return globalThis.fetch(url, init)
    }
  })
  const app3 = gateway(cfgGateway, gatewayClient, { collects: { direct: directAfter }, deliver: async () => true, now: () => clock })
  app3.server.listen(0, '127.0.0.1')
  await once(app3.server, 'listening')
  const base3 = 'http://127.0.0.1:' + app3.server.address().port
  advance(31000)
  await app3.tick()
  assert.equal(readRow(cfgGateway, newOrder.trade_no).state, 'test_paid')
  assert.equal(directAfterChecks.length, 1)
  assert.equal(directAfterChecks[0].id, JSON.parse(newRow.invoice).id)
  const gatewayOrder = await submit(base3, cfgGateway, { out_trade_no: 'switch-gateway', money: '3.00' })
  assert.equal(gatewayOrder.code, 1)
  const gatewayRow = readRow(cfgGateway, gatewayOrder.trade_no)
  assert.equal(gatewayRow.collect_mode, 'gateway')
  assert.equal(gatewayRow.config_version, cfgGateway.configVersion)
  await app3.tick()
  assert.equal(readRow(cfgGateway, gatewayOrder.trade_no).state, 'pending')
  assert.equal(directAfterChecks.length, 1)
  assert.equal(directCounts.order, 0)
  assert.ok(directCounts.total > 0)
  for (const url of directCounts.urls) assert.ok(url.startsWith(fake.base), url)
  await app3.close()
  rmSync(dir, { recursive: true, force: true })
})

test('managed mode writes managed-api and keeps accepting legacy managed invoices', async t => {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-managed-'))
  const env = {
    EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return'
  }
  const cfg = configuration(env)
  assert.match(cfg.configVersion, /^epay-v2-[0-9a-f]{16}$/)
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const checked = []
  const createOrder = async ({ channel, amount }) => {
    const due = parseUnits(amount, cfg.market.decimals)
    return {
      id: 'managed-' + channel, address: '0x' + id(channel).slice(2, 42), channel, amount,
      network: cfg.network, chainId: cfg.market.chainId, hub: cfg.market.hub, token: cfg.market.token,
      symbol: cfg.market.symbol, decimals: cfg.market.decimals, treasury: cfg.treasury,
      path: id(channel), baseline: '0', due: due.toString(), createdAt: clock, expiresAt: clock + 900000,
      verification: 'managed-api'
    }
  }
  const managed = {
    async createOrder(request) { return createOrder(request) },
    async checkOrder(invoice) {
      checked.push(invoice)
      return { paid: true, status: 'paid', paymentObserved: true }
    }
  }
  const app = gateway(cfg, managed, { deliver: async () => true, now: () => clock })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const base = 'http://127.0.0.1:' + app.server.address().port
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const status = await (await fetch(base + '/status')).json()
  assert.equal(status.verification, 'managed-api')
  assert.equal(status.config_version, cfg.configVersion)
  const created = await fetch(base + '/mapi.php', {
    method: 'POST', body: new URLSearchParams(signedOrder(cfg, { type: 'usdsp', out_trade_no: 'managed-new' })),
    redirect: 'manual'
  })
  const createdBody = await created.json()
  assert.equal(createdBody.code, 1)
  const newRow = readRow(cfg, createdBody.trade_no)
  assert.equal(newRow.collect_mode, 'managed')
  assert.equal(newRow.verification, 'managed-api')
  assert.equal(newRow.config_version, cfg.configVersion)
  const legacyInvoice = await createOrder({ channel: 'managed-old', amount: '1.00' })
  legacyInvoice.id = 'managed-legacy'
  legacyInvoice.verification = 'managed'
  const db = new DatabaseSync(cfg.database)
  db.prepare(`INSERT INTO orders (out_trade_no, trade_no, page_id, order_data, invoice, state, created, check_at, verification)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, 'managed')`).run('managed-old', 'managed-old', 'b'.repeat(32),
    JSON.stringify({ out_trade_no: 'managed-old', name: 'Old managed', money: '1.00', param: '', redirect: false }),
    JSON.stringify(legacyInvoice), clock, clock)
  db.close()
  await app.tick()
  assert.equal(checked.length, 2)
  assert.equal(readRow(cfg, 'managed-old').state, 'test_paid')
  assert.equal(readRow(cfg, 'managed-old').verification, 'managed')
  assert.equal(readRow(cfg, createdBody.trade_no).state, 'test_paid')
})

async function freePort() {
  const probe = http.createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  return port
}

for (const mode of ['direct', 'gateway']) {
  test('gateway process boots in ' + mode + ' mode, exposes loopback status and creates orders', async t => {
    const dir = mkdtempSync(join(import.meta.dirname, '.epay-process-'))
    const seedEnv = {
      EPAY_NETWORK: 'sp-testnet', EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
      EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
      EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return',
      EPAY_COLLECT_MODE: mode, EPAY_RPC_URL: 'https://rpc.example.org', EPAY_GATEWAY_URL: 'https://gateway.example.org/fake'
    }
    const seed = configuration(seedEnv)
    const fake = await startFake(t, {
      chainId: seed.market.chainId, token: seed.market.token,
      decimals: seed.market.decimals, hub: seed.market.hub
    })
    const port = await freePort()
    const env = { ...process.env, ...seedEnv, EPAY_PORT: String(port) }
    env.EPAY_RPC_URL = fake.base + '/rpc'
    env.EPAY_GATEWAY_URL = fake.base
    const child = spawn(process.execPath, ['server.js'], { cwd: import.meta.dirname, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let exited = false
    const stop = async () => {
      if (exited) return
      child.kill('SIGTERM')
      await once(child, 'exit')
      exited = true
    }
    t.after(async () => {
      await stop()
      rmSync(dir, { recursive: true, force: true })
    })
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Gateway did not start: ' + output)), 10000)
      child.stdout.on('data', chunk => {
        output += chunk
        if (output.includes('listening')) { clearTimeout(timer); resolve() }
      })
      child.stderr.on('data', chunk => { output += chunk })
      child.once('exit', code => { exited = true; clearTimeout(timer); reject(new Error('Gateway exited ' + code + ': ' + output)) })
    })
    await ready
    fake.state.currentTime = Date.now()
    const status = await (await fetch('http://127.0.0.1:' + port + '/status')).json()
    assert.equal(status.mode, mode)
    assert.equal(status.verification, mode === 'direct' ? 'direct-rpc' : 'gateway-rpc')
    assert.equal(status.order_storage, 'merchant-sqlite')
    assert.deepEqual(status.domain_categories, [mode === 'direct' ? 'rpc' : 'gateway', 'merchant_callback'])
    assert.ok(!JSON.stringify(status).includes(fake.base))
    assert.ok(!JSON.stringify(status).includes(seedEnv.EPAY_KEY))
    const hidden = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/status', headers: { host: 'payments.example.org' }
      }, res => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.end()
    })
    assert.equal(hidden, 404)
    const forwarded = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, path: '/status', headers: { host: '127.0.0.1:' + port, 'x-forwarded-for': '198.51.100.1' }
      }, res => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.end()
    })
    assert.equal(forwarded, 404)
    const cfg = configuration({ ...seedEnv, EPAY_RPC_URL: fake.base + '/rpc', EPAY_GATEWAY_URL: fake.base })
    const res = await fetch('http://127.0.0.1:' + port + '/mapi.php', {
      method: 'POST', body: new URLSearchParams(signedOrder(cfg, { type: 'usdsp', money: '1.00', out_trade_no: 'process-order' })),
      redirect: 'manual'
    })
    const created = await res.json()
    assert.equal(created.code, 1)
    assert.ok(fake.state.requests.length > 0)
    const page = await fetch('http://127.0.0.1:' + port + new URL(created.payurl).pathname)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /1\.00 USDSP/)
    await stop()
  })
}
