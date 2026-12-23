process.env.VENDURE_DISABLE_TELEMETRY = 'true'
const test = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes, createHash } = require('node:crypto')
const {
    bootstrap, mergeConfig, PaymentMethodService, RequestContextService, Order, OrderService,
    TransactionalConnection, PaymentStateTransitionEvent, EventBus, PaymentMethod
} = require('@vendure/core')
const { testConfig } = require('@vendure/testing')
const { StapleportCollectPlugin } = require('../dist')

const store = 'http://127.0.0.1:17362/stapleport-collect'
const origin = 'https://gateway.example.org'
const secret = randomBytes(32).toString('hex')
const env = {
    EPAY_NETWORK: 'bsc', EPAY_KEY: secret, EPAY_PID: '46789', EPAY_ORIGIN: origin,
    EPAY_NOTIFY_URL: 'https://store.example.org/stapleport-collect/notify',
    EPAY_RETURN_URL: 'https://store.example.org/stapleport-collect/return'
}
const sign = fields => createHash('md5').update(Object.keys(fields).sort().filter(k => !['sign','sign_type'].includes(k))
    .map(k => k + '=' + fields[k]).join('&') + secret).digest('hex')
let responses
let invoice
let paid = false
let change = {}
let fxCalls = 0
let calls = 0
const rawFetch = global.fetch
const epay = process.env.COLLECT_EPAY_DIR

async function gatewayFetch(url, init) {
    if (!url.startsWith(origin)) throw new Error('Unexpected network request')
    if (url === origin + '/fx/eur') {
        assert.equal(init.method, 'GET')
        assert.equal(init.redirect, 'error')
        fxCalls++
        return Response.json({ currency: 'EUR', usd: '1.1723', date: new Date().toISOString().slice(0, 10) })
    }
    calls++
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    const p = Object.fromEntries(init.body)
    assert.equal(p.sign, sign(p))
    assert.equal(p.key, undefined)
    let data
    if (url === origin + '/mapi.php') {
        assert.equal(p.money, '14.13')
        assert.equal(p.type, 'usdt')
        assert.equal(p.notify_url, env.EPAY_NOTIFY_URL)
        assert.equal(p.return_url, env.EPAY_RETURN_URL)
        data = epay ? await (await rawFetch('http://127.0.0.1:17363/mapi.php', init)).json() :
            { code: 1, trade_no: '7'.repeat(32), payurl: origin + '/pay/' + '3'.repeat(32) }
        invoice = { trade_no: data.trade_no, pid: p.pid, type: p.type, name: p.name,
            out_trade_no: p.out_trade_no, money: p.money, trade_status: 'TRADE_SUCCESS', sign_type: 'MD5' }
    } else {
        assert.equal(url, origin + '/api.php')
        assert.equal(p.trade_no, invoice.trade_no)
        assert.equal(p.out_trade_no, invoice.out_trade_no)
        data = epay ? await (await rawFetch('http://127.0.0.1:17363/api.php', init)).json() :
            { ...invoice, pid: Number(invoice.pid), code: 1, currency: 'USDT', network: 'bsc',
                param: '', status: Number(paid), collect_status: paid ? 'paid' : 'pending' }
    }
    return Response.json({ ...data, ...change })
}

