import { getAddress, id, parseUnits, ZeroAddress } from 'ethers'
import { assert, createDemo, isTest, request, validate, validHash, verifyDemo } from '../network.js'

export const amount = '1.00'
const orderKey = 'collect:shop:order:v1'
const lockName = a => 'collect:sent:' + a.id
const paymentPaused = Symbol('paymentPaused')
const terminal = new Set(['test_paid', 'review', 'expired'])
const timeLeft = a => a.expiresAt - Date.now()
const validOrder = a => {
  assert(a && isTest(validate(a)) && a.amount === amount)
  assert(typeof a.id === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(a.id))
  assert(typeof a.channel === 'string' && /^[a-f0-9]{32}$/.test(a.channel) && a.path === id(a.channel))
  assert(getAddress(a.treasury) !== ZeroAddress)
  const {id: orderId, channel, path, address, treasury, amount: price, chainId, symbol, token, expiresAt} = a
  return Object.freeze({id: orderId, channel, path, address, treasury, amount: price, chainId, symbol, token, expiresAt})
}

async function payFromFaucet(invoice, _recheck, reserve) {
  // payOnce has just checked the live order under the cross-tab lock.
  const order = validOrder(invoice)
  const target = getAddress(order.address)
  reserve()
  const receipt = await request('https://faucet.stapleport.com/v1/claim/amount', {
    chainId: 78756, asset: ZeroAddress, target, amount
  })
  assert(receipt.status === 'sent' && receipt.amountBase === String(parseUnits(amount)) && validHash(receipt.txHash))
  return receipt.txHash
}

export function trial({session, storage, locks, visible, render, create = createDemo, verify = verifyDemo, pay = payFromFaucet}) {
  let invoice, state = 'ready', message = '', stage = '', tx = '', locked = false, busy = false
  let nextCheck = 0, freshUntil = 0, errors = 0
  function remember() {
    const saved = storage.getItem(lockName(invoice))
    if (saved) locked = true
    if (validHash(saved)) tx = saved
    if (locked && !saved) storage.setItem(lockName(invoice), tx || 'observed')
  }
  function snapshot() {
    const left = invoice ? timeLeft(invoice) : 0
    const end = terminal.has(state)
    let mode = stage || state
    if (!stage && state === 'pending' && locked) mode = 'confirming'
    if (!stage && invoice && !end && left <= 0) mode = 'expired'
    if (mode === 'pending' && left <= 15000) mode = 'closing'
    if (mode === 'pending' && Date.now() >= freshUntil) mode = 'checking'
    const canPay = !busy && mode === 'pending' && visible()
    const code = state === 'test_paid' ? 'DEMO-' + invoice.channel.slice(0,4).toUpperCase() + '-' + invoice.channel.slice(4,8).toUpperCase() : ''
    return {invoice, code, mode, message, left, tx, busy, canPay, locked}
  }
  const draw = () => render(snapshot())
  async function run(action) {
    if (busy || !visible()) return
    busy = true
    message = ''
    try { await action() }
    catch (error) {
      if (error === paymentPaused) return
      if (stage === 'creating') {
        state = 'ready'
        message = 'createFailed'
      } else if (stage === 'funding' && !locked && state === 'pending') {
        message = 'faucetFailed'
      } else if (!terminal.has(state)) {
        state = 'unavailable'
        if (locked) message = 'sent'
        errors++
      }
    } finally {
      stage = ''
      busy = false
      nextCheck = Date.now() + (errors ? Math.min(30000, 3000 * 2 ** Math.min(errors, 4)) : locked ? 4000 : 12000)
      draw()
    }
  }
  async function check() {
    remember()
    if (timeLeft(invoice) <= 0) {
      state = 'expired'
      return
    }
    const started = Date.now()
    const result = await verify(invoice, () => { locked = true; remember() })
    assert(['pending', 'confirming', 'test_paid', 'review', 'expired'].includes(result))
    if (result !== 'pending' && result !== 'expired') locked = true
    remember()
    state = timeLeft(invoice) <= 0 ? 'expired' : result
    if (state === 'pending') freshUntil = started + 15000
    errors = 0
  }
  function ensurePayable() {
    remember()
    assert(visible() && !locked && state === 'pending' && timeLeft(invoice) > 15000 && Date.now() < freshUntil)
  }
  async function recheck() {
    stage = 'checking'
    draw()
    await check()
    if (locked || state !== 'pending') throw paymentPaused
    ensurePayable()
  }
  async function payOnce(granted) {
    if (!granted) {
      state = 'unavailable'
      message = 'otherTab'
      return
    }
    await recheck()
    stage = 'funding'
    draw()
    const key = lockName(invoice)
    let marker
    const hash = await pay(invoice, recheck, () => {
      ensurePayable()
      marker = 'waiting:' + crypto.randomUUID()
      storage.setItem(key, marker)
      locked = true
      stage = 'sending'
      draw()
    })
    assert(locked && marker && validHash(hash))
    if (storage.getItem(key) === marker) storage.setItem(key, hash)
    tx = hash
    stage = 'confirming'
    draw()
    await check()
  }
  function refresh() {
    if (!invoice || terminal.has(state)) return
    return run(async () => {
      if (state !== 'pending' || !locked && Date.now() >= freshUntil) {
        stage = locked ? 'confirming' : 'checking'
        draw()
      }
      await check()
    })
  }
  function createOrder() {
    if (invoice && !terminal.has(state)) return
    return run(async () => {
      stage = 'creating'
      state = 'ready'
      invoice = undefined
      locked = false
      tx = ''
      draw()
      const order = validOrder(await create(amount))
      assert(timeLeft(order) > 15000)
      session.setItem(orderKey, JSON.stringify(order))
      invoice = order
      freshUntil = Date.now() + 15000
      state = 'pending'
      remember()
    })
  }
  function resume() {
    if (busy || invoice) return
    const raw = session.getItem(orderKey)
    if (!raw) return draw()
    try { invoice = validOrder(JSON.parse(raw)) }
    catch { message = 'invalid'; return draw() }
    state = 'checking'
    draw()
    return refresh()
  }
  function tick() {
    if (!invoice || busy || !visible() || terminal.has(state)) return
    if (Date.now() >= nextCheck || timeLeft(invoice) <= 0) return refresh()
    draw()
  }
  function onStorage(key) {
    if (!invoice || key !== lockName(invoice)) return
    locked = true
    try { remember() } catch {}
    draw()
    if (!busy) return refresh()
  }
  function onVisibility() {
    if (invoice && !busy && !terminal.has(state)) freshUntil = 0
    draw()
    if (visible()) return refresh()
  }
  function payOrder() {
    if (!snapshot().canPay) return
    return run(() => locks.request(lockName(invoice), {ifAvailable: true}, payOnce))
  }
  return {snapshot, draw, resume, tick, refresh, createOrder, payOrder, onStorage, onVisibility}
}
