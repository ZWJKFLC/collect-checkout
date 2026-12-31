import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MaxUint256 } from 'ethers'
import { evaluatePayment, sameOrder, orderPath, targetAmount } from '@stapleport/collect'

const load = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'))
const required = ['mode', 'verification', 'network', 'chainId', 'hub', 'token', 'symbol', 'decimals', 'treasury', 'channel', 'path', 'address', 'baseline', 'amount', 'due', 'createdAt', 'expiresAt', 'block', 'hash']

test('create fixtures declare every required order field', () => {
  const { cases } = load('create.json')
  assert.ok(cases.length >= 2)
  for (const item of cases) {
    for (const key of required) assert.ok(Object.hasOwn(item.expected, key), item.name + ' missing ' + key)
    assert.ok(!JSON.stringify(item.expected).includes('rpcUrl'))
    assert.ok(!JSON.stringify(item.expected).includes('gatewayUrl'))
    assert.ok(!JSON.stringify(item.expected).includes('serviceToken'))
  }
})

test('shared verification fixtures match the pure payment rules', () => {
  const { cases } = load('verify.json')
  for (const item of cases) {
    if (item.kind === 'sameOrder') {
      assert.equal(sameOrder(item.input.a, item.input.b), item.expected.sameOrder, item.name)
      continue
    }
    const result = evaluatePayment(item.input.order, item.input.evidence, item.input.now)
    assert.deepEqual(result, item.expected, item.name)
  }
})

test('invoice comparisons keep the SDK amount ceiling and reject zero prices', () => {
  const order = { baseline: String(MaxUint256 - 3n), due: '2', createdAt: 1000, expiresAt: 2000, block: '0x1' }
  const evidence = { received: String(MaxUint256 - 1n), block: '0x2', time: 1000 }
  const result = evaluatePayment(order, evidence, 1000)
  assert.equal(result.target, evidence.received)
  assert.equal(result.delta, '2')
  assert.equal(result.paid, true)
  assert.throws(() => evaluatePayment({ ...order, due: '3' }, evidence, 1000), /Target amount out of range/)
  assert.throws(() => evaluatePayment({ ...order, due: '0' }, evidence, 1000), /Invalid due/)
  for (const received of [String(MaxUint256), '01', 1, 1n]) {
    assert.throws(() => evaluatePayment(order, { ...evidence, received }, 1000), /Invalid received/)
  }
})

test('shared exception fixtures match the pure payment rules', () => {
  const { cases } = load('exceptions.json')
  for (const item of cases) {
    const run = () => {
      if (item.rule === 'evaluatePayment') return evaluatePayment(item.input.order, item.input.evidence, item.input.now)
      if (item.rule === 'targetAmount') return targetAmount(item.input.baseline, item.input.due)
      if (item.rule === 'orderPath') return orderPath(item.input.channel)
      throw new Error('unknown fixture rule ' + item.rule)
    }
    assert.throws(run, { message: item.expected.error }, item.name)
  }
})
