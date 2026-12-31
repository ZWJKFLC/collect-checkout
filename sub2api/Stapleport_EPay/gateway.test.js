import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { gateway, importCodes } from './gateway.js'
import { configuration, sign } from './protocol.js'
import { publicLookup } from './notify.js'
import { createCollect } from '../Stapleport_Collect_SDK/index.js'

const address = '0x' + '1'.repeat(40)
const treasury = '0x' + '2'.repeat(40)

async function fixture(t, network = 'bsc', extra = {}) {
  const dir = mkdtempSync(join(import.meta.dirname, '.epay-test-'))
  const env = {
    EPAY_NETWORK: network, EPAY_PID: '1001', EPAY_TREASURY: treasury, EPAY_KEY: randomBytes(24).toString('hex'),
    EPAY_DB: join(dir, 'test.sqlite'), EPAY_ORIGIN: 'https://gateway.example.org',
    EPAY_NOTIFY_URL: 'https://shop.example.org/notify', EPAY_RETURN_URL: 'https://shop.example.org/return', ...extra
  }
  const cfg = configuration(env)
  const f = {
    cfg, env, created: [], notifications: [], checks: [], result: { paid: false, status: 'pending', paymentObserved: false },
    time: Date.now(), ack: true,
    order: { pid: cfg.pid, type: cfg.type, name: 'Coffee + 茶', money: '10.2', out_trade_no: 'shop-A',
      notify_url: cfg.notify, return_url: cfg.back, clientip: '192.0.2.1', param: '0' },
    async createOrder({ channel, amount }) {
      f.created.push(channel)
      if (f.fail) throw Error('Mock unavailable')
      return { id: 'mock-id', network, address, channel, amount, treasury,
        expiresAt: f.time + 600000, symbol: cfg.type.toUpperCase(), token: cfg.market.token,
        chainId: cfg.market.chainId, decimals: cfg.market.decimals, hub: cfg.market.hub }
    },
    async checkOrder(invoice) {
      f.checks.push(invoice)
      if (f.fail) throw Object.assign(Error(), { retryAfter: 90, paymentObserved: f.observed })
      return f.result
    },
    async deliver(url) {
      f.notifications.push(url)
      return f.ack
    },
    async start() {
      f.app = gateway(cfg, f, { deliver: f.deliver, preflight: (...args) => f.preflight(...args), now: () => f.time })
      f.app.server.listen(0, '127.0.0.1')
      await once(f.app.server, 'listening')
      f.base = 'http://127.0.0.1:' + f.app.server.address().port
    },
    request(path, params, method = 'POST') {
      const body = new URLSearchParams(params)
      return method === 'POST' ? fetch(f.base + path, { method, body, redirect: 'manual' }) :
        fetch(f.base + path + '?' + body, { redirect: 'manual' })
    },
    signed(params) {
      return { ...params, sign_type: 'MD5', sign: sign(params, cfg.key) }
    },
    submit(overrides = {}, path = '/mapi.php', method) {
      return f.request(path, f.signed({ ...f.order, ...overrides }), method)
    },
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

test('legacy MD5 excludes empty fields and signs decoded UTF-8 values in ASCII key order', () => {
  const params = { name: '测试+book', sign_type: 'MD5', pid: '1234', a: '0', param: '', sign: 'ignored' }
  assert.equal(sign(params, 'fixture'), 'fd1b8a64afa8266da40f1545e18ac282')
})

test('GET and POST checkout, API, local polling and signed query use the same invoice', async t => {
  const f = await fixture(t)
  const responses = await Promise.all([f.submit(), f.submit({}, '/submit.php', 'GET'), f.submit({}, '/submit.php')])
  const data = await responses[0].json()
  assert.equal(data.code, 1)
  assert.equal(f.created.length, 1)
  assert.equal(new URL(data.payurl).origin, f.cfg.origin)
  assert.ok(!data.payurl.includes(data.trade_no))
  assert.equal((await fetch(f.base + '/pay/' + data.trade_no)).status, 400)
  for (const res of responses.slice(1)) {
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), data.payurl)
  }
  const page = await fetch(f.base + new URL(data.payurl).pathname)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(await page.text(), /10.20 USDT/)
  const p = { act: 'order', pid: f.cfg.pid, trade_no: data.trade_no }
  const read = await f.request('/api.php', f.signed(p), 'GET')
  assert.equal((await read.json()).status, 0)
  assert.equal((await f.request('/api.php', { ...p, key: f.cfg.key }, 'GET')).status, 400)
  assert.equal((await f.query({ key: 'invalid', trade_no: data.trade_no })).code, -1)
  assert.equal(f.checks.length, 1)
  assert.equal((await f.submit({ money: '20' })).status, 400)
})

