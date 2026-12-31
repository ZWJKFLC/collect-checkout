import { randomBytes } from 'node:crypto'
import { MaxUint256, ZeroAddress, parseUnits } from 'ethers'
import { addressOf, readChainSnapshot, resolveMarket, recipient, snapshot } from './rpc.js'
import { CollectError, ensure, transport } from './transport.js'
import { compareAmounts, isAmbiguousChannel } from './receipts.js'
import { evaluatePayment, orderPath } from './rules.js'

export { CollectError } from './transport.js'
export { deltaAmount, evaluatePayment, isExpired, isOverpaid, isPartialPayment, orderPath, sameOrder, targetAmount } from './rules.js'

function identifier(value) {
  ensure(typeof value === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(value), 'Invalid channel or order ID')
  return value
}

function validateNewChannel(channel) {
  ensure(!isAmbiguousChannel(channel), 'ambiguous_channel')
  identifier(channel)
}

function validUnits(value) {
  return typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < MaxUint256
}

function units(value) {
  ensure(validUnits(value), 'Invalid cumulative amount')
  return BigInt(value)
}

function price(amount, decimals) {
  ensure(typeof amount === 'string' && /^(0|[1-9]\d{0,59})(\.\d{1,18})?$/.test(amount), 'Invalid decimal amount')
  ensure((amount.split('.')[1]?.length ?? 0) <= decimals, 'Amount exceeds token precision')
  const due = parseUnits(amount, decimals)
  ensure(due > 0n && due < MaxUint256, 'Amount out of range')
  return due.toString()
}

const collectionModes = ['manual', 'self-hosted', 'delegated']

function resolveCollection(mode, collection) {
  const value = collection === undefined ? (mode === 'managed' ? 'delegated' : 'manual') : collection
  ensure(collectionModes.includes(value), 'Unsupported collection mode')
  ensure(mode === 'managed' ? value === 'delegated' : value !== 'delegated',
    'Invalid collection mode for ' + mode + ' mode')
  return value
}

function storedCollection(saved) {
  if (collectionModes.includes(saved.collection)) return saved.collection
  return saved.mode === 'managed' || saved.mode === undefined ? 'delegated' : 'manual'
}

function terms(d, channel, amount, snap, order) {
  const id = identifier(order?.id)
  const due = price(amount, d.decimals)
  const { address, path } = snap
  const createdAt = order.created_at?.ms
  const expiresAt = order.expires_at?.ms
  const baseline = order.received_base
  ensure(order.kind === 'order' && order.channel === channel && order.chain_id === d.chainId &&
    addressOf(order.treasury) === d.treasury && order.path === path && addressOf(order.wallet_address) === address &&
    addressOf(order.token?.address) === d.token && order.token.decimals === d.decimals &&
    order.token.is_native === (d.token === ZeroAddress) && order.token.symbol === d.symbol &&
    (d.symbol !== 'EURC' || order.collection_mode === (d.eurcMode ?? 'manual')) &&
    order.expect_amount === due && units(baseline) + BigInt(due) < MaxUint256, 'Order terms mismatch')
  ensure(Number.isSafeInteger(createdAt) && Number.isSafeInteger(expiresAt) && createdAt > 0 &&
    createdAt <= Date.now() + 15000 && expiresAt > createdAt && expiresAt - createdAt <= 1800000, 'Invalid order times')
  return { ...d, id, channel, amount, due, address, path, createdAt, expiresAt, baseline }
}

function matchesSummary(order, source, delta, relation) {
  if (order.amount_source === undefined && order.amount_delta === undefined && order.amount_relation === undefined) return true
  return delta != null && order.amount_source === source && order.amount_delta === delta && order.amount_relation === relation
}

function matchesLiveAmounts(order, live, { delta, relation }) {
  const { actual_amount: recorded, live_balance: balance, arrived } = order
  if (recorded != null && (!validUnits(recorded) || BigInt(recorded) > delta)) return false
  if (balance !== undefined && (!validUnits(balance) || BigInt(balance) > live)) return false
  if (arrived !== undefined && arrived !== (delta > 0n)) return false
  if (order.status === 'funded' && delta === 0n) return false
  return matchesSummary(order, 'live', delta.toString(), relation)
}

