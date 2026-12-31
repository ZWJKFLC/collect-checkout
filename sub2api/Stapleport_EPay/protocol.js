import { resolveMarket } from '../Stapleport_Collect_SDK/rpc.js'
import { defaultApiBase } from '../Stapleport_Collect_SDK/transport.js'
import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { mirroredOrder, validRate, validSub2Order } from './sub2api.js'

export class InputError extends Error {}

export function requireInput(value, message = 'Invalid request') {
  if (!value) throw new InputError(message)
}

export function sign(params, key) {
  const text = Object.keys(params).sort()
    .filter(k => k !== 'sign' && k !== 'sign_type' && params[k] !== '')
    .map(k => k + '=' + params[k]).join('&')
  return createHash('md5').update(text + key, 'utf8').digest('hex')
}

function equal(a, b) {
  const left = Buffer.from(a || '')
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function signed(p, cfg) {
  return (!p.sign_type || p.sign_type === 'MD5') && equal(p.sign, sign(p, cfg.key))
}

function endpoint(value) {
  requireInput(URL.canParse(value), 'Invalid merchant HTTPS URL')
  const url = new URL(value)
  requireInput(url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    !url.search && !url.hash && url.href === value && !url.pathname.includes('&') &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) && !/\.(localhost|local|internal)$/.test(url.hostname),
    'Expected a fixed canonical HTTPS URL without credentials, query or fragment')
  return url
}

function version(revision, fields) {
  return 'epay-v' + revision + '-' + createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16)
}

export function configVersion(cfg, mode = cfg.collectMode) {
  const { chainId, decimals, hub, symbol, token } = cfg.market
  return version(2, {
    apiBase: mode === 'managed' ? defaultApiBase : '', chainId, decimals,
    gatewayUrl: mode === 'gateway' ? cfg.gatewayUrl || '' : '',
    hub, mode, network: cfg.network,
    rpcUrl: mode === 'managed' ? cfg.managedRpcUrl : mode === 'direct' ? cfg.rpcUrl || '' : '',
    symbol, token, treasury: cfg.treasury.toLowerCase()
  })
}

export function matchesConfig(cfg, mode, reference) {
  if (!['direct', 'gateway', 'managed'].includes(mode)) return false
  if (typeof reference !== 'string' || !reference || reference === 'legacy') return true
  if (reference === configVersion(cfg, mode)) return true
  return reference === version(1, [cfg.network, cfg.market.chainId, cfg.market.hub, cfg.market.token,
    cfg.market.decimals, cfg.market.symbol, cfg.treasury, cfg.type, mode])
}

export function verificationFor(mode) {
  return mode === 'direct' ? 'direct-rpc' : mode === 'gateway' ? 'gateway-rpc' : 'managed-api'
}

