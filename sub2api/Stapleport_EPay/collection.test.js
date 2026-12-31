import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { gateway } from './gateway.js'
import { configuration, matchesConfig, sign } from './protocol.js'

const address = '0x' + '1'.repeat(40)
const treasury = '0x' + '2'.repeat(40)

async function fixture(t, extra = {}) {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-collection-'))
  const env = {
    EPAY_NETWORK: 'bsc', EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return',
    EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: 'https://rpc.example.test', ...extra
  }
  const cfg = configuration(env)
  const f = {
    cfg, env, created: [], checks: [], notifications: [], time: Date.now(), ack: true,
    result: { paid: false, status: 'pending', paymentObserved: false },
    order: { pid: cfg.pid, type: cfg.type, name: 'Coffee', money: '10.20', out_trade_no: 'shop-A',
      notify_url: cfg.notify, return_url: cfg.back, clientip: '192.0.2.1', param: '0' },
    async createOrder({ channel, amount }) {
      f.created.push(channel)
      const address = '0x' + createHash('sha256').update('addr:' + channel).digest('hex').slice(0, 40)
      return { id: 'mock-' + channel, mode: 'direct', network: cfg.network, address, channel, amount,
        path: '0x' + 'a'.repeat(64), baseline: '0', due: '1', expiresAt: f.time + 600000,
        symbol: cfg.type.toUpperCase(), token: cfg.market.token, verification: 'direct-rpc',
        chainId: cfg.market.chainId, decimals: cfg.market.decimals, hub: cfg.market.hub, treasury: cfg.treasury }
    },
    async checkOrder(invoice) { f.checks.push(invoice); return f.result },
    async deliver(url) { f.notifications.push(url); return f.ack },
    async start(overrides = {}) {
      f.app = gateway(configuration({ ...env, ...overrides }), f, { deliver: (...args) => f.deliver(...args), preflight: () => 'payable', now: () => f.time })
      f.app.server.listen(0, '127.0.0.1')
      await once(f.app.server, 'listening')
      f.base = 'http://127.0.0.1:' + f.app.server.address().port
    },
    request(path, params, method = 'POST', headers = {}) {
      const body = new URLSearchParams(params)
      const opts = { method, redirect: 'manual', headers }
      if (method === 'POST') opts.body = body
      return fetch(f.base + path + (method === 'GET' ? '?' + body : ''), opts)
    },
    signed(params) { return { ...params, sign_type: 'MD5', sign: sign(params, cfg.key) } },
    submit(overrides = {}) { return f.request('/mapi.php', f.signed({ ...f.order, ...overrides })) },
    async query(extra = { out_trade_no: 'shop-A' }) {
      const res = await f.request('/api.php', { pid: cfg.pid, key: cfg.key, act: 'order', ...extra })
      return res.json()
    }
  }
  t.after(async () => {
    await f.app?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await f.start()
  return f
}

test('configuration derives and validates the collection dimension', () => {
  const base = { EPAY_PID: '1001', EPAY_KEY: 'x'.repeat(32), EPAY_TREASURY: treasury, EPAY_DB: '/tmp/x.sqlite',
    EPAY_ORIGIN: 'https://gateway.example.org', EPAY_NOTIFY_URL: 'https://shop.example.org/notify',
    EPAY_RETURN_URL: 'https://shop.example.org/return' }
  assert.equal(configuration({ ...base }).collection, 'delegated')
  assert.equal(configuration({ ...base, EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: 'https://rpc.example.test' }).collection, 'manual')
  assert.equal(configuration({ ...base, EPAY_COLLECT_MODE: 'gateway', EPAY_GATEWAY_URL: 'https://gw.example.test' }).collection, 'manual')
  assert.throws(() => configuration({ ...base, EPAY_COLLECTION: 'manual' }), /collection/)
  assert.throws(() => configuration({ ...base, EPAY_COLLECTION: 'auto' }), /EPAY_COLLECTION/)
  assert.throws(() => configuration({ ...base, EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: 'https://rpc.example.test', EPAY_COLLECTION: 'delegated' }), /collection/)
  assert.throws(() => configuration({ ...base, EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: 'https://rpc.example.test', EPAY_COLLECTION: 'self-hosted' }), /EPAY_CHANNEL_SECRET/)
  const selfHosted = configuration({ ...base, EPAY_COLLECT_MODE: 'direct', EPAY_RPC_URL: 'https://rpc.example.test', EPAY_COLLECTION: 'self-hosted', EPAY_CHANNEL_SECRET: 'sweep1' })
  assert.equal(selfHosted.collection, 'self-hosted')
  assert.equal(selfHosted.channelSecret, 'sweep1')
  assert.equal(configuration({ ...base }).scanInterval, 7)
  assert.equal(configuration({ ...base, EPAY_SCAN_INTERVAL: '0' }).scanInterval, 0)
  for (const interval of ['', ' ', '-1', '1.1', '1e9', '2147484']) {
    assert.throws(() => configuration({ ...base, EPAY_SCAN_INTERVAL: interval }), /EPAY_SCAN_INTERVAL/)
  }
})

test('an expired local order needs a finalized block after expiry before a retry can be offered', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  await f.submit()
  f.time += 600000
  f.result = { status: 'expired', paid: false, paymentObserved: false, emptyAfterExpiry: true, time: f.time - 1 }
  const waiting = await f.query()
  assert.equal(waiting.collect_status, 'unavailable')
  assert.equal(waiting.collect_retryable, undefined)
  f.result.time = f.time
  const expired = await f.query()
  assert.equal(expired.collect_status, 'expired')
  assert.equal(expired.collect_retryable, true)
})

test('self-hosted collection names the local channel as secret-sequence', async t => {
  const f = await fixture(t, { EPAY_COLLECTION: 'self-hosted', EPAY_CHANNEL_SECRET: 'sweep1' })
  assert.equal((await f.submit({ out_trade_no: 'a' })).status, 200)
  assert.equal((await f.submit({ out_trade_no: 'b' })).status, 200)
  assert.deepEqual(f.created, ['sweep1-000001', 'sweep1-000002'])
})

test('/channels exposes collectible and review channels on loopback only', async t => {
  const f = await fixture(t)
  const db = new DatabaseSync(f.env.EPAY_DB)
  const ins = db.prepare(`INSERT INTO orders (out_trade_no, trade_no, page_id, order_data, invoice, state, created,
    channel, order_path, treasury, token, chain_id, collection, collect_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const path = c => '0x' + c.repeat(64)
  ins.run('o1', 't1', 'p1', '{}', '{}', 'paid', 1, 'chan-1', path('a'), treasury, '0x' + 'b'.repeat(40), 56, 'manual', 'direct')
  ins.run('o2', 't2', 'p2', '{}', '{}', 'pending', 1, 'chan-2', path('c'), treasury, '0x' + 'b'.repeat(40), 56, 'self-hosted', 'direct')
  ins.run('o3', 't3', 'p3', '{}', '{}', 'review', 1, 'chan-3', path('d'), treasury, '0x' + 'b'.repeat(40), 56, 'manual', 'direct')
  ins.run('o4', 't4', 'p4', '{}', '{}', 'test_paid', 1, 'chan-4', path('e'), treasury, '0x' + 'b'.repeat(40), 56, 'legacy', 'managed')
  db.close()
  const body = await (await fetch(f.base + '/channels')).json()
  const by = Object.fromEntries(body.orders.map(o => [o.out_trade_no, o]))
  assert.deepEqual(Object.keys(by).sort(), ['o1', 'o2', 'o4'])
  assert.deepEqual(Object.keys(by.o1).sort(),
    ['chain_id', 'channel', 'collection', 'out_trade_no', 'path', 'state', 'token', 'treasury'])
  assert.equal(by.o1.collection, 'manual')
  assert.equal(by.o2.collection, 'self-hosted')
  assert.equal(by.o4.collection, 'delegated')
  assert.equal(by.o1.path, path('a'))
  assert.deepEqual(body.review.map(o => o.out_trade_no), ['o3'])
  const status = async (options) => new Promise((resolve, reject) => {
    const req = http.request(options, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject); req.end()
  })
  const port = f.app.server.address().port
  assert.equal(await status({ host: '127.0.0.1', port, path: '/channels', headers: { host: 'payments.example.org' } }), 404)
  assert.equal(await status({ host: '127.0.0.1', port, path: '/channels', headers: { host: '127.0.0.1:' + port, 'x-forwarded-for': '198.51.100.1' } }), 404)
  assert.equal((await fetch(f.base + '/channels?x=1')).status, 404)
})

test('EPAY_SCAN_INTERVAL=0 verifies a queried order before answering', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  const created = await (await f.submit()).json()
  assert.equal(created.code, 1)
  assert.equal(f.checks.length, 0)
  assert.equal((await f.query()).collect_status, 'pending')
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  const result = await f.query()
  assert.equal(result.collect_status, 'paid')
  assert.equal(result.status, 1)
  assert.equal(result.collect_mode, 'manual')
  assert.equal(f.checks.length >= 1, true)
  assert.equal(f.notifications.length, 1)
})

test('EPAY_SCAN_INTERVAL=0 notifies an acknowledged order once across repeated queries and restart', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  assert.equal((await (await f.submit()).json()).code, 1)
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  const answers = []
  answers.push((await f.query()).notification)
  assert.equal(answers[0], 'acknowledged')
  for (let i = 0; i < 5; i++) answers.push((await f.query()).notification)
  assert.equal(f.checks.length, 1)
  assert.equal(f.notifications.length, 1)
  assert.deepEqual(answers.slice(1), ['acknowledged', 'acknowledged', 'acknowledged', 'acknowledged', 'acknowledged'])
  await f.app.close()
  await f.start()
  for (let i = 0; i < 5; i++) { f.time += 60000; assert.equal((await f.query()).status, 1) }
  assert.equal(f.checks.length, 1)
  assert.equal(f.notifications.length, 1)
})

test('EPAY_SCAN_INTERVAL=0 keeps retrying an unacknowledged order until the merchant confirms', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  assert.equal((await (await f.submit()).json()).code, 1)
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  f.ack = false
  assert.equal((await f.query()).notification, 'pending')
  assert.equal((await f.query()).notification, 'pending')
  assert.equal(f.notifications.length, 1)
  f.time += 15000
  assert.equal((await f.query()).notification, 'pending')
  assert.equal(f.notifications.length, 2)
  f.ack = true
  f.time += 30000
  assert.equal((await f.query()).notification, 'acknowledged')
  assert.equal(f.notifications.length, 3)
  for (let i = 0; i < 5; i++) f.time += 60000, assert.equal((await f.query()).notification, 'acknowledged')
  assert.equal(f.notifications.length, 3)
})

test('scheduled verification keeps one notification per attempt for acknowledged and unacknowledged orders', async t => {
  const f = await fixture(t)
  assert.equal((await (await f.submit()).json()).code, 1)
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  f.ack = false
  await f.app.tick()
  assert.equal(f.notifications.length, 1)
  f.ack = true
  f.time += 15000
  await Promise.all([f.app.tick(), f.app.tick()])
  assert.equal(f.notifications.length, 2)
  assert.deepEqual(f.notifications.map(u => u.href), [f.notifications[0].href, f.notifications[0].href])
  for (let i = 0; i < 5; i++) {
    f.time += 60000
    await f.app.tick()
    assert.equal((await f.query()).notification, 'acknowledged')
  }
  assert.equal(f.notifications.length, 2)
  assert.equal(f.checks.length, 1)
})

test('the merchant can re-query during delivery and a completed payment stays final after expiry', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  await f.submit()
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  let nested
  f.deliver = async url => {
    f.notifications.push(url)
    const timer = AbortSignal.timeout(1500)
    const body = new URLSearchParams({ pid: f.cfg.pid, key: f.cfg.key, act: 'order', out_trade_no: 'shop-A' })
    const reply = await fetch(f.base + '/api.php', { method: 'POST', body, signal: timer })
    nested = await reply.json()
    return nested.status === 1 && nested.trade_no === url.searchParams.get('trade_no')
  }
  const paid = await f.query()
  assert.equal(paid.notification, 'acknowledged')
  assert.equal(nested.notification, 'pending')
  assert.equal(paid.mode, 'direct')
  assert.equal(paid.collection, 'manual')
  assert.equal(paid.verification, 'direct-rpc')
  assert.equal(paid.config_version, f.cfg.configVersion)
  f.time += 900001
  f.result = { status: 'review', paid: false, paymentObserved: true }
  assert.deepEqual(await f.query(), paid)
  assert.equal(f.checks.length, 1)
  assert.equal(f.notifications.length, 1)
})

test('a failed notification can be retried after the invoice deadline and a restart', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  await f.submit()
  f.ack = false
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  const first = await f.query()
  assert.equal(first.notification, 'pending')
  await f.app.close()
  f.ack = true
  f.time += 900001
  f.result = { status: 'expired', paid: false, paymentObserved: false }
  await f.start()
  const answer = await f.query()
  assert.equal(answer.status, 1)
  assert.equal(answer.endtime, first.endtime)
  assert.equal(answer.notification, 'acknowledged')
  assert.equal(f.notifications.length, 2)
  assert.equal(f.notifications[0].href, f.notifications[1].href)
  assert.equal(f.checks.length, 1)
})

test('review remains closed even if a later read would show an exact amount', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  await f.submit()
  f.result = { status: 'review', paid: false, paymentObserved: true }
  const checked = await f.query()
  assert.equal(checked.collect_status, 'review')
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  await f.app.close()
  await f.start()
  assert.deepEqual(await f.query(), checked)
  assert.equal(f.notifications.length, 0)
  assert.equal(f.checks.length, 1)
})

test('migrating a paid database with no notified column preserves acknowledged deliveries', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  await f.submit()
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  const paid = await f.query()
  await f.app.close()
  const old = new DatabaseSync(f.env.EPAY_DB)
  old.exec('ALTER TABLE orders DROP COLUMN notified')
  old.close()
  await f.start()
  assert.deepEqual(await f.query(), paid)
  const db = new DatabaseSync(f.env.EPAY_DB, { readOnly: true })
  assert.equal(db.prepare('SELECT notified FROM orders').get().notified, 1)
  db.close()
  assert.equal(f.notifications.length, 1)
})

test('a changed verification endpoint pauses old invoices and restoration reuses their address', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '0' })
  const order = await (await f.submit()).json()
  const original = f.cfg.configVersion
  assert.match(original, /^epay-v2-[0-9a-f]{16}$/)
  const legacy = 'epay-v1-' + createHash('sha256').update(JSON.stringify([
    f.cfg.network, f.cfg.market.chainId, f.cfg.market.hub, f.cfg.market.token,
    f.cfg.market.decimals, f.cfg.market.symbol, f.cfg.treasury, f.cfg.type, 'direct'
  ])).digest('hex').slice(0, 16)
  assert.ok(matchesConfig(f.cfg, 'direct', legacy))
  assert.ok(!matchesConfig(f.cfg, 'gateway', legacy))
  assert.ok(matchesConfig(f.cfg, 'direct', 'legacy'))
  assert.ok(!matchesConfig(f.cfg, 'direct', 'epay-v1-0000000000000000'))
  assert.equal(configuration({ ...f.env, EPAY_COLLECTION: 'self-hosted', EPAY_CHANNEL_SECRET: 'test' }).configVersion, original)
  assert.equal(configuration({ ...f.env, EPAY_GATEWAY_URL: 'https://inactive.example.org', EPAY_KEY: 'y'.repeat(32) }).configVersion, original)
  await f.app.close()
  const changed = { EPAY_RPC_URL: 'https://new.example.org/rpc' }
  await f.start(changed)
  const status = await (await fetch(f.base + '/status')).json()
  assert.notEqual(status.config_version, original)
  assert.ok(!JSON.stringify(status).includes('new.example.org'))
  assert.equal((await f.query()).collect_status, 'unavailable')
  assert.equal(f.checks.length, 0)
  assert.equal((await (await f.submit()).json()).payurl, order.payurl)
  assert.equal(f.created.length, 1)
  await f.app.close()
  await f.start()
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  const answer = await f.query()
  assert.equal(answer.status, 1)
  assert.equal(answer.config_version, original)
  assert.equal(f.notifications.length, 1)
})

test('a reservation with unknown creation result cannot be retried on a different order path', async t => {
  const f = await fixture(t)
  const create = f.createOrder
  f.createOrder = async ({ channel }) => { f.created.push(channel); throw new Error('Creation timed out') }
  assert.equal((await f.submit()).status, 503)
  await f.app.close()
  f.createOrder = create
  await f.start({ EPAY_COLLECT_MODE: 'gateway', EPAY_GATEWAY_URL: 'https://readonly.example.org' })
  assert.equal((await f.submit()).status, 503)
  assert.equal((await f.query()).collect_status, 'creating')
  assert.equal(f.created.length, 1)
  await f.app.close()
  await f.start()
  const created = await (await f.submit()).json()
  assert.equal(created.trade_no, f.created[0])
  assert.deepEqual(f.created, [created.trade_no, created.trade_no])
})