test('reject bad signatures, duplicate fields, conflicting units, ambiguous values and callback changes before issue', async t => {
  const f = await fixture(t)
  const signed = f.signed(f.order)
  for (const p of [{ ...signed, money: '1.00' }, { ...signed, sign_type: 'RSA' },
    [...Object.entries(signed), ['money','1.00']]]) {
    assert.equal((await f.request('/mapi.php', p)).status, 400)
  }
  for (const change of [
    { money: '1.234' }, { money: '1e4' }, { money: '0.00' }, { name: 'tea&money=1' },
    { type: 'alipay' }, { currency: 'CNY' }, { type: 'usdsp' }, { clientip: 'bad' },
    { notify_url: 'https://shop.example.org/evil' }, { return_url: 'https://evil.example/' }
  ]) assert.equal((await f.submit(change)).status, 400)
  assert.equal(f.created.length, 0)
})

test('testnet can confirm in isolation and never triggers a merchant success signal', async t => {
  const f = await fixture(t, 'sp-testnet')
  const order = await (await f.submit({ name: '<script>bad()</script>' })).json()
  const page = () => fetch(f.base + new URL(order.payurl).pathname).then(r => r.text())
  const html = await page()
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /faucet.stapleport.com/)
  assert.match(html, /Stapleport Testnet · 78756/)
  f.time += 30000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  await f.app.tick()
  const result = await f.query()
  assert.equal(result.collect_status, 'test_paid')
  assert.equal(result.status, 0)
  assert.equal(f.notifications.length, 0)
  assert.doesNotMatch(await page(), /TRADE_SUCCESS|Return to store/)
  assert.throws(() => gateway(configuration({ ...f.env, EPAY_NETWORK: 'bsc' }), f), /different merchant/)
})

test('reservation survives creation failure, callback retry persists and signed return is bound to one order', async t => {
  const f = await fixture(t)
  f.fail = true
  assert.equal((await f.submit()).status, 503)
  await f.app.close()
  await f.start()
  f.fail = false
  const order = await (await f.submit()).json()
  assert.deepEqual(f.created, [order.trade_no, order.trade_no])
  f.time += 30000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  f.ack = false
  await Promise.all([f.app.tick(), f.app.tick()])
  assert.equal(f.notifications.length, 1)
  const url = f.notifications[0]
  const p = Object.fromEntries(url.searchParams)
  assert.equal(url.origin + url.pathname, f.cfg.notify)
  assert.equal(p.sign, sign(p, f.cfg.key))
  assert.equal(p.trade_status, 'TRADE_SUCCESS')
  assert.equal(p.money, '10.20')
  assert.equal(p.param, '0')
  const page = await fetch(f.base + new URL(order.payurl).pathname).then(r => r.text())
  assert.ok(page.includes(f.cfg.back + '?'))
  assert.ok(page.includes(p.sign))
  assert.ok(!page.includes(address))
  await f.app.close()
  await f.start()
  await f.app.tick()
  assert.equal(f.notifications.length, 1)
  assert.equal((await f.query()).notification, 'pending')
  f.ack = true
  f.time += 15000
  await f.app.tick()
  f.time += 3600000
  await f.app.tick()
  assert.deepEqual(f.notifications.map(u => u.href), [url.href, url.href])
  assert.equal(f.checks.length, 1)
  assert.equal((await f.query()).notification, 'acknowledged')
  assert.equal((await f.query()).status, 1)
})

