import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configuration } from './protocol.js'
import { gateway } from './gateway.js'
import { sub2Quote } from './sub2api.js'

const orderID = 'sub2_20261231aB3kX9mQ'
const otherID = 'sub2_20261231aB3kX9mR'
const formType = 'application/x-www-form-urlencoded'
const pending = { status: 'pending', paid: false, paymentObserved: false }
const settled = { status: 'paid', paid: true, paymentObserved: true }
const env = {
  EPAY_MODE: 'sub2api', EPAY_NETWORK: 'bsc', EPAY_PID: '1099', EPAY_KEY: randomBytes(24).toString('hex') + '+/=%',
  EPAY_TREASURY: '0x' + '2'.repeat(40), EPAY_SCAN_INTERVAL: '0', EPAY_CNY_PER_TOKEN: '7.00',
  EPAY_ORIGIN: 'https://pay.example.org', EPAY_NOTIFY_URL: 'https://sub2.example.org/api/v1/payment/webhook/easypay',
  EPAY_RETURN_URL: 'https://sub2.example.org/payment/result', EPAY_DB: join(tmpdir(), 'sub2-configuration.sqlite')
}

function signed(fields) {
  const input = Object.keys(fields).filter(key => fields[key] !== '').sort()
    .map(key => key + '=' + fields[key]).join('&')
  const sign = createHash('md5').update(input + env.EPAY_KEY).digest('hex')
  return { ...fields, sign, sign_type: 'MD5' }
}

function encode(fields) {
  const form = new URLSearchParams(fields)
  form.sort()
  return form.toString()
}

function returnURL(id = orderID, token = '') {
  return env.EPAY_RETURN_URL + '?order_id=31&out_trade_no=' + id +
    (token ? '&resume_token=' + token : '') + '&status=success'
}