export function configuration(env) {
  const { EPAY_NETWORK: network = 'sp-testnet', EPAY_PID: pid, EPAY_KEY: key,
    EPAY_ORIGIN: origin, EPAY_TREASURY: treasury, EPAY_NOTIFY_URL: notify,
    EPAY_RETURN_URL: back, EPAY_DB: database } = env
  const market = resolveMarket({ network, asset: env.EPAY_ASSET, hub: env.EPAY_HUB })
  requireInput(/^0x[0-9a-f]{40}$/i.test(treasury || '') && !/^0x0{40}$/i.test(treasury), 'Invalid EPAY_TREASURY')
  requireInput(database?.startsWith('/'), 'EPAY_DB must be an absolute path')
  requireInput(endpoint(origin + '/').origin === origin, 'Invalid EPAY_ORIGIN')
  const mode = env.EPAY_MODE || 'epay'
  requireInput(['epay', 'new-api', 'one-api', 'sub2api'].includes(mode), 'Invalid EPAY_MODE')
  const collectMode = env.EPAY_COLLECT_MODE || 'managed'
  requireInput(['managed', 'direct', 'gateway'].includes(collectMode), 'Invalid EPAY_COLLECT_MODE')
  if (collectMode === 'direct') requireInput(env.EPAY_RPC_URL, 'EPAY_RPC_URL is required in direct mode')
  if (collectMode === 'gateway') requireInput(env.EPAY_GATEWAY_URL, 'EPAY_GATEWAY_URL is required in gateway mode')
  const collection = env.EPAY_COLLECTION || (collectMode === 'managed' ? 'delegated' : 'manual')
  requireInput(['manual', 'self-hosted', 'delegated'].includes(collection), 'Invalid EPAY_COLLECTION')
  if (collectMode === 'managed') requireInput(collection === 'delegated', 'managed mode requires delegated collection')
  else requireInput(collection !== 'delegated', 'direct and gateway modes require manual or self-hosted collection')
  const channelSecret = String(env.EPAY_CHANNEL_SECRET ?? '').trim()
  if (collection === 'self-hosted') {
    requireInput(/^[a-zA-Z0-9_-]{1,32}$/.test(channelSecret), 'EPAY_CHANNEL_SECRET is required for self-hosted collection')
    requireInput(/^[a-zA-Z0-9_-]{4,40}$/.test(channelSecret + '-000001'), 'Invalid EPAY_CHANNEL_SECRET length')
  }
  const interval = env.EPAY_SCAN_INTERVAL ?? '7'
  requireInput(/^\d+$/.test(interval) && Number(interval) <= 2147483, 'Invalid EPAY_SCAN_INTERVAL')
  const scanInterval = Number(interval)
  const base = { network, market, origin, treasury, database, mode,
    live: network !== 'sp-testnet', type: market.symbol.toLowerCase(), collectMode,
    collection, channelSecret, scanInterval,
    rpcUrl: env.EPAY_RPC_URL, gatewayUrl: env.EPAY_GATEWAY_URL,
    managedRpcUrl: env.EPAY_MANAGED_RPC_URL ?? (collectMode === 'managed' ? env.EPAY_RPC_URL : undefined) ?? market.rpc }
  base.configVersion = configVersion(base)
  if (mode === 'one-api') {
    const { ONE_API_PRICE: price, ONE_API_QUOTA: quota, ONE_API_ORIGIN: store } = env
    requireInput(endpoint(store + '/').origin === store && store !== origin, 'Invalid ONE_API_ORIGIN')
    requireInput(/^(0|[1-9]\d{0,11})\.\d{2}$/.test(price || '') && price !== '0.00', 'Invalid ONE_API_PRICE')
    requireInput(/^[1-9]\d{0,14}$/.test(quota || ''), 'Invalid ONE_API_QUOTA')
    return { ...base, price, quota, back: store + '/topup' }
  }
  requireInput(/^[1-9]\d{0,11}$/.test(pid || '') && /^[!-~]{32,128}$/.test(key || ''), 'Invalid EPAY_PID or EPAY_KEY')
  endpoint(notify)
  endpoint(back)
  const checkout = env.EPAY_CHECKOUT_URL
  if (checkout !== undefined) {
    endpoint(checkout)
    requireInput(checkout !== back, 'Use a separate checkout endpoint')
  }
  requireInput(notify !== back, 'Use separate notification and return endpoints')
  if (mode === 'new-api') requireInput(new URL(notify).pathname === '/api/user/epay/notify', 'Invalid New API callback')
  if (mode === 'sub2api') {
    requireInput(!key.includes('&'), 'Invalid EPAY_KEY for Sub2API')
    requireInput(base.live ? ['USDT', 'USDC'].includes(market.symbol) : market.symbol === 'USDSP', 'Invalid Sub2API asset')
    requireInput(new URL(notify).pathname === '/api/v1/payment/webhook/easypay' &&
      new URL(back).pathname === '/payment/result' && !checkout, 'Invalid Sub2API endpoints')
    requireInput(validRate(env.EPAY_CNY_PER_TOKEN), 'Invalid EPAY_CNY_PER_TOKEN')
    return { ...base, pid, key, notify, back, cnyPerToken: env.EPAY_CNY_PER_TOKEN, allowGetKey: false }
  }
  return { ...base, pid, key, notify, back,
    checkout, allowGetKey: env.EPAY_ALLOW_GET_KEY === '1' }
}

export async function fields(req, url, mode) {
  const sub2 = mode === 'sub2api'
  const sub2Submit = sub2 && (url.pathname === '/submit.php' || url.pathname === '/mapi.php')
  let params = url.searchParams
  if (req.method === 'POST') {
    requireInput(!url.search || (sub2 && url.pathname === '/api.php'))
    requireInput(/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || ''))
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      requireInput(length <= 8192)
      chunks.push(chunk)
    }
    params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
    if (url.search) requireInput(mirroredOrder(url.searchParams, params))
  }
  const p = Object.create(null)
  for (const [k, v] of params) {
    requireInput(/^[a-z_]{1,32}$/.test(k) && !(k in p) && !/[\u0000-\u001f\u007f\ufffd]/.test(v))
    requireInput(!v.includes('&') || (sub2Submit && k === 'return_url'))
    p[k] = v
  }
  return p
}