function classify(invoice, order, snap) {
  const { status } = order
  ensure(['pending', 'funded', 'executed', 'expired'].includes(status), 'Unexpected order status')
  const now = Date.now()
  const late = Math.max(now, snap.time) >= invoice.expiresAt
  const base = units(invoice.baseline)
  const received = units(snap.received)
  if (status === 'expired' && order.live_received === undefined) {
    const empty = (order.actual_amount == null || order.actual_amount === '0') &&
      order.arrived === undefined && order.live_balance === undefined &&
      matchesSummary(order, 'recorded', order.actual_amount, 'none')
    return late && received === base && empty ? 'expired' : 'review'
  }
  const live = units(order.live_received)
  if (received < base || live < base) return 'review'
  const hosted = compareAmounts({ received: live, baseline: base, due: invoice.due })
  if (!matchesLiveAmounts(order, live, hosted)) return 'review'
  if (late || status === 'expired') return late && received === base && live === base ? 'expired' : 'review'
  const chain = compareAmounts({ received, baseline: base, due: invoice.due })
  if (chain.relation === 'excess' || hosted.relation === 'excess') return 'review'
  if (chain.relation !== 'exact' || hosted.relation !== 'exact') return 'pending'
  if (BigInt(snap.block) <= BigInt(invoice.block) || snap.time + 999 < invoice.createdAt || now < invoice.createdAt) return 'review'
  return 'paid'
}

function verificationFor(mode) {
  ensure(mode === 'direct' || mode === 'gateway', 'Unsupported verification mode')
  return mode === 'direct' ? 'direct-rpc' : 'gateway-rpc'
}

function annotate(error, mode, endpoint) {
  const failure = error instanceof CollectError ? error : new CollectError('Order verification failed')
  failure.mode = mode
  failure.endpoint = endpoint
  if (mode !== 'managed' && (!failure.message.includes(mode) || !failure.message.includes(endpoint))) {
    failure.message = `${mode} mode (${endpoint}): ${failure.message}`
  }
  return failure
}

function orderFromSaved(saved) {
  return {
    kind: 'order', status: 'pending', id: saved.id, channel: saved.channel,
    chain_id: saved.chainId, treasury: saved.treasury, path: saved.path,
    wallet_address: saved.address, expect_amount: saved.due, received_base: saved.baseline,
    token: { address: saved.token, decimals: saved.decimals, is_native: saved.token === ZeroAddress, symbol: saved.symbol },
    ...(saved.symbol === 'EURC' ? { collection_mode: saved.eurcMode ?? 'manual' } : {}),
    created_at: { ms: saved.createdAt }, expires_at: { ms: saved.expiresAt }
  }
}

function localOrder(d, channel, amount, snap, id, eurcMode, expiresInSeconds) {
  const createdAt = Date.now()
  const expiresAt = createdAt + expiresInSeconds * 1000
  const due = price(amount, d.decimals)
  return {
    kind: 'order', status: 'pending', id, chain_id: d.chainId, treasury: d.treasury,
    ...(d.symbol === 'EURC' ? { collection_mode: eurcMode } : {}),
    token: { address: d.token, decimals: d.decimals, is_native: d.token === ZeroAddress, symbol: d.symbol },
    channel, path: snap.path, wallet_address: snap.address, expect_amount: due, received_base: snap.received,
    created_at: { ms: createdAt }, expires_at: { ms: expiresAt }
  }
}

export function channelManifest({ plugin, chain_id, treasury, orders } = {}) {
  ensure(typeof plugin === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(plugin), 'Invalid plugin code')
  ensure(Number.isSafeInteger(chain_id) && chain_id > 0, 'Invalid chain ID')
  ensure(typeof treasury === 'string' && /^0x[0-9a-fA-F]{40}$/.test(treasury), 'Invalid treasury address')
  ensure(Array.isArray(orders), 'Invalid orders')
  const states = ['paid', 'pending', 'review']
  const allowed = ['manual', 'self-hosted', 'delegated', 'legacy']
  return {
    plugin, chain_id, treasury,
    orders: orders.map((order) => {
      ensure(order && typeof order === 'object', 'Invalid order')
      ensure(typeof order.ref === 'string' && order.ref.length > 0, 'Invalid order reference')
      ensure(typeof order.channel === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(order.channel), 'Invalid channel')
      ensure(typeof order.path === 'string' && /^0x[0-9a-fA-F]{64}$/.test(order.path), 'Invalid path')
      ensure(typeof order.token === 'string' && /^0x[0-9a-fA-F]{40}$/.test(order.token), 'Invalid token address')
      ensure(states.includes(order.state), 'Invalid order state')
      const collection = order.collection === undefined ? 'legacy' : order.collection
      ensure(allowed.includes(collection), 'Invalid collection mode')
      return { ref: order.ref, channel: order.channel, path: order.path, token: order.token,
        state: order.state, collection }
    })
  }
}