test('verification failure backs off and contradictory or review states cannot release payments', async t => {
  const f = await fixture(t)
  const order = await (await f.submit()).json()
  f.fail = true
  await f.app.tick()
  const page = await fetch(f.base + new URL(order.payurl).pathname).then(r => r.text())
  assert.match(page, /Verification unavailable/)
  assert.ok(!page.includes(address))
  assert.equal((await f.query()).collect_status, 'unavailable')
  f.time += 89000
  await f.app.tick()
  assert.equal(f.checks.length, 1)
  f.fail = false
  f.result = { status: 'paid', paid: false }
  f.time += 1000
  await f.app.tick()
  assert.equal((await f.query()).status, 0)
  f.time += 30000
  f.result = { status: 'review', paid: true }
  await f.app.tick()
  assert.equal((await f.query()).collect_status, 'review')
  assert.equal(f.notifications.length, 0)
})

test('fixed endpoint policy, socket lookup and SDK construction work offline', async t => {
  const f = await fixture(t)
  for (const target of ['http://shop.example.org/notify', 'https://127.0.0.1/', 'https://bad.local/',
    'https://shop.example.org/path?admin=1', 'https://user:pw@shop.example.org/notify']) {
    assert.throws(() => configuration({ ...f.env, EPAY_NOTIFY_URL: target }))
  }
  const resolve = ip => new Promise((done, reject) =>
    publicLookup('example.org', {}, (err, result) => err ? reject(err) : done(result),
      (_, options, reply) => reply(null, ip, options.family)))
  for (const ip of ['0.0.0.0','127.0.0.1','169.254.169.254','192.168.0.1','172.31.255.254','10.0.0.1','100.64.0.1']) {
    await assert.rejects(resolve(ip))
  }
  assert.equal(await resolve('8.8.8.8'), '8.8.8.8')
  for (const network of ['bsc','sp-testnet']) {
    const sdk = createCollect({ network, treasury, fetch: () => { throw Error('offline') } })
    assert.equal(typeof sdk.checkOrder, 'function')
  }
})

test('expiry hides the destination and same-number replay cannot re-open payment', async t => {
  const f = await fixture(t)
  const order = await (await f.submit({ return_url: '' })).json()
  const page = () => fetch(f.base + new URL(order.payurl).pathname).then(r => r.text())
  assert.ok((await page()).includes(address))
  f.time += 600000
  assert.ok(!(await page()).includes(address))
  f.time += 30000
  f.result = { status: 'expired', paid: false }
  await f.app.tick()
  assert.match(await page(), /Expired/)
  assert.equal((await f.query()).collect_status, 'expired')
  const again = await (await f.submit({ return_url: '' })).json()
  assert.deepEqual(again, order)
  assert.equal(f.created.length, 1)
  assert.equal(f.notifications.length, 0)
})

test('identical concurrent submissions wait for one SDK call', async t => {
  const f = await fixture(t)
  const { promise, resolve } = Promise.withResolvers()
  const started = Promise.withResolvers()
  const original = f.createOrder
  f.createOrder = async data => {
    const invoice = await original(data)
    started.resolve()
    await promise
    return invoice
  }
  const first = f.submit()
  await started.promise
  const both = Promise.all([first, f.submit()])
  const conflict = await f.submit({ money: '3' })
  resolve()
  assert.equal(conflict.status, 400)
  const responses = await both
  assert.equal(f.created.length, 1)
  assert.deepEqual(await responses[0].json(), await responses[1].json())
})

test('gateway will not publish a second order with a reused Collect ID or address', async t => {
  const f = await fixture(t)
  const first = await (await f.submit()).json()
  assert.equal(first.code, 1)
  const original = f.createOrder
  f.createOrder = async data => ({ ...await original(data), id: 'another-id' })
  assert.equal((await f.submit({ out_trade_no: 'shop-B' })).status, 503)
  f.createOrder = async data => ({ ...await original(data), address: '0x' + 'b'.repeat(40) })
  assert.equal((await f.submit({ out_trade_no: 'shop-C' })).status, 503)
  assert.equal((await f.query({ out_trade_no: 'shop-B' })).code, -1)
  assert.equal((await f.query({ out_trade_no: 'shop-C' })).code, -1)
  assert.equal((await f.query()).trade_no, first.trade_no)
})