async function fixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'epay-sub2-'))
  const options = { ...env, ...overrides, EPAY_DB: join(dir, 'orders.sqlite') }
  const token = Buffer.from(JSON.stringify({ oid: 31, ru: env.EPAY_RETURN_URL })).toString('base64url') +
    '.' + randomBytes(32).toString('base64url')
  const f = {
    now: Date.now(), result: pending, issued: [], checks: [], notices: [], token,
    lookup: { act: 'order', pid: options.EPAY_PID, key: options.EPAY_KEY, out_trade_no: orderID },
    async start(changes = {}) {
      f.cfg = configuration({ ...options, ...changes })
      f.app = gateway(f.cfg, f, {
        now: () => f.now,
        async deliver(url) {
          f.notices.push(url)
          return f.confirm ? f.confirm(url) : true
        }
      })
      f.app.server.listen(0, '127.0.0.1')
      await once(f.app.server, 'listening')
      f.base = 'http://127.0.0.1:' + f.app.server.address().port
    },
    async createOrder({ amount, channel }) {
      f.issued.push({ amount, channel })
      if (f.fail) throw Error('Creation unavailable')
      const { chainId, hub, token, decimals, symbol } = f.cfg.market
      return { chainId, hub, token, decimals, symbol, network: f.cfg.network, treasury: f.cfg.treasury,
        id: 'collect-' + channel, expiresAt: f.now + 600000, amount, channel, address: '0x' + channel + '0'.repeat(8) }
    },
    async checkOrder(invoice) {
      f.checks.push(invoice)
      return f.result
    },
    post(path, body, type = formType) {
      return fetch(f.base + path, { method: 'POST', body: encode(body), headers: { 'Content-Type': type },
        redirect: 'manual', signal: AbortSignal.timeout(3000) })
    },
    page(url) {
      return fetch(f.base + new URL(url).pathname).then(response => response.text())
    },
    submit(fields = {}) {
      return f.post('/mapi.php', signed({ ...f.order, clientip: '192.0.2.1', ...fields }))
    },
    query(lookup = f.lookup) {
      return f.post('/api.php?' + encode(lookup), lookup)
    }
  }
  t.after(async () => {
    await f.app?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await f.start()
  f.order = { pid: f.cfg.pid, type: f.cfg.type, out_trade_no: orderID, name: 'Sub2API 10.20 CNY',
    money: '10.20', notify_url: f.cfg.notify, return_url: returnURL(orderID, token) }
  return f
}

test('Sub2API v0.2.33 mapi, dual POST and nested confirmation keep CNY and the token invoice distinct', async t => {
  const f = await fixture(t)
  const response = await f.submit({ device: 'mobile', clientip: '2001:db8::1' })
  assert.equal(response.status, 200)
  const order = await response.json()
  assert.equal(order.code, 1)
  assert.match(order.trade_no, /^[a-f0-9]{32}$/)
  assert.match(order.payurl, /^https:\/\/pay\.example\.org\/pay\/[a-f0-9]{32}$/)
  assert.deepEqual(f.issued, [{ amount: '1.457143', channel: order.trade_no }])
  const page = await f.page(order.payurl)
  assert.match(page, /1\.457143 USDT/)
  assert.match(page, /Order total: 10\.20 CNY/)
  assert.match(page, /1 USDT = 7\.00 CNY/)
  assert.doesNotMatch(page, /resume_token|Return to store/)
  const waiting = await f.query()
  assert.equal(waiting.status, 200)
  const result = await waiting.json()
  assert.equal(result.status, 0)
  assert.equal(result.collect_status, 'pending')
  assert.equal(result.money, '10.20')
  assert.equal(result.currency, 'CNY')
  assert.equal(result.token_amount, '1.457143')
  assert.equal(result.token_symbol, 'USDT')
  assert.equal(result.cny_per_token, '7.00')
  assert.deepEqual(await (await f.post('/api.php', f.lookup)).json(), result)
  const nested = []
  f.confirm = async url => {
    const reply = await f.query({ ...f.lookup, out_trade_no: url.searchParams.get('out_trade_no') })
    const data = await reply.json()
    nested.push(data)
    return reply.status === 200 && data.status === 1 && data.trade_no === url.searchParams.get('trade_no') &&
      data.money === url.searchParams.get('money')
  }
  f.result = settled
  const paid = await (await f.query()).json()
  assert.equal(paid.status, 1)
  assert.equal(paid.code, 1)
  assert.equal(paid.trade_no, order.trade_no)
  assert.equal(paid.out_trade_no, orderID)
  assert.equal(paid.notification, 'acknowledged')
  assert.deepEqual(nested, [{ ...paid, notification: 'pending' }])
  assert.deepEqual(await (await f.query()).json(), paid)
  assert.equal(f.notices.length, 1)
  const [notice] = f.notices
  assert.equal(notice.origin + notice.pathname, f.cfg.notify)
  assert.deepEqual(Object.fromEntries(notice.searchParams), signed({
    pid: f.cfg.pid, type: 'usdt', trade_no: order.trade_no, out_trade_no: orderID,
    name: f.order.name, money: '10.20', trade_status: 'TRADE_SUCCESS'
  }))
  assert.equal(JSON.stringify(paid).includes(f.token), false)
  assert.equal(JSON.stringify(paid).includes(f.cfg.key), false)
  const done = await f.page(order.payurl)
  assert.ok(done.includes('href="' + f.order.return_url.replaceAll('&', '&amp;') + '"'))
  assert.doesNotMatch(done, /TRADE_SUCCESS|sign_type=/)
})

test('Sub2API popup returns the exact tokenless result URL only after payment and retries failed notifications', async t => {
  const f = await fixture(t, { EPAY_SCAN_INTERVAL: '7', EPAY_ASSET: 'USDC' })
  const fields = signed({ ...f.order, return_url: returnURL() })
  const popup = await fetch(f.base + '/submit.php?' + encode(fields), { redirect: 'manual' })
  assert.equal(popup.status, 303)
  const payurl = popup.headers.get('location')
  const api = await (await f.submit({ return_url: returnURL() })).json()
  assert.equal(api.payurl, payurl)
  assert.equal(f.issued.length, 1)
  assert.match(await f.page(payurl), /1\.457143 USDC/)
  f.result = settled
  f.now += 30000
  f.confirm = () => false
  await f.app.tick()
  const paid = await (await f.query()).json()
  assert.equal(paid.status, 1)
  assert.equal(paid.notification, 'pending')
  assert.equal(paid.trade_no, api.trade_no)
  assert.equal(paid.token_symbol, 'USDC')
  assert.ok((await f.page(payurl)).includes('href="' + returnURL().replaceAll('&', '&amp;') + '"'))
  f.confirm = () => true
  f.now += 15000
  await f.app.tick()
  assert.equal((await (await f.query()).json()).notification, 'acknowledged')
  assert.equal(f.notices.length, 2)
  assert.equal(f.notices[0].href, f.notices[1].href)
})

test('Sub2API freezes a quote before issuance, across failed attempts, restarts and rate changes', async t => {
  const f = await fixture(t)
  f.fail = true
  assert.equal((await f.submit()).status, 503)
  assert.equal((await (await f.query()).json()).collect_status, 'creating')
  await f.app.close()
  await f.start({ EPAY_CNY_PER_TOKEN: '5.1' })
  f.fail = false
  assert.equal((await f.submit({ money: '10.21' })).status, 400)
  const [first, second] = await Promise.all([f.submit(), f.submit()])
  const order = await first.json()
  assert.deepEqual(await second.json(), order)
  assert.equal(f.issued.length, 2)
  assert.deepEqual(f.issued[0], f.issued[1])
  assert.equal(f.issued[1].amount, '1.457143')
  assert.equal((await (await f.query()).json()).cny_per_token, '7.00')
  assert.match(await f.page(order.payurl), /1 USDT = 7\.00 CNY/)
  const other = await f.submit({ out_trade_no: otherID, return_url: f.cfg.back })
  assert.equal(other.status, 200)
  assert.equal(f.issued[2].amount, '2.000000')
  await f.app.close()
  await f.start({ EPAY_CNY_PER_TOKEN: '9' })
  assert.deepEqual(await (await f.submit()).json(), order)
  f.result = settled
  const paid = await (await f.query()).json()
  assert.equal(paid.money, '10.20')
  assert.equal(paid.status, 1)
  assert.equal(paid.cny_per_token, '7.00')
  assert.equal(f.checks.at(-1).amount, '1.457143')
  assert.equal(f.notices[0].searchParams.get('money'), '10.20')
  assert.equal(f.issued.length, 3)
})

test('only two complete, unique, identical copies of the key-based order lookup are accepted', async t => {
  const f = await fixture(t, { EPAY_ALLOW_GET_KEY: '1' })
  const { trade_no } = await (await f.submit()).json()
  const p = f.lookup
  const reject = async (query, body, contentType) => {
    const res = await f.post('/api.php?' + encode(query), body, contentType)
    assert.equal(res.status, 400)
    const data = await res.json()
    assert.equal(data.code, -1)
    assert.deepEqual(Object.keys(data), ['code', 'msg'])
    assert.equal(data.msg.includes(f.cfg.key), false)
  }
  for (const key of Object.keys(p)) {
    const changed = { ...p, [key]: p[key] + 'x' }
    const missing = { ...p }
    delete missing[key]
    const duplicate = [...Object.entries(p), [key, p[key]]]
    for (const bad of [changed, missing, duplicate]) {
      await reject(p, bad)
      await reject(bad, p)
    }
    await reject(duplicate, duplicate)
  }
  const signedQuery = signed({ act: 'order', pid: p.pid, out_trade_no: orderID })
  for (const bad of [
    { ...p, act: 'refund' }, { ...p, key: 'wrong' }, { ...p, key: '' }, { ...p, pid: '123' },
    { ...p, trade_no }, { ...p, sign: '' }, { ...p, extra: '1' }, { ...p, extra: '' }, signedQuery,
    { act: 'order', pid: p.pid, key: p.key, trade_no }
  ]) await reject(bad, bad)
  await reject({ act: 'order' }, { pid: p.pid, key: p.key, out_trade_no: orderID })
  await reject(p, {})
  await reject(p, p, 'text/plain')
  await reject(p, { ...p, key: 'x'.repeat(8193) })
  assert.equal((await fetch(f.base + '/api.php?' + encode(p))).status, 400)
  assert.equal(f.checks.length, 0)
  assert.equal(f.notices.length, 0)
  const missing = await f.query({ ...p, out_trade_no: otherID })
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).collect_status, 'not_found')
  assert.equal((await fetch(f.base + '/api.php?' + encode(signedQuery))).status, 200)
  const reordered = await f.post('/api.php?' + new URLSearchParams(p), p)
  assert.equal(reordered.status, 200)
})