export async function readSnapshot({ mode = 'direct', network = 'sp-testnet', asset, hub, treasury, rpcUrl, gatewayUrl,
  apiBase, serviceToken, fetch = globalThis.fetch, channel, saved, observe }) {
  ensure(mode === 'direct' || mode === 'gateway', 'Snapshot mode must be direct or gateway')
  identifier(channel)
  const { rpc, name, native, ...deployment } = resolveMarket({ network, asset, hub })
  const d = { ...deployment, network, treasury: recipient(treasury, deployment) }
  let client
  if (mode === 'direct') {
    ensure(rpcUrl !== undefined, 'Direct mode requires rpcUrl')
    ensure(gatewayUrl === undefined, 'Use rpcUrl in direct mode')
    client = transport(fetch, rpcUrl, serviceToken, { mode, apiBase })
  } else {
    ensure(gatewayUrl !== undefined, 'Gateway mode requires gatewayUrl')
    ensure(rpcUrl === undefined, 'Use gatewayUrl in gateway mode')
    client = transport(fetch, gatewayUrl, serviceToken, { mode, apiBase, chainId: d.chainId })
  }
  try {
    return await readChainSnapshot(client.batch, d, channel, saved, observe)
  } catch (error) {
    throw annotate(error, mode, client.endpoint)
  }
}