test('Base USDC binds checkout, authenticated query and storage to one trusted market', async t => {
  const f = await fixture(t, 'base', { EPAY_HUB: '0x' + '4'.repeat(40), EPAY_ASSET: 'USDC' })
  const data = await (await f.submit()).json()
  const page = await (await fetch(f.base + new URL(data.payurl).pathname)).text()
  assert.match(page, /Base · 8453/)
  assert.match(page, /10.20 USDC/)
  assert.match(page, /Keep ETH/)
  assert.ok(page.includes(f.cfg.market.token))
  const result = await f.query()
  assert.equal(result.chain_id, 8453)
  assert.equal(result.token, f.cfg.market.token)
  assert.equal((await f.submit({ type: 'usdt' })).status, 400)
  assert.throws(() => configuration({ ...f.env, EPAY_HUB: undefined }))
  assert.throws(() => gateway(configuration({ ...f.env, EPAY_ASSET: 'ETH' }), f), /different merchant/)
  assert.throws(() => gateway(configuration({ ...f.env, EPAY_HUB: '0x' + '5'.repeat(40) }), f), /different merchant/)
})

test('New API go-epay MD5 purchase, retry and private return', async t => {
  const f = await fixture(t, 'bsc', { EPAY_MODE: 'new-api',
    EPAY_NOTIFY_URL: 'https://shop.example.org/api/user/epay/notify',
    EPAY_RETURN_URL: 'https://shop.example.org/usage-logs' })
  const p = { type: 'usdt', out_trade_no: 'USR7NOaB39fG1790000000', notify_url: f.cfg.notify,
    name: 'TUC10', money: '10.00', device: 'pc', return_url: f.cfg.back, pid: '1001', sign_type: 'MD5' }
  const digest = text => createHash('md5').update(text + f.cfg.key).digest('hex')
  p.sign = digest('device=pc&money=10.00&name=TUC10&notify_url=' + f.cfg.notify + '&out_trade_no=' +
    p.out_trade_no + '&pid=1001&return_url=' + f.cfg.back + '&type=usdt')
  assert.equal((await f.request('/submit.php', { ...p, money: '1.00' })).status, 400)
  const { sign: originalSignature, ...fields } = p
  assert.equal(f.signed(fields).sign, originalSignature)
  for (const type of ['alipay', 'wxpay', 'usdc']) {
    assert.equal((await f.request('/submit.php', f.signed({ ...fields, type }))).status, 400)
  }
  const result = await f.request('/submit.php', p)
  const replay = await f.request('/submit.php', p)
  assert.equal(replay.status, 303)
  assert.equal(replay.headers.get('location'), result.headers.get('location'))
  assert.equal((await f.request('/submit.php', f.signed({ ...fields, money: '11.00' }))).status, 400)
  assert.equal(result.status, 303)
  const page = f.base + new URL(result.headers.get('location')).pathname
  assert.match(await (await fetch(page)).text(), /10.00 USDT/)
  f.time += 30000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  f.ack = false
  await f.app.tick()
  f.ack = true
  f.time += 16000
  await f.app.tick()
  assert.equal(f.notifications.length, 2)
  assert.equal(f.notifications[0].href, f.notifications[1].href)
  const url = f.notifications[0]
  assert.equal(url.origin + url.pathname, f.cfg.notify)
  const q = Object.fromEntries(url.searchParams)
  assert.equal(q.sign, digest('money=10.00&name=TUC10&out_trade_no=' + p.out_trade_no +
    '&pid=1001&trade_no=' + q.trade_no + '&trade_status=TRADE_SUCCESS&type=usdt'))
  assert.equal(q.trade_status, 'TRADE_SUCCESS')
  assert.ok((await (await fetch(page)).text()).includes('href="' + f.cfg.back + '"'))
})

const oneApi = { EPAY_MODE: 'one-api', ONE_API_ORIGIN: 'https://shop.example.org',
  ONE_API_PRICE: '5.00', ONE_API_QUOTA: '50000' }

async function buyer(f) {
  const offer = await fetch(f.base + '/one-api?username=anonymous&user_id=42&transaction_id=x')
  const cookie = offer.headers.get('set-cookie').split(';')[0]
  const nonce = (await offer.text()).match(/name="nonce" value="([0-9a-f]+)"/)[1]
  return {
    buy: () => fetch(f.base + '/one-api', { method: 'POST', headers: { cookie, origin: f.cfg.origin },
      body: new URLSearchParams({ nonce }), redirect: 'manual' }),
    read: path => fetch(f.base + path, { headers: { cookie } })
  }
}