async function startGateway(t) {
    const { gateway } = await import(epay + '/gateway.js')
    const { configuration } = await import(epay + '/protocol.js')
    const cfg = configuration({ ...env, EPAY_CHECKOUT_URL: env.EPAY_NOTIFY_URL,
        EPAY_DB: '/unused', EPAY_TREASURY: '0x' + 'a'.repeat(40) })
    cfg.database = ':memory:'
    const server = gateway(cfg, {
        async createOrder({ channel, amount }) {
            return { ...cfg.market, channel, amount, id: 'test', address: '0x' + 'b'.repeat(40),
                expiresAt: Date.now() + 600000, network: 'bsc', symbol: 'USDT', treasury: cfg.treasury }
        },
        async checkOrder() {
            return { status: 'paid', paid: true, paymentObserved: true }
        }
    }, {
        async preflight(url, body) {
            assert.equal(url.href, env.EPAY_NOTIFY_URL)
            const response = await rawFetch(store + '/notify', { method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Collect-Checkout': '1' }, body })
            return response.text()
        },
        async deliver(url) {
            assert.equal(url.searchParams.get('sign'), sign(invoice))
            responses = await Promise.all(Array.from({ length: 3 }, () =>
                rawFetch(store + '/notify' + url.search).then(res => res.text())))
            return true
        }
    })
    t.after(() => server.close())
    await new Promise(resolve => server.server.listen(17363, '127.0.0.1', resolve))
    return server
}

test('Vendure EUR checkout, validation, settlement and replay', async t => {
    Object.assign(process.env, env)
    const server = epay && await startGateway(t)
    global.fetch = gatewayFetch
    const config = mergeConfig(testConfig, {
        apiOptions: { port: 17362, hostname: '127.0.0.1' },
        dbConnectionOptions: { synchronize: true },
        plugins: [StapleportCollectPlugin]
    })
    const app = await bootstrap(config, { nestApplicationOptions: { abortOnError: false } })
    t.after(async () => { global.fetch = rawFetch; await app.close() })
    const context = await app.get(RequestContextService).create({
        apiType: 'shop', req: { ip: '127.0.0.1' }, currencyCode: 'USD'
    })
    const code = 'stapleport-collect'
    await app.get(PaymentMethodService).create(context, {
        code, enabled: true, translations: [{ languageCode: 'en', name: 'USDT on BSC', description: '' }],
        handler: { code, arguments: [] }, checker: { code: 'stapleport-usd-eur', arguments: [] }
    })
    const connection = app.get(TransactionalConnection)
    const orders = app.get(OrderService)
    const repository = connection.getRepository(context, Order)
    const order = await orders.create(context)
    const id = order.id
    await repository.update(id, { state: 'ArrangingPayment', currencyCode: 'EUR', subTotalWithTax: 1205, subTotal: 1205 })
    const create = () => connection.withTransaction(context, tx =>
        orders.addPaymentToOrder(tx, id, { method: code, metadata: { state: 'Settled', amount: 1 } }))
    const payments = () => orders.getOrderPayments(context, id)
    const get = () => repository.findOneByOrFail({ id })
    let settlements = 0
    const events = app.get(EventBus).ofType(PaymentStateTransitionEvent).subscribe(event => {
        if (event.toState === 'Settled') settlements++
    })
    t.after(() => events.unsubscribe())
    await create()
    const [payment] = await payments()
    assert.equal(payment.state, 'CollectPending')
    assert.equal(fxCalls, 1)
    assert.equal(payment.amount, 1205)
    assert.equal(payment.metadata.public.price.currency, 'EUR')
    assert.equal(payment.metadata.public.price.cents, 1205)
    assert.equal(payment.metadata.public.price.usdCents, 1413)
    assert.equal(payment.metadata.public.amount, '14.13')
    assert.equal(payment.metadata.public.network, 'bsc')
    assert.equal((await get()).state, 'ArrangingPayment')
    assert.equal(calls, 2)
    await assert.rejects(create)
    assert.equal((await payments()).length, 1)
    await assert.rejects(orders.settlePayment(context, payment.id))
    const query = new URLSearchParams({ ...invoice, sign: sign(invoice) }).toString()
    const checkout = { ...invoice, trade_status: 'CHECKOUT' }
    delete checkout.name
    const probe = async (params, suffix = '', header = '1') => {
        const body = new URLSearchParams({ ...params, sign: sign(params) }).toString() + suffix
        const result = await rawFetch(store + '/notify', { method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Collect-Checkout': header }, body })
        return result.text()
    }
    assert.equal(await probe(checkout), 'payable')
    const methods = connection.getRepository(context, PaymentMethod)
    await methods.update({ code }, { enabled: false })
    assert.equal(await probe(checkout), 'blocked')
    await methods.update({ code }, { enabled: true })
    assert.equal(await probe(invoice), 'fail')
    assert.equal(await probe(checkout, '', '0'), 'fail')
    assert.equal(await probe(checkout, '&pid=' + invoice.pid), 'fail')
    assert.equal(await probe({ ...checkout, money: '14.14' }), 'blocked')
    assert.equal(await probe({ ...checkout, trade_no: '9'.repeat(32) }), 'blocked')
    assert.equal(settlements, 0)
    const send = (q = query) => rawFetch(store + '/notify?' + q)
    assert.equal((await send(new URLSearchParams({ ...checkout, sign: sign(checkout) }))).status, 400)
    assert.equal((await rawFetch(store + '/return?' + query)).status, 200)
    assert.equal((await send(query + '&pid=' + invoice.pid)).status, 400)
    assert.equal((await send(query.replace('14.13', '0.01'))).status, 400)
    assert.equal(calls, 2)
    assert.equal((await send()).status, 400)
    assert.equal(calls, 3)
    for (change of [{ status: 1, collect_status: 'test_paid' }, { network: 'sp-testnet' },
        { currency: 'USDSP' }, { pid: 10000 }, { type: 'usdsp' }, { money: '14.130' }, { money: '12.05' },
        { trade_no: 'a'.repeat(32) }, { out_trade_no: 'bad' }]) {
        change = { status: 1, collect_status: 'paid', ...change }
        assert.equal((await send()).status, 400)
    }
    change = { status: 1, collect_status: 'paid' }
    await repository.update(id, { currencyCode: 'USD' })
    assert.equal(await probe(checkout), 'blocked')
    assert.equal((await send()).status, 400)
    await repository.update(id, { currencyCode: 'EUR', subTotalWithTax: 1206 })
    assert.equal(await probe(checkout), 'blocked')
    assert.equal((await send()).status, 400)
    await repository.update(id, { subTotalWithTax: 1205, state: 'Cancelled' })
    assert.equal(await probe(checkout), 'blocked')
    await repository.update(id, { state: 'ArrangingPayment' })
    assert.equal(await probe(checkout), 'payable')
    assert.equal((await payments())[0].state, 'CollectPending')
    change = {}
    paid = true
    if (server) {
        await server.tick()
        assert.deepEqual(responses, ['success', 'success', 'success'])
    }
    else assert.deepEqual(await Promise.all([send(),send(),send()].map(p => p.then(res => res.text()))),
        ['success', 'success', 'success'])
    assert.equal((await get()).state, 'PaymentSettled')
    assert.equal((await payments())[0].state, 'Settled')
    assert.equal(await probe(checkout), 'blocked')
    assert.equal(await (await send()).text(), 'success')
    assert.equal(settlements, 1)
    assert.equal(fxCalls, 1)
    await expiredRetry(context, connection, repository, orders)
})

async function expiredRetry(context, connection, repository, orders) {
    const { id } = await orders.create(context)
    await repository.update(id, { state: 'ArrangingPayment', currencyCode: 'EUR', subTotalWithTax: 1205, subTotal: 1205 })
    const add = retryExpired => connection.withTransaction(context, tx =>
        orders.addPaymentToOrder(tx, id, { method: 'stapleport-collect', metadata: { retryExpired } }))
    const attempts = new Map()
    let oldStatus = {}
    let rate = '1.1723'
    global.fetch = async (endpoint, init) => {
        if (endpoint === origin + '/fx/eur') {
            return Response.json({ currency: 'EUR', usd: rate, date: new Date().toISOString().slice(0, 10) })
        }
        const fields = Object.fromEntries(init.body)
        assert.equal(fields.sign, sign(fields))
        if (endpoint === origin + '/mapi.php') {
            const trade_no = (attempts.size + 1).toString().repeat(32)
            attempts.set(fields.out_trade_no, { ...fields, trade_no, pid: Number(fields.pid),
                currency: 'USDT', network: 'bsc', param: '', status: 0, collect_status: 'pending' })
            return Response.json({ code: 1, trade_no, payurl: origin + '/pay/' + trade_no })
        }
        assert.equal(endpoint, origin + '/api.php')
        const invoice = attempts.get(fields.out_trade_no)
        assert.equal(fields.trade_no, invoice.trade_no)
        return Response.json({ code: 1, ...invoice, ...(invoice.trade_no === '1'.repeat(32) ? oldStatus : {}) })
    }
    await add(false)
    const payments = () => orders.getOrderPayments(context, id)
    assert.equal((await payments())[0].metadata.terms.money, '14.13')
    for (oldStatus of [{}, { collect_status: 'confirming' }, { collect_status: 'expired' },
        { collect_status: 'paid', status: 1, collect_retryable: true },
        { collect_status: 'expired', collect_retryable: 'true' },
        { collect_status: 'expired', collect_retryable: true, money: '0.01' }]) {
        await assert.rejects(add(true))
        assert.equal((await payments())[0].state, 'CollectPending')
        assert.equal(attempts.size, 1)
    }
    oldStatus = { collect_status: 'expired', collect_retryable: true }
    rate = '1.2'
    await assert.rejects(add(false))
    await add(true)
    const all = await payments()
    assert.equal(all.length, 2)
    const old = all.find(p => p.state === 'Cancelled')
    const active = all.find(p => p.state === 'CollectPending')
    assert.equal(old.metadata.terms.money, '14.13')
    assert.equal(active.metadata.terms.money, '14.46')
    assert.notEqual(old.metadata.terms.out_trade_no, active.metadata.terms.out_trade_no)
    assert.equal(attempts.size, 2)
    await assert.rejects(add(true))
    assert.equal((await payments()).length, 2)
    assert.equal((await repository.findOneByOrFail({ id })).state, 'ArrangingPayment')
}
