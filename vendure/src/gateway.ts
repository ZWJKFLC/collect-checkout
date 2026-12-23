import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

type Fields = Record<string, string>

export interface Terms {
    out_trade_no: string
    money: string
    name: string
    type: string
    pid: string
}

export class CollectValidation extends Error {}

export function ensure(value: unknown): asserts value {
    if (!value) throw new CollectValidation('Collect validation failed')
}

function endpoint(value: string) {
    const url = new URL(value)
    ensure(url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        url.href === value && !/[?&#]/.test(value) && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) &&
        !/\.(localhost|local|internal)$/.test(url.hostname))
    return url
}

function signature(fields: Fields, key: string) {
    const payload = Object.keys(fields).sort()
        .filter(k => k !== 'sign' && k !== 'sign_type' && fields[k] !== '')
        .map(k => k + '=' + fields[k]).join('&')
    return createHash('md5').update(payload + key).digest('hex')
}

export function gateway(env: NodeJS.ProcessEnv = process.env) {
    const { EPAY_NETWORK: network, EPAY_ORIGIN: origin = '', EPAY_PID: pid = '',
        EPAY_KEY: key = '', EPAY_NOTIFY_URL: notify = '', EPAY_RETURN_URL: back = '' } = env
    ensure(network === 'bsc' || network === 'sp-testnet')
    ensure(endpoint(origin + '/').origin === origin && endpoint(notify).href !== endpoint(back).href)
    ensure(/^[1-9]\d{0,11}$/.test(pid) && /^[!-~]{32,128}$/.test(key))
    const type = network === 'bsc' ? 'usdt' : 'usdsp'
    const currency = type.toUpperCase()

    async function post(path: string, fields: Fields) {
        const body = new URLSearchParams({ ...fields, sign_type: 'MD5', sign: signature(fields, key) })
        const response = await fetch(origin + path, {
            method: 'POST', body, redirect: 'error',
            signal: AbortSignal.timeout(path === '/api.php' ? 4500 : 30000)
        })
        const data = await response.json() as Record<string, unknown>
        if (response.status === 400 && path === '/api.php' && !fields.trade_no && data.code === -1 &&
            data.collect_status === 'not_found' && data.pid === Number(pid) && data.out_trade_no === fields.out_trade_no) {
            return undefined
        }
        ensure(response.ok && data.code === 1)
        return data
    }

    function terms(code: string, cents: number, attempt = 0): Terms {
        ensure(typeof code === 'string' && code.length && Number.isSafeInteger(cents) &&
            cents > 0 && cents <= 99999999999999 && Number.isSafeInteger(attempt) && attempt >= 0)
        const key = attempt === 0 ? code : JSON.stringify(['retry', code, attempt])
        return {
            out_trade_no: 'vd-' + createHash('sha256').update(key).digest('hex').slice(0, 40),
            name: 'Vendure ' + currency + ' checkout',
            money: Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0'),
            pid, type
        }
    }

    async function lookup(expected: Terms, trade?: string) {
        const fields: Fields = { act: 'order', pid, out_trade_no: expected.out_trade_no }
        if (trade !== undefined) {
            ensure(/^[0-9a-f]{32}$/.test(trade))
            fields.trade_no = trade
        }
        const data = await post('/api.php', fields)
        if (!data && trade === undefined) return
        ensure(data && typeof data.trade_no === 'string' && /^[a-f0-9]{32}$/.test(data.trade_no) &&
            (trade === undefined || data.trade_no === trade) && data.out_trade_no === expected.out_trade_no &&
            data.pid === Number(pid) && data.name === expected.name && data.money === expected.money &&
            data.type === type && data.currency === currency && data.network === network && data.param === '')
        return data
    }

    async function query(expected: Terms, trade: string) {
        const data = await lookup(expected, trade)
        ensure(data)
        return data
    }

    async function create(expected: Terms, clientip: string, recovered?: string) {
        ensure(isIP(clientip))
        const data = await post('/mapi.php', { ...expected, clientip, notify_url: notify, return_url: back })
        ensure(data && typeof data.trade_no === 'string' && /^[0-9a-f]{32}$/.test(data.trade_no) &&
            (!recovered || recovered === data.trade_no))
        ensure(typeof data.payurl === 'string' && data.payurl.startsWith(origin + '/pay/') &&
            /^[0-9a-f]{32}$/.test(data.payurl.slice(origin.length + 5)))
        const invoice = await query(expected, data.trade_no)
        ensure(invoice.status === 0 && invoice.collect_status === 'pending')
        return { trade: data.trade_no, url: data.payurl }
    }

    function validate(entries: Iterable<[string, unknown]>, checkout: boolean) {
        const fields: Fields = Object.create(null)
        const allowed = ['pid','trade_no','out_trade_no','type','money','trade_status','sign','sign_type']
        if (!checkout) allowed.push('name')
        for (const [k, v] of entries) {
            ensure(allowed.includes(k) && !(k in fields) && typeof v === 'string' && v && !/[&\x00-\x1f\x7f\ufffd]/.test(v))
            fields[k] = v
        }
        ensure(Object.keys(fields).length === allowed.length && fields.pid === pid && fields.type === type &&
            fields.trade_status === (checkout ? 'CHECKOUT' : 'TRADE_SUCCESS') && fields.sign_type === 'MD5' &&
            /^[0-9a-f]{32}$/.test(fields.trade_no) && /^vd-[0-9a-f]{40}$/.test(fields.out_trade_no) &&
            /^[0-9a-f]{32}$/.test(fields.sign) &&
            timingSafeEqual(Buffer.from(fields.sign), Buffer.from(signature(fields, key))))
        return fields
    }

    function verify(raw: string) {
        ensure(network === 'bsc' && raw.length <= 8192)
        return validate(new URLSearchParams(raw), false)
    }

    function verifyCheckout(body: unknown) {
        ensure(body && typeof body === 'object' && !Array.isArray(body))
        return validate(Object.entries(body), true)
    }

    return { network, currency, origin, terms, create, verify, verifyCheckout, lookup, query }
}

export type Gateway = ReturnType<typeof gateway>