test('Sub2API enforces fixed endpoints, a bound result query, valid signature, client and asset before issuance', async t => {
  const f = await fixture(t)
  const back = f.cfg.back
  const result = returnURL()
  for (const return_url of [
    '', back + '/', back + '?status=success', result.replace('sub2.example.org', 'elsewhere.example.org'),
    result.replace('/payment/result', '/payment/other'), result.replace('/payment/', '/else/../payment/'),
    result.replace('https:', 'http:'), result.replace('https://', 'https://name@'), result.replace('31&', '0&'),
    result.replace('31&', '9223372036854775808&'), result.replace('success', 'failed'), result + '#part',
    result + '&status=success', result + '&trade_status=TRADE_SUCCESS', result + '&', returnURL(otherID),
    result.replace('&', '%26'), returnURL(orderID, 'malformed'), returnURL(orderID, 'a.' + 'z'.repeat(42)),
    result.replace('&out_trade_no', '&order_id=31&out_trade_no'), f.order.return_url + '&pid=1099'
  ]) assert.equal((await f.submit({ return_url })).status, 400)
  for (const fields of [
    { notify_url: f.cfg.notify + '?x=1' }, { notify_url: 'https://elsewhere.example.org/api/v1/payment/webhook/easypay' },
    { out_trade_no: 'not-a-sub2-order', return_url: back }, { clientip: '' }, { clientip: 'not-an-ip' },
    { type: 'alipay' }, { type: 'wxpay' }, { type: 'usdc' }, { type: 'usdsp' }, { cid: '2' },
    { money: '0.00' }, { money: '7' }, { money: '0007.00' }, { money: '7.123' },
    { money: '-1.00' }, { money: '1e5' }, { name: 'x&money=1' }, { name: '测'.repeat(43) },
    { device: 'pc' }, { param: 'x' }, { collect_until: '1800000000' }
  ]) assert.equal((await f.submit(fields)).status, 400)
  const valid = signed({ ...f.order, clientip: '192.0.2.1' })
  for (const bad of [{ ...valid, money: '1.00' }, { ...valid, sign_type: 'RSA' }, { ...valid, sign: '' },
    { ...valid, return_url: result }, [...Object.entries(valid), ['return_url', f.order.return_url]]]) {
    assert.equal((await f.post('/mapi.php', bad)).status, 400)
  }
  assert.equal((await f.post('/mapi.php?' + encode(valid), valid)).status, 400)
  const popup = signed(f.order)
  assert.equal((await f.post('/submit.php?' + encode(popup), popup)).status, 400)
  assert.equal(f.issued.length, 0)
})

