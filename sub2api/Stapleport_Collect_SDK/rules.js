import { MaxUint256, getAddress, id } from 'ethers'
import { CollectError, ensure } from './transport.js'
import { compareAmounts } from './receipts.js'

function uint(value, label) {
  ensure(typeof value === 'string' && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < MaxUint256, 'Invalid ' + label)
  return BigInt(value)
}

function safeTime(value, label) {
  ensure(Number.isSafeInteger(value) && value > 0, 'Invalid ' + label)
  return value
}

function address(value, label) {
  ensure(typeof value === 'string', 'Invalid ' + label)
  try {
    return getAddress(value)
  } catch {
    throw new CollectError('Invalid ' + label)
  }
}

const identityFields = ['mode', 'network', 'chainId', 'hub', 'token', 'treasury', 'channel', 'path', 'id', 'amount', 'due', 'baseline', 'createdAt', 'expiresAt', 'verification']
const addressFields = new Set(['hub', 'token', 'treasury'])

export function orderPath(channel) {
  ensure(typeof channel === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(channel), 'Invalid channel or order ID')
  return id(channel)
}

export function targetAmount(baseline, due) {
  const total = uint(baseline, 'baseline') + uint(due, 'due')
  ensure(total < MaxUint256, 'Target amount out of range')
  return total.toString()
}

export function deltaAmount(received, baseline) {
  return (uint(received, 'received') - uint(baseline, 'baseline')).toString()
}

export function isOverpaid(received, baseline, due) {
  return uint(received, 'received') > BigInt(targetAmount(baseline, due))
}

export function isPartialPayment(received, baseline, due) {
  const value = uint(received, 'received')
  const base = uint(baseline, 'baseline')
  return value > base && value < BigInt(targetAmount(baseline, due))
}

export function isExpired({ expiresAt, blockTime, now = Date.now() } = {}) {
  const expires = safeTime(expiresAt, 'expiresAt')
  ensure(Number.isSafeInteger(blockTime) && blockTime >= 0, 'Invalid blockTime')
  ensure(Number.isSafeInteger(now) && now >= 0, 'Invalid now')
  return Math.max(now, blockTime) >= expires
}

export function sameOrder(a, b) {
  ensure(a && typeof a === 'object' && b && typeof b === 'object', 'Invalid order')
  return identityFields.every(key => {
    if (addressFields.has(key)) {
      if (a[key] === undefined || b[key] === undefined) return a[key] === b[key]
      return address(a[key], key) === address(b[key], key)
    }
    return a[key] === b[key]
  })
}

export function evaluatePayment(order, evidence, now = Date.now()) {
  ensure(order && typeof order === 'object', 'Invalid order')
  ensure(evidence && typeof evidence === 'object', 'Invalid evidence')
  ensure(evidence.consistent !== false, 'Block changed during verification')
  const base = uint(order.baseline, 'baseline')
  const target = BigInt(targetAmount(order.baseline, order.due))
  ensure(target > base, 'Invalid due')
  const received = uint(evidence.received, 'received')
  const createdAt = safeTime(order.createdAt, 'createdAt')
  const expiresAt = safeTime(order.expiresAt, 'expiresAt')
  ensure(expiresAt > createdAt && expiresAt - createdAt <= 1800000, 'Invalid order times')
  ensure(Number.isSafeInteger(now) && now >= 0, 'Invalid now')
  ensure(typeof order.block === 'string' && /^0x[1-9a-f][\da-f]{0,11}$/.test(order.block), 'Invalid baseline block')
  ensure(typeof evidence.block === 'string' && /^0x[1-9a-f][\da-f]{0,11}$/.test(evidence.block), 'Invalid evidence block')
  ensure(Number.isSafeInteger(evidence.time) && evidence.time >= 0, 'Invalid evidence time')
  const late = isExpired({ expiresAt, blockTime: evidence.time, now })
  const baselineDecreased = received < base
  const { delta, relation } = baselineDecreased
    ? { delta: received - base, relation: 'decreased' }
    : compareAmounts({ received, baseline: base, due: target - base })
  const overpaid = relation === 'excess'
  const partial = relation === 'short'
  const confirmationOk = BigInt(evidence.block) > BigInt(order.block) &&
    evidence.time + 999 >= createdAt && now >= createdAt
  let status
  if (baselineDecreased || overpaid) status = 'review'
  else if (late) status = relation === 'none' ? 'expired' : 'review'
  else if (relation === 'exact') status = confirmationOk ? 'paid' : 'review'
  else status = 'pending'
  return { status, paid: status === 'paid', late, overpaid, partial, baselineDecreased, confirmationOk,
    target: target.toString(), delta: delta.toString(), received: received.toString() }
}