export function createCollect({ network = 'sp-testnet', asset, hub, eurcMode = 'manual', treasury, rpcUrl, gatewayUrl,
  apiBase, serviceToken, mode = 'managed', expiresInSeconds = 900, collection, fetch = globalThis.fetch }) {
  ensure(['managed', 'direct', 'gateway'].includes(mode), 'Unsupported Collect mode')
  const resolvedCollection = resolveCollection(mode, collection)
  const { rpc, name, native, ...deployment } = resolveMarket({ network, asset, hub })
  const d = { ...deployment, network, treasury: recipient(treasury, deployment) }
  ensure(eurcMode === 'manual' || (d.symbol === 'EURC' && eurcMode === 'auto'), 'Invalid EURC mode')
  if (eurcMode === 'auto') d.eurcMode = eurcMode
  let client
  if (mode === 'managed') {
    ensure(gatewayUrl === undefined, 'gatewayUrl is only supported in gateway mode')
    client = transport(fetch, rpcUrl === undefined ? rpc : rpcUrl, serviceToken, { mode, apiBase })
  } else {
    ensure(Number.isSafeInteger(expiresInSeconds) && expiresInSeconds >= 1 && expiresInSeconds <= 1800, 'Invalid expiresInSeconds')
    if (mode === 'direct') {
      ensure(rpcUrl !== undefined, 'Direct mode requires rpcUrl')
      ensure(gatewayUrl === undefined, 'Use rpcUrl in direct mode')
      client = transport(fetch, rpcUrl, serviceToken, { mode, apiBase })
    } else {
      ensure(gatewayUrl !== undefined, 'Gateway mode requires gatewayUrl')
      ensure(rpcUrl === undefined, 'Use gatewayUrl in gateway mode')
      client = transport(fetch, gatewayUrl, serviceToken, { mode, apiBase, chainId: d.chainId })
    }
  }

  async function createOrder({ channel, amount }) {
    if (mode === 'managed') {
      validateNewChannel(channel)
      price(amount, d.decimals)
      const snap = await snapshot(client, d, channel)
      const { order } = await client.api('orders', {
        kind: 'order', chain_id: d.chainId, treasury: d.treasury,
        ...(d.symbol === 'EURC' ? { collection_mode: eurcMode } : {}),
        token: d.token, channel, expect_amount: amount
      })
      const invoice = terms(d, channel, amount, snap, order)
      ensure(order.status === 'pending' && invoice.expiresAt > Math.max(Date.now(), snap.time) &&
        invoice.baseline === snap.received, 'Order no longer pending or baseline mismatch')
      return { ...invoice, block: snap.block, hash: snap.hash, collection: resolvedCollection }
    }
    try {
      validateNewChannel(channel)
      price(amount, d.decimals)
      const snap = await readChainSnapshot(client.batch, d, channel)
      const id = randomBytes(16).toString('hex')
      const order = localOrder(d, channel, amount, snap, id, eurcMode, expiresInSeconds)
      const invoice = terms(d, channel, amount, snap, order)
      ensure(invoice.expiresAt > Math.max(Date.now(), snap.time) &&
        invoice.baseline === snap.received, 'Order no longer pending or baseline mismatch')
      return { ...invoice, block: snap.block, hash: snap.hash, mode, verification: verificationFor(mode), collection: resolvedCollection }
    } catch (error) {
      throw annotate(error, mode, client.endpoint)
    }
  }

  async function checkOrder(invoice) {
    const saved = { ...invoice }
    const { id, channel, amount } = saved
    if (saved.path === undefined && isAmbiguousChannel(channel)) saved.path = orderPath(channel)
    if (mode === 'managed') {
      identifier(id)
      identifier(channel)
      price(amount, d.decimals)
      ensure(saved.mode === undefined || saved.mode === 'managed', 'Invoice mode mismatch')
      ensure(Object.keys(d).every(key => d[key] === saved[key]), 'Invoice configuration mismatch')
      const base = units(saved.baseline)
      let paymentObserved = false
      const observe = (amount, baseline = base) => {
        if (typeof amount === 'string' && /^\d{1,78}$/.test(amount) && BigInt(amount) > baseline) paymentObserved = true
      }
      const [host, chain] = await Promise.allSettled([
        client.api('orders/' + id),
        snapshot(client, d, channel, saved, observe)
      ])
      const order = host.value?.order
      observe(order?.live_received)
      observe(order?.actual_amount, 0n)
      observe(order?.amount_delta, 0n)
      if (order?.arrived === true || ['funded', 'executed'].includes(order?.status)) paymentObserved = true
      try {
        if (host.status === 'rejected') throw host.reason
        if (chain.status === 'rejected') throw chain.reason
        const snap = chain.value
        const current = terms(d, channel, amount, snap, order)
        ensure(Object.keys(current).every(key => current[key] === saved[key]), 'Invoice terms changed')
        const status = classify(saved, order, snap)
        const emptyAfterExpiry = status === 'expired' && order.status === 'expired' &&
          order.live_received !== undefined && snap.time >= saved.expiresAt && !paymentObserved
        return { status, paid: status === 'paid', paymentObserved, received: snap.received,
          block: snap.block, hash: snap.hash, collection: storedCollection(saved),
          ...(emptyAfterExpiry ? { emptyAfterExpiry } : {}) }
      } catch (failure) {
        const error = failure instanceof CollectError ? failure : new CollectError('Order verification failed')
        if (paymentObserved) error.paymentObserved = true
        throw error
      }
    }
    let paymentObserved = false
    try {
      identifier(id)
      identifier(channel)
      price(amount, d.decimals)
      ensure(saved.mode === mode, 'Invoice mode mismatch')
      ensure(Object.keys(d).every(key => d[key] === saved[key]), 'Invoice configuration mismatch')
      const base = units(saved.baseline)
      const observe = amount => {
        if (typeof amount === 'string' && /^\d{1,78}$/.test(amount) && BigInt(amount) > base) paymentObserved = true
      }
      const snap = await readChainSnapshot(client.batch, d, channel, saved, observe)
      const current = terms(d, channel, amount, snap, orderFromSaved(saved))
      ensure(Object.keys(current).every(key => current[key] === saved[key]), 'Invoice terms changed')
      const result = evaluatePayment(saved, snap, Date.now())
      const output = { status: result.status, paid: result.paid, paymentObserved, received: snap.received,
        block: snap.block, hash: snap.hash, time: snap.time, address: snap.address, baseline: snap.baseline,
        consistent: snap.consistent, mode, verification: verificationFor(mode), collection: storedCollection(saved) }
      if (result.status === 'expired' && snap.time >= saved.expiresAt &&
        result.received === saved.baseline && !paymentObserved) output.emptyAfterExpiry = true
      return output
    } catch (failure) {
      const error = annotate(failure instanceof CollectError ? failure : new CollectError('Order verification failed'), mode, client.endpoint)
      if (paymentObserved) error.paymentObserved = true
      throw error
    }
  }

  return { createOrder, checkOrder }
}