test('One API reserves once, binds paid code to buyer across restart and blocks inventory reuse', async t => {
  const f = await fixture(t, 'bsc', oneApi)
  const code = randomBytes(16).toString('hex')
  importCodes(f.cfg, code)
  assert.throws(() => importCodes(f.cfg, code))
  const a = await buyer(f)
  const b = await buyer(f)
  const [first, replay] = await Promise.all([a.buy(), a.buy()])
  assert.equal(first.status, 303)
  assert.equal(first.headers.get('location'), replay.headers.get('location'))
  assert.equal(f.created.length, 1)
  assert.equal((await b.buy()).status, 400)
  const path = new URL(first.headers.get('location')).pathname
  const pending = await (await a.read(path)).text()
  assert.match(pending, /5.00 USDT/)
  assert.ok(!pending.includes(code))
  f.time += 30000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  await f.app.tick()
  await f.app.close()
  await f.start()
  assert.equal((await b.read(path)).status, 400)
  assert.equal((await fetch(f.base + path)).status, 400)
  assert.ok((await (await a.read(path)).text()).includes(code))
  assert.equal((await b.buy()).status, 400)
  assert.equal(f.notifications.length, 0)
})

test('One API testnet cannot import or deliver codes', async t => {
  const f = await fixture(t, 'sp-testnet', oneApi)
  assert.throws(() => importCodes(f.cfg, randomBytes(16).toString('hex')))
  const a = await buyer(f)
  const path = new URL((await a.buy()).headers.get('location')).pathname
  f.time += 30000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  await f.app.tick()
  const html = await (await a.read(path)).text()
  assert.match(html, /Test payment confirmed/)
  assert.doesNotMatch(html, /redemption code/)
})

test('payment evidence prevents reissuing an address after outages, restart, rollback and expiry', async t => {
  const f = await fixture(t)
  const order = await (await f.submit()).json()
  const path = new URL(order.payurl).pathname
  const page = () => fetch(f.base + path).then(r => r.text())
  assert.ok((await page()).includes(address))
  f.fail = true
  f.observed = true
  assert.match(await page(), /Payment detected/)
  assert.equal((await f.query()).collect_status, 'confirming')
  await f.app.close()
  await f.start()
  assert.deepEqual(await (await f.submit()).json(), order)
  assert.equal(f.created.length, 1)
  f.fail = false
  f.time += 91000
  await f.app.tick()
  assert.ok(!(await page()).includes(address))
  assert.equal((await f.query()).collect_status, 'confirming')
  f.result = { status: 'expired', paid: false }
  f.time += 600000
  await f.app.tick()
  assert.equal((await f.query()).collect_status, 'review')
  assert.equal(f.notifications.length, 0)
})

test('copy and concurrent page checks see partial payment, then exact confirmation only once', async t => {
  const f = await fixture(t)
  const { payurl } = await (await f.submit()).json()
  const path = new URL(payurl).pathname
  const copy = () => fetch(f.base + path + '?copy').then(r => r.json())
  assert.deepEqual(await copy(), { payable: true, address })
  f.result.paymentObserved = true
  const id = path.slice(5)
  const checks = await Promise.all([f.app.checkout(id), f.app.checkout(id)])
  assert.equal(f.checks.length, 2)
  assert.deepEqual(checks.map(row => row.state), ['confirming', 'confirming'])
  assert.deepEqual(await copy(), { payable: false })
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  f.time += 31000
  await Promise.all([f.app.tick(), f.app.checkout(id)])
  await f.app.tick()
  assert.equal((await f.query()).status, 1)
  assert.equal(f.notifications.length, 1)
  assert.deepEqual(await copy(), { payable: false })
})