export function submission(p, cfg, api) {
  requireInput(p.pid === cfg.pid && signed(p, cfg), 'Authentication failed')
  if (cfg.mode === 'new-api') {
    requireInput(!api && /^USR[1-9]\d*NO[a-zA-Z0-9]+$/.test(p.out_trade_no || '') &&
      /^TUC[1-9]\d*$/.test(p.name || '') && p.device === 'pc' && /^\d+\.\d{2}$/.test(p.money || ''), 'Invalid New API top-up')
  }
  const allowed = 'pid type out_trade_no name money notify_url return_url clientip device param sitename collect_until sign sign_type'.split(' ')
  requireInput(Object.keys(p).every(k => allowed.includes(k)))
  requireInput(p.type === cfg.type, 'Expected token payment type ' + cfg.type)
  requireInput(p.notify_url === cfg.notify, 'Endpoint mismatch')
  if (cfg.mode === 'sub2api') requireInput(validSub2Order(p, cfg, api), 'Invalid Sub2API order')
  else requireInput(p.return_url === cfg.back || (api && !p.return_url), 'Endpoint mismatch')
  requireInput(/^[a-zA-Z0-9_.-]{1,64}$/.test(p.out_trade_no || ''))
  requireInput(!api || isIP(p.clientip || ''))
  requireInput(p.name?.trim() && Buffer.byteLength(p.name) <= 127 && Buffer.byteLength(p.param || '') <= 256)
  requireInput(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(p.money || '') && /[1-9]/.test(p.money), 'Invalid token amount')
  if ('collect_until' in p) requireInput(/^[1-9][0-9]{0,10}$/.test(p.collect_until), 'Invalid payment deadline')
  const [whole, part = ''] = p.money.split('.')
  return { out_trade_no: p.out_trade_no, name: p.name, money: whole + '.' + part.padEnd(2, '0'),
    param: p.param || '', redirect: Boolean(p.return_url),
    ...(cfg.mode === 'sub2api' ? { return_query: p.return_url.slice(cfg.back.length) } : {}),
    ...('collect_until' in p ? { collect_until: Number(p.collect_until) } : {}) }
}

export function deadline(order, invoice) {
  return Math.min(invoice.expiresAt, (order.collect_until ?? Infinity) * 1000)
}

export function authenticateQuery(p, cfg, method) {
  requireInput(p.act === 'order' && p.pid === cfg.pid && (p.trade_no || p.out_trade_no))
  requireInput(Object.keys(p).every(k => ['act','pid','trade_no','out_trade_no','key','sign','sign_type'].includes(k)))
  requireInput(p.key ? (method === 'POST' || cfg.allowGetKey) && equal(p.key, cfg.key) : signed(p, cfg),
    'Authentication failed')
}

export function callback(row, cfg, redirect = false) {
  requireInput(cfg.live && row.state === 'paid')
  if (redirect && cfg.mode === 'new-api') return new URL(cfg.back)
  const { out_trade_no, name, money, param, return_query } = JSON.parse(row.order_data)
  if (redirect && cfg.mode === 'sub2api') {
    const url = new URL(cfg.back)
    url.search = return_query
    return url
  }
  const p = { pid: cfg.pid, trade_no: row.trade_no, out_trade_no, type: cfg.type,
    name, money, trade_status: 'TRADE_SUCCESS' }
  if (param) p.param = param
  const url = new URL(redirect ? cfg.back : cfg.notify)
  url.search = new URLSearchParams({ ...p, sign: sign(p, cfg.key), sign_type: 'MD5' })
  return url
}

export function checkoutForm(row, cfg) {
  const { out_trade_no, money } = JSON.parse(row.order_data)
  const params = { pid: cfg.pid, trade_no: row.trade_no, out_trade_no, type: cfg.type, money, trade_status: 'CHECKOUT' }
  return new URLSearchParams({ ...params, sign: sign(params, cfg.key), sign_type: 'MD5' })
}