test('Sub2API requires a usable merchant quote, correct asset, endpoints and key at startup', () => {
  for (const bad of [undefined, '', '0', '0.000000', '-1', '01', ' 7', '1e2', '1000000000000', '1.1234567']) {
    assert.throws(() => configuration({ ...env, EPAY_CNY_PER_TOKEN: bad }), /EPAY_CNY_PER_TOKEN/)
  }
  for (const invalid of [
    { EPAY_ASSET: 'BNB' }, { EPAY_KEY: env.EPAY_KEY + '&' }, { EPAY_CHECKOUT_URL: env.EPAY_NOTIFY_URL },
    { EPAY_NOTIFY_URL: env.EPAY_NOTIFY_URL + '/' }, { EPAY_RETURN_URL: env.EPAY_RETURN_URL + '?order_id=1' },
    { EPAY_RETURN_URL: 'https://sub2.example.org/return' }
  ]) assert.throws(() => configuration({ ...env, ...invalid }))
  for (const [money, rate, amount] of [
    ['14.00', '7', '2.000000'], ['0.01', '7.0', '0.001429'], ['100.00', '7.123456', '14.038130'],
    ['999999999999.99', '0.000001', '999999999999990000.000000'], ['0.01', '999999999999.999999', '0.000001']
  ]) {
    const cfg = configuration({ ...env, EPAY_CNY_PER_TOKEN: rate })
    assert.equal(sub2Quote(money, cfg).token_amount, amount)
  }
})

test('Sub2API testnet confirmation never sends, returns or reports merchant success', async t => {
  const f = await fixture(t, { EPAY_NETWORK: 'sp-testnet', EPAY_ASSET: 'USDSP' })
  const { payurl } = await (await f.submit()).json()
  f.result = settled
  const paid = await (await f.query()).json()
  assert.equal(paid.token_symbol, 'USDSP')
  assert.equal(paid.token_amount, '1.457143')
  assert.equal(paid.collect_status, 'test_paid')
  assert.equal(paid.status, 0)
  assert.equal(paid.notification, 'none')
  await f.app.tick()
  const page = await f.page(payurl)
  assert.match(page, /Test payment confirmed/)
  assert.doesNotMatch(page, /TRADE_SUCCESS|resume_token|Return to store/)
  assert.equal(f.notices.length, 0)
})

test('general EPay and New API still reject mirrored queries and multi-field return URLs', async t => {
  for (const mode of ['epay', 'new-api']) {
    const f = await fixture(t, { EPAY_MODE: mode, EPAY_NOTIFY_URL: 'https://sub2.example.org/api/user/epay/notify' })
    assert.equal((await f.query()).status, 400)
    assert.equal((await f.submit()).status, 400)
    assert.equal(f.issued.length, 0)
    if (mode === 'epay') {
      const response = await f.submit({ return_url: f.cfg.back })
      const { payurl } = await response.json()
      assert.equal(f.issued[0].amount, '10.20')
      assert.match(await f.page(payurl), /10\.20 USDT/)
      const legacy = await (await f.post('/api.php', f.lookup)).json()
      assert.equal(legacy.currency, 'USDT')
      assert.equal(legacy.cny_per_token, undefined)
      assert.equal((await f.query()).status, 400)
    }
  }
})
