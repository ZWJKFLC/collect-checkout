import pkg from './package.json' with { type: 'json' }

export const defaultApiBase = 'https://api.stapleport.com/v1/'
const userAgent = 'Stapleport-Collect-Node/' + pkg.version

export class CollectError extends Error {
  constructor(message, status, retryAfter) {
    super(message)
    this.name = 'CollectError'
    this.status = status
    this.retryAfter = retryAfter
  }
}

export function ensure(condition, message) {
  if (!condition) throw new CollectError(message)
}

function delay(header, data) {
  const values = [data?.detail?.retry_after_sec]
  if (header) values.push(/^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000))
  const valid = values.filter(n => Number.isSafeInteger(n) && n >= 0)
  return valid.length ? Math.max(...valid) : undefined
}

function loopback(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

function parseApiBase(apiBase) {
  ensure(typeof apiBase === 'string' && URL.canParse(apiBase), 'Invalid API base')
  const url = new URL(apiBase)
  ensure((url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url.hostname))) &&
    !url.username && !url.password && !url.hash, 'Invalid API base')
  return url.href.endsWith('/') ? url.href : url.href + '/'
}

function parseRpc(endpoint, mode, apiHost) {
  const invalid = mode === 'managed'
    ? 'Use an independent HTTPS RPC'
    : 'Invalid ' + mode + ' endpoint' + (typeof endpoint === 'string' ? ': ' + endpoint : '')
  ensure(typeof endpoint === 'string' && URL.canParse(endpoint), invalid)
  const url = new URL(endpoint)
  ensure(!url.username && !url.password && !url.hash, invalid)
  if (mode === 'managed') {
    ensure(url.protocol === 'https:' && url.hostname !== apiHost, invalid)
    return { url, endpoint: url.href }
  }
  ensure(url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url.hostname)), invalid)
  if (mode === 'gateway') {
    const path = url.pathname.replace(/\/+$/, '')
    const gateway = path.endsWith('/api/rpc') ? url : new URL(path + '/api/rpc', url.origin)
    return { url: gateway, endpoint: gateway.href }
  }
  return { url, endpoint: url.href }
}

function gatewayQuantity(value) {
  if (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value > 0 ? '0x' + value.toString(16) : value
}

export function transport(fetch, rpcUrl, serviceToken, options = {}) {
  const { mode = 'managed', apiBase = defaultApiBase, chainId } = options
  ensure(['managed', 'direct', 'gateway'].includes(mode), 'Unsupported Collect mode')
  ensure(typeof fetch === 'function', 'Expected fetch')
  ensure(serviceToken === undefined || (typeof serviceToken === 'string' && /^[!-~]+$/.test(serviceToken)), 'Invalid service token')
  const base = parseApiBase(apiBase)
  const apiHost = new URL(base).hostname
  const target = parseRpc(rpcUrl, mode, apiHost)
  if (mode === 'gateway') ensure(Number.isSafeInteger(chainId) && chainId > 0, 'Expected gateway chain ID')
  const endpoint = target.endpoint
  const describe = mode === 'managed' ? '' : ` (${mode} mode, endpoint ${endpoint})`
  const fail = (message, status, retryAfter) => {
    const error = new CollectError(message + describe, status, retryAfter)
    error.mode = mode
    error.endpoint = endpoint
    return error
  }

  async function request(url, body, source) {
    let response
    let data
    try {
      response = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgent,
          ...(serviceToken && source === 'Collect' && url.startsWith(base + 'orders')
            ? { Authorization: 'Bearer ' + serviceToken } : {})
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      })
      data = await response.json().catch(() => undefined)
    } catch {
      throw fail(source + ' request failed')
    }
    if (response.status !== 200 && !(source === 'Collect' && body && response.status === 201)) {
      throw fail(source + ' HTTP error', response.status, delay(response.headers?.get('retry-after'), data))
    }
    if (!data || typeof data !== 'object') throw fail(source + ' invalid response')
    return data
  }

  async function api(path, body) {
    if (mode !== 'managed') throw fail('Collect API is disabled in ' + mode + ' mode')
    const result = await request(base + path, body, 'Collect')
    ensure(result.success === true, 'Collect request rejected')
    return result
  }

  async function single(method, params = []) {
    if (mode === 'gateway') {
      const body = { chainId, request: { jsonrpc: '2.0', id: 0, method, params } }
      const data = await request(target.url.href, body, 'RPC')
      if (data.success !== true || data.result == null) throw fail('Invalid RPC result')
      if (method === 'eth_chainId') return gatewayQuantity(data.result)
      if (method === 'eth_getBlockByNumber') {
        const { number, timestamp } = data.result
        return { ...data.result, number: gatewayQuantity(number), timestamp: gatewayQuantity(timestamp) }
      }
      return data.result
    }
    const body = { jsonrpc: '2.0', id: 0, method, params }
    const data = await request(target.url.href, body, 'RPC')
    if (data.jsonrpc !== '2.0' || 'error' in data || data.result == null) throw fail('Invalid RPC result')
    return data.result
  }

  async function batch(calls) {
    if (mode === 'gateway') {
      const results = []
      for (const [method, params] of calls) results.push(await single(method, params))
      return results
    }
    const query = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))
    const responses = await request(target.url.href, query, 'RPC')
    if (!Array.isArray(responses) || responses.length !== calls.length) throw fail('Incomplete RPC batch')
    const results = new Map()
    for (const item of responses) {
      const id = item?.id
      if (!(Number.isInteger(id) && id >= 0 && id < calls.length && !results.has(id) &&
        item.jsonrpc === '2.0' && !('error' in item) && item.result != null)) throw fail('Invalid RPC result')
      results.set(id, item.result)
    }
    return query.map(({ id }) => results.get(id))
  }

  return { api, batch, single, mode, endpoint, apiBase: base }
}