test('signed store preflight blocks stale checkout and is bound to this database', async t => {
  const url = 'https://shop.example.org/notify'
  const f = await fixture(t, 'bsc', { EPAY_CHECKOUT_URL: url })
  let reply = 'payable'
  const order = await (await f.submit()).json()
  assert.equal(order.checkout_check, true)
  const path = new URL(order.payurl).pathname
  const page = () => fetch(f.base + path).then(r => r.text())
  f.preflight = (target, body) => {
    assert.equal(target.href, url)
    const p = Object.fromEntries(new URLSearchParams(body))
    assert.deepEqual(p, f.signed({ pid: '1001', trade_no: order.trade_no, out_trade_no: 'shop-A',
      money: '10.20', type: 'usdt', trade_status: 'CHECKOUT' }))
    return reply
  }
  assert.ok((await page()).includes(address))
  reply = 'success'
  assert.match(await page(), /Verification unavailable/)
  f.time += 61000
  reply = 'blocked'
  assert.match(await page(), /needs review/)
  assert.equal((await f.query()).status, 0)
  assert.equal((await f.query()).collect_status, 'review')
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  await f.app.tick()
  assert.equal(f.notifications.length, 0)
  assert.throws(() => configuration({ ...f.env, EPAY_CHECKOUT_URL: 'https://127.0.0.1/' }))
  assert.throws(() => gateway(configuration({ ...f.env, EPAY_CHECKOUT_URL: undefined }), f), /endpoint mismatch/)
})

test('host changes after payment require review before any success signal', async t => {
  const f = await fixture(t, 'bsc', { EPAY_CHECKOUT_URL: 'https://shop.example.org/preflight' })
  const { payurl } = await (await f.submit()).json()
  f.preflight = () => 'blocked'
  f.result = { status: 'paid', paid: true, paymentObserved: true }
  await f.app.tick()
  assert.equal((await f.query()).collect_status, 'review')
  assert.equal(f.notifications.length, 0)
  const page = await fetch(f.base + new URL(payurl).pathname).then(r => r.text())
  assert.doesNotMatch(page, /TRADE_SUCCESS|Return to store/)
})

test('background polling waits for the store, while a joined page always preflights', async t => {
  const f = await fixture(t, 'bsc', { EPAY_CHECKOUT_URL: 'https://shop.example.org/notify' })
  let requests = 0
  f.preflight = () => { requests++; return 'blocked' }
  const { payurl } = await (await f.submit()).json()
  await f.app.tick()
  assert.equal(requests, 0)
  f.time += 31000
  const tick = f.app.tick()
  const row = await f.app.checkout(new URL(payurl).pathname.slice(5))
  await tick
  assert.equal(requests, 1)
  assert.equal(row.state, 'review')
})

test('only authenticated exact lookup distinguishes a missing order from an unresolved reservation', async t => {
  const f = await fixture(t)
  const q = { pid: f.cfg.pid, act: 'order', out_trade_no: f.order.out_trade_no }
  const absent = await f.request('/api.php', f.signed(q))
  assert.equal(absent.status, 400)
  assert.deepEqual(await absent.json(), { code: -1, msg: 'Order not found', pid: Number(q.pid),
    out_trade_no: q.out_trade_no, collect_status: 'not_found' })
  for (const body of [{ ...q, key: 'bad' }, f.signed({ ...q, trade_no: 'wrong' }), f.signed({ ...q, trade_no: '' })]) {
    assert.equal((await (await f.request('/api.php', body)).json()).collect_status, undefined)
  }
  f.fail = true
  assert.equal((await f.submit()).status, 503)
  assert.equal((await f.query()).collect_status, 'creating')
  await f.app.close()
  await f.start()
  assert.equal((await f.query()).collect_status, 'creating')
  f.fail = false
  assert.equal((await f.submit()).status, 200)
  assert.equal((await f.query()).collect_status, 'pending')
  assert.equal((await f.query()).collect_until, undefined)
})

test('signed quote cutoff is immutable, blocks copying and routes borderline payments to review', async t => {
  const f = await fixture(t)
  const until = Math.floor(f.time / 1000) + 11
  const quote = { collect_until: String(until) }
  for (const value of ['0', '', '-42', '1e10', String(until * 1000), '1234.5']) {
    assert.equal((await f.submit({ collect_until: value })).status, 400)
  }
  const rejected = await f.submit({ collect_until: String(until - 11) })
  assert.equal((await rejected.json()).msg, 'Payment deadline passed before reservation')
  assert.equal(f.created.length, 0)
  const page = new URL((await (await f.submit(quote)).json()).payurl).pathname
  assert.equal((await f.query()).collect_until, until)
  assert.equal((await f.submit()).status, 400)
  assert.equal((await f.submit({ collect_until: String(until + 1) })).status, 400)
  assert.equal((await (await fetch(f.base + page + '?copy')).json()).payable, true)
  f.time = until * 1000
  assert.equal((await (await fetch(f.base + page + '?copy')).json()).payable, false)
  assert.ok(!(await (await fetch(f.base + page)).text()).includes(address))
  assert.equal((await f.submit(quote)).status, 200)
  assert.equal(f.created.length, 1)
  f.time += 31000
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  await f.app.tick()
  assert.equal((await f.query()).collect_status, 'review')
  assert.equal(f.notifications.length, 0)
})

test('only new invoices with explicit final proof may offer a new attempt after expiry', async t => {
  for (const mode of ['evidence', 'partial', 'missing', 'legacy']) {
    const f = await fixture(t)
    await f.submit()
    if (mode === 'legacy') {
      await f.app.close()
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(f.cfg.database)
      db.exec('ALTER TABLE orders DROP COLUMN retry_guard')
      db.close()
      await f.start()
    }
    if (mode === 'partial') {
      f.result = { paid: false, status: 'pending', paymentObserved: true }
      await f.app.tick()
    }
    f.time += 700000
    f.result = { paid: false, status: 'expired', paymentObserved: false, emptyAfterExpiry: mode !== 'missing' }
    await f.app.tick()
    await f.app.close()
    await f.start()
    const result = await f.query()
    assert.equal(result.collect_retryable, mode === 'evidence' ? true : undefined)
    assert.equal(result.collect_status, mode === 'partial' ? 'review' : 'expired')
    assert.equal(f.notifications.length, 0)
  }
})

test('overlapping batches keep an ordinary slot and process imminent invoices during a slow check', async t => {
  const f = await fixture(t)
  const original = f.createOrder
  f.createOrder = async request => {
    const invoice = await original(request)
    return { ...invoice, id: invoice.channel, address: '0x' + invoice.channel.padStart(40, '0') }
  }
  for (let i = 0; i < 24; i++) {
    const fields = i >= 12 ? { collect_until: String(Math.floor(f.time / 1000) + 50) } : {}
    assert.equal((await f.submit({ ...fields, out_trade_no: 'batch-' + i })).status, 200)
  }
  let unblock
  const wait = new Promise(resolve => { unblock = resolve })
  const calls = []
  let busy = 0
  let peak = 0
  f.checkOrder = async invoice => {
    busy++
    peak = Math.max(peak, busy)
    calls.push(invoice.channel)
    if (calls.length === 1) await wait
    busy--
    return f.result
  }
  const first = f.app.tick()
  try {
    assert.equal(calls.length, 4)
    assert.equal(calls[0], f.created[0])
    assert.ok(calls.slice(1).every(id => f.created.indexOf(id) >= 12))
    await new Promise(resolve => setImmediate(resolve))
    const second = f.app.tick()
    assert.equal(calls.length, 7)
    unblock()
    await Promise.all([first, second])
    for (let i = 0; i < 6; i++) await f.app.tick()
    assert.ok(peak <= 4)
    assert.equal(new Set(calls).size, 24)
    assert.equal(calls.length, 24)
  } finally {
    unblock()
    await first
  }
})

test('slow merchant delivery does not prevent checks on a different order or duplicate delivery', async t => {
  const f = await fixture(t)
  await f.app.close()
  let release, started
  const wait = new Promise(resolve => { release = resolve })
  const ready = new Promise(resolve => { started = resolve })
  f.deliver = async url => {
    f.notifications.push(url)
    started()
    await wait
    return true
  }
  await f.start()
  await f.submit()
  f.result = { paid: true, status: 'paid', paymentObserved: true }
  const task = f.app.tick()
  try {
    await ready
    const original = f.createOrder
    f.createOrder = async q => ({ ...await original(q), id: 'two', address: '0x' + '8'.repeat(40) })
    f.result = { paid: false, status: 'pending', paymentObserved: false }
    await f.submit({ out_trade_no: 'shop-B' })
    const next = f.app.tick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.checks.length, 2)
    assert.equal(f.notifications.length, 1)
    release()
    await next
  } finally {
    release()
    await task
  }
})
