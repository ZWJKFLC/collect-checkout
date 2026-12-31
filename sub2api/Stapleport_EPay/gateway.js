import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { openStore } from './store.js'
import { authenticateQuery, callback, checkoutForm, configVersion, deadline, fields, InputError, matchesConfig, requireInput, submission, verificationFor } from './protocol.js'
import { checkout } from './checkout.js'
import { offer, purchase, reveal, stock } from './one-api.js'
import { notify } from './notify.js'
import { sub2Quote } from './sub2api.js'

export function importCodes(cfg, text) {
  requireInput(cfg.mode === 'one-api' && cfg.live, 'Only import codes for a live One API gateway')
  const db = openStore(cfg)
  try {
    stock(db, text)
  } finally {
    db.close()
  }
}

function localTime(ms) {
  return ms === null ? '' : new Date(ms + 28800000).toISOString().slice(0,19).replace('T',' ')
}

function respond(res, body, code = 200) {
  const html = typeof body === 'string'
  res.writeHead(code, {
    'Content-Type': (html ? 'text/html' : 'application/json') + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': res.getHeader('Content-Security-Policy') || "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer'
  })
  res.end(html ? body : JSON.stringify(body))
}

function localOnly(req) {
  const address = req.socket.remoteAddress || ''
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)) return false
  if (req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded) return false
  const host = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

const collectionModes = ['manual', 'self-hosted', 'delegated']

function effectiveCollection(collection, mode) {
  if (collectionModes.includes(collection)) return collection
  return mode === 'managed' ? 'delegated' : 'manual'
}

function statusReport(cfg) {
  const mode = cfg.collectMode || 'managed'
  const categories = mode === 'managed'
    ? ['order_service', 'chain_registry', 'rpc', 'merchant_callback']
    : mode === 'direct' ? ['rpc', 'merchant_callback'] : ['gateway', 'merchant_callback']
  if (cfg.checkout) categories.push('checkout_check')
  return {
    mode,
    collection: effectiveCollection(cfg.collection, mode),
    verification: verificationFor(mode),
    config_version: cfg.configVersion,
    domain_categories: categories,
    order_storage: mode === 'managed' ? 'hosted-order-service' : 'merchant-sqlite'
  }
}

export function gateway(cfg, collect, { deliver = notify, preflight = notify, now = Date.now, collects, resolve } = {}) {
  const db = openStore(cfg)
  const one = cfg.mode === 'one-api'
  const currentMode = cfg.collectMode || 'managed'
  const scanEnabled = (cfg.scanInterval ?? 7) > 0
  const modeClients = new Map(Object.entries(collects || {}))
  if (collect) modeClients.set(currentMode, collect)
  function clientFor(mode) {
    if (modeClients.has(mode)) return modeClients.get(mode)
    if (!resolve) return null
    const client = resolve(mode)
    if (client) modeClients.set(mode, client)
    return client
  }
  function failureKind(mode, error) {
    if (mode === 'direct') return 'rpc'
    if (mode === 'gateway') return 'gateway'
    const message = typeof error?.message === 'string' ? error.message : ''
    return /RPC|snapshot|finalized block|Invalid contract|Block changed|Stale or future/i.test(message) ? 'rpc' : 'order-service'
  }
  const creating = new Map()
  const verifying = new Map()
  const byExternal = db.prepare('SELECT * FROM orders WHERE out_trade_no=?')
  const byTrade = db.prepare('SELECT * FROM orders WHERE trade_no=?')
  const byPage = db.prepare('SELECT * FROM orders WHERE page_id=?')
  const nextSequence = db.prepare('UPDATE channel_seq SET next = next + 1 WHERE id = 1 RETURNING next')
  const channelRows = db.prepare(`SELECT out_trade_no, channel, order_path, treasury, token, chain_id, state, collection, collect_mode
    FROM orders WHERE invoice IS NOT NULL AND state IN ('paid','test_paid','pending','confirming','unavailable') ORDER BY rowid`)
  const reviewRows = db.prepare(`SELECT out_trade_no, channel, order_path, treasury, token, chain_id, state, collection, collect_mode
    FROM orders WHERE invoice IS NOT NULL AND state='review' ORDER BY rowid`)
  function channelsReport() {
    const shape = (row) => ({ out_trade_no: row.out_trade_no, channel: row.channel, path: row.order_path,
      treasury: row.treasury, token: row.token, chain_id: row.chain_id, state: row.state,
      collection: effectiveCollection(row.collection, row.collect_mode) })
    return { orders: channelRows.all().map(shape), review: reviewRows.all().map(shape) }
  }
  const paymentUrl = row => cfg.origin + '/pay/' + row.page_id

  async function issue(row, amount) {
    const mode = currentMode
    let invoice
    try {
      if (row.collect_mode !== mode || !matchesConfig(cfg, mode, row.config_version) ||
        effectiveCollection(row.collection, mode) !== cfg.collection) throw new Error('Restore the reserved order configuration')
      const client = clientFor(mode)
      if (!client) throw new Error('Collect client unavailable for ' + mode + ' mode')
      invoice = await client.createOrder({ channel: row.channel || row.trade_no, amount })
    } catch (error) {
      console.warn('Collect order creation failed (' + mode + ' mode, ' + failureKind(mode, error) + ' endpoint).')
      throw error
    }
    const verification = verificationFor(mode)
    if (!invoice.id || !/^0x[0-9a-f]{40}$/i.test(invoice.address) || !Number.isSafeInteger(invoice.expiresAt) ||
      invoice.amount !== amount || invoice.channel !== (row.channel || row.trade_no) || invoice.network !== cfg.network ||
      invoice.chainId !== cfg.market.chainId || invoice.hub !== cfg.market.hub ||
      invoice.token !== cfg.market.token || invoice.decimals !== cfg.market.decimals ||
      invoice.symbol !== cfg.type.toUpperCase() || invoice.treasury.toLowerCase() !== cfg.treasury.toLowerCase() ||
      (mode === 'managed'
        ? (invoice.mode !== undefined && invoice.mode !== mode) ||
          (Boolean(invoice.verification) && !['managed-api', 'managed'].includes(invoice.verification))
        : (invoice.mode !== mode || invoice.verification !== verification ||
          typeof invoice.path !== 'string' || typeof invoice.baseline !== 'string' || typeof invoice.due !== 'string'))) {
      throw new Error('Unexpected invoice')
    }
    const version = cfg.configVersion || configVersion(cfg, mode)
    db.prepare(`UPDATE orders SET invoice=?, state='pending', check_at=?,
      collect_mode=?, collection=?, config_version=?, order_path=?, network=?, chain_id=?, token=?, symbol=?, decimals=?,
      treasury=?, channel=?, baseline=?, amount=?, due=?, expires_at=?, verification=?
      WHERE trade_no=? AND invoice IS NULL`)
      .run(JSON.stringify(invoice), now(), mode, effectiveCollection(cfg.collection, mode), version,
        invoice.path ?? null, invoice.network ?? null, invoice.chainId ?? null, invoice.token ?? null,
        invoice.symbol ?? null, invoice.decimals ?? null, invoice.treasury ?? null, invoice.channel ?? null,
        invoice.baseline ?? null, invoice.amount ?? null, invoice.due ?? null, invoice.expiresAt ?? null,
        verification, row.trade_no)
    return byTrade.get(row.trade_no)
  }

  function create(order) {
    if (cfg.mode === 'sub2api') {
      const reserved = byExternal.get(order.out_trade_no)
      order.quote = reserved ? JSON.parse(reserved.order_data).quote : sub2Quote(order.money, cfg)
    }
    const data = JSON.stringify(order)
    if (order.collect_until && now() >= order.collect_until * 1000) {
      const existing = byExternal.get(order.out_trade_no)
      requireInput(existing, 'Payment deadline passed before reservation')
      requireInput(existing.order_data === data && existing.invoice, 'Check the original payment reservation')
      return existing
    }
    const trade = randomBytes(16).toString('hex')
    if (one && cfg.live) db.exec('BEGIN IMMEDIATE')
    try {
      const result = db.prepare(`INSERT INTO orders (out_trade_no, trade_no, page_id, order_data, state, created, retry_guard,
        collect_mode, collection, config_version, verification)
      VALUES (?, ?, ?, ?, 'creating', ?, 1, ?, ?, ?, ?) ON CONFLICT(out_trade_no) DO NOTHING`)
        .run(order.out_trade_no, trade, randomBytes(16).toString('hex'), data, now(), currentMode, cfg.collection,
          cfg.configVersion, verificationFor(currentMode))
      if (one && cfg.live) {
        if (result.changes) {
          const reserved = db.prepare('UPDATE codes SET trade=? WHERE code=(SELECT code FROM codes WHERE trade IS NULL LIMIT 1)').run(trade)
          requireInput(reserved.changes === 1, 'Sold out')
        }
        db.exec('COMMIT')
      }
    } catch (error) {
      if (one && cfg.live) db.exec('ROLLBACK')
      throw error
    }
    const row = byExternal.get(order.out_trade_no)
    requireInput(row.order_data === data, 'Order number already used with different details')
    if (row.invoice) return row
    if (row.collection === 'self-hosted' && cfg.collection === 'self-hosted' && row.channel == null) {
      const seq = nextSequence.get().next - 1
      const channel = cfg.channelSecret + '-' + String(seq).padStart(6, '0')
      db.prepare('UPDATE orders SET channel=? WHERE trade_no=? AND channel IS NULL').run(channel, row.trade_no)
      row.channel = byTrade.get(row.trade_no)?.channel ?? channel
    }
    if (!creating.has(row.trade_no)) {
      const amount = cfg.mode === 'sub2api' ? order.quote.token_amount : order.money
      const task = issue(row, amount).finally(() => creating.delete(row.trade_no))
      creating.set(row.trade_no, task)
    }
    return creating.get(row.trade_no)
  }

  async function query(p, method) {
    authenticateQuery(p, cfg, method)
    let row = p.trade_no ? byTrade.get(p.trade_no) : byExternal.get(p.out_trade_no)
    if (method === 'POST' && !('trade_no' in p) && /^[a-zA-Z0-9_.-]{1,64}$/.test(p.out_trade_no) && !row?.invoice) {
      return { code: -1, msg: row ? 'Order creation unresolved' : 'Order not found',
        collect_status: row ? 'creating' : 'not_found', pid: Number(cfg.pid), out_trade_no: p.out_trade_no }
    }
    requireInput(row?.invoice && (!p.out_trade_no || row.out_trade_no === p.out_trade_no), 'Order not found')
    if (!scanEnabled) {
      if (row.check_at !== null) row = await verify(row)
      if (cfg.live && !one && row.state === 'paid' && row.notify_at !== null && row.notify_at <= now() &&
        !delivering.has(row.trade_no) && delivering.size < 4) {
        await startTask(delivering, row, send)
        row = byTrade.get(row.trade_no)
      }
    }
    const { name, money, param, collect_until, quote } = JSON.parse(row.order_data)
    const paid = cfg.live && row.state === 'paid'
    return {
      code: 1, msg: 'success', trade_no: row.trade_no, out_trade_no: row.out_trade_no,
      api_trade_no: JSON.parse(row.invoice).id, type: cfg.type, pid: Number(cfg.pid),
      addtime: localTime(row.created), endtime: paid ? localTime(row.paid_at) : '',
      name, money, param, buyer: '', status: Number(paid), network: cfg.network,
      ...(cfg.mode === 'sub2api' ? quote : { currency: cfg.type.toUpperCase() }),
      chain_id: cfg.market.chainId, token: cfg.market.token, collect_status: row.state,
      mode: row.collect_mode, verification: verificationFor(row.collect_mode), config_version: row.config_version || 'legacy',
      collect_mode: effectiveCollection(row.collection, row.collect_mode), collection: effectiveCollection(row.collection, row.collect_mode),
      ...(collect_until ? { collect_until } : {}),
      ...(row.state === 'expired' && row.retry_guard === 2 ? { collect_retryable: true } : {}),
      notification: paid ? (row.notify_at === null ? 'acknowledged' : 'pending') : 'none'
    }
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    try {
      const url = new URL(req.url, cfg.origin)
      requireInput(url.origin === cfg.origin && ['GET','POST'].includes(req.method))
      const path = url.pathname
      if (path === '/status') {
        if (req.method !== 'GET' || url.search || !localOnly(req)) return respond(res, { code: -1, msg: 'Not found' }, 404)
        return respond(res, statusReport(cfg))
      }
      if (path === '/channels') {
        if (req.method !== 'GET' || url.search || !localOnly(req)) return respond(res, { code: -1, msg: 'Not found' }, 404)
        return respond(res, channelsReport())
      }
      if (req.method === 'GET' && /^\/pay\/[a-f0-9]{32}$/.test(path)) {
        const id = path.slice(5)
        if (one) {
          const current = byPage.get(id)
          requireInput(current?.invoice, 'Order not found')
          reveal(db, req, current, cfg)
        }
        const row = await checkedPage(id)
        const invoice = JSON.parse(row.invoice)
        if (url.search === '?copy') {
          if (row.state !== 'pending' || now() >= deadline(JSON.parse(row.order_data), invoice)) return respond(res, { payable: false })
          return respond(res, { payable: true, address: invoice.address })
        }
        const nonce = randomBytes(16).toString('base64')
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
          nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        return respond(res, checkout(row, cfg, now(), nonce, one ? reveal(db, req, row, cfg) : undefined))
      }
      if (one) {
        requireInput(path === '/one-api')
        if (req.method === 'GET') return respond(res, offer(req, res, cfg))
        const row = await create(purchase(req, await fields(req, url), cfg))
        res.setHeader('Location', paymentUrl(row))
        return respond(res, '', 303)
      }
      const p = await fields(req, url, cfg.mode)
      if (path === '/api.php') {
        const result = await query(p, req.method)
        return respond(res, result, result.code === 1 ? 200 : 400)
      }
      const api = path === '/mapi.php'
      requireInput(path === '/submit.php' || (api && req.method === 'POST'))
      const row = await create(submission(p, cfg, api))
      if (api) return respond(res, { code: 1, msg: 'success', trade_no: row.trade_no, payurl: paymentUrl(row), ...(cfg.checkout ? { checkout_check: true } : {}) })
      res.setHeader('Location', paymentUrl(row))
      respond(res, '', 303)
    } catch (error) {
      const bad = error instanceof InputError
      const msg = bad ? error.message : 'Service unavailable. Retry with the same order number.'
      respond(res, { code: -1, msg }, bad ? 400 : 503)
    }
  })

  async function verifyOrder(row, check) {
    let seen = row.state === 'confirming'
    const savedMode = row.collect_mode || 'managed'
    const invoice = JSON.parse(row.invoice)
    const time = now()
    const until = deadline(JSON.parse(row.order_data), invoice)
    let retryGuard = row.retry_guard
    function observe(value) {
      if (!seen && value?.paymentObserved === true) {
        seen = true
        db.prepare("UPDATE orders SET state='confirming' WHERE trade_no=?").run(row.trade_no)
      }
    }
    let state
    try {
      if (!matchesConfig(cfg, savedMode, row.config_version) ||
        (invoice.mode ?? 'managed') !== savedMode ||
        (row.verification !== verificationFor(savedMode) && !(savedMode === 'managed' && row.verification === 'managed'))) {
        throw new Error('Restore the original order configuration')
      }
      const client = clientFor(savedMode)
      if (!client) throw new Error('Collect client unavailable for ' + savedMode + ' mode')
      const result = await client.checkOrder(invoice)
      observe(result)
      if (result.paid === true && result.status === 'paid') {
        state = cfg.live ? 'paid' : 'test_paid'
      } else if (result.status === 'expired' && !result.paid) {
        if (!seen && savedMode !== 'managed' && Number.isSafeInteger(result.time) && result.time < invoice.expiresAt) {
          throw new Error('Waiting for a finalized block after expiry')
        }
        state = seen ? 'review' : 'expired'
        if (retryGuard === 1 && !seen && result.paymentObserved === false &&
          result.emptyAfterExpiry === true && now() >= invoice.expiresAt &&
          (savedMode === 'managed' || Number.isSafeInteger(result.time) && result.time >= invoice.expiresAt)) retryGuard = 2
      } else if (result.status === 'pending' && result.paid === false && typeof result.paymentObserved === 'boolean') {
        state = seen ? 'confirming' : 'pending'
      } else {
        state = 'review'
      }
      if (now() >= until && (state === 'paid' || state === 'test_paid')) state = 'review'
      if (cfg.checkout && (state === 'paid' || state === 'test_paid' || (check.page && state === 'pending'))) {
        const reply = await preflight(new URL(cfg.checkout), checkoutForm(row, cfg).toString())
        if (reply === 'blocked') state = 'review'
        else if (reply !== 'payable') throw new Error('Store check unavailable')
      }
    } catch (error) {
      observe(error)
      const wait = Number.isSafeInteger(error?.retryAfter) ? Math.min(3600, Math.max(30, error.retryAfter)) : 60
      state = seen ? 'confirming' : 'unavailable'
      db.prepare('UPDATE orders SET state=?, check_at=? WHERE trade_no=?')
        .run(state, now() + wait * 1000, row.trade_no)
      console.warn('Collect verification unavailable (' + savedMode + ' mode, ' + failureKind(savedMode, error) + ' endpoint). Retry scheduled.')
      return byTrade.get(row.trade_no)
    }
    const verified = now()
    if (verified >= until && (state === 'paid' || state === 'test_paid')) state = 'review'
    if (state === 'pending' && (verified >= until || verified - time > 30000)) state = 'unavailable'
    const paid = state === 'paid' || state === 'test_paid'
    const poll = ['pending', 'confirming', 'unavailable'].includes(state)
    db.prepare('UPDATE orders SET retry_guard=?, state=?, paid_at=?, check_at=?, notify_at=? WHERE trade_no=?')
      .run(retryGuard, state, paid ? verified : null, poll ? Math.min(verified + 30000,
        until > verified + 7000 ? until - 7000 : verified + 30000) : null,
        state === 'paid' && !one ? (row.notified || row.notify_at !== null ? row.notify_at : verified) : null, row.trade_no)
    if (one && state === 'expired') db.prepare('UPDATE codes SET trade=NULL WHERE trade=?').run(row.trade_no)
    return byTrade.get(row.trade_no)
  }

  function verify(row, page = false) {
    if (!row) return
    let check = verifying.get(row.trade_no)
    if (!check) {
      check = { page }
      check.task = verifyOrder(row, check).finally(() => verifying.delete(row.trade_no))
      verifying.set(row.trade_no, check)
    }
    if (page) check.page = true
    return check.task
  }

  async function checkedPage(pageId) {
    const row = byPage.get(pageId)
    requireInput(row?.invoice, 'Order not found')
    if (row.check_at === null) return row
    if (!verifying.has(row.trade_no) && row.state !== 'pending' && row.check_at > now()) return row
    return verify(row, true)
  }

  const scanning = new Map()
  const delivering = new Map()
  const byDue = db.prepare('SELECT * FROM orders WHERE check_at<=? ORDER BY check_at, rowid LIMIT 8')
  const closing = db.prepare(`SELECT * FROM orders WHERE check_at<=?
    AND min(json_extract(invoice, '$.expiresAt'), coalesce(json_extract(order_data, '$.collect_until')*1000, 9007199254740991))
    BETWEEN ? AND ? ORDER BY min(json_extract(invoice, '$.expiresAt'), coalesce(json_extract(order_data, '$.collect_until')*1000, 9007199254740991)), rowid LIMIT 8`)
  const outbound = db.prepare("SELECT * FROM orders WHERE state='paid' AND notify_at<=? ORDER BY notify_at, rowid LIMIT 8")

  async function send(row) {
    let accepted = false
    try {
      accepted = await deliver(callback(row, cfg)) === true
    } catch {
      accepted = false
    }
    const retry = now() + Math.min(3600000, 15000 * 2 ** Math.min(row.attempts, 8))
    db.prepare('UPDATE orders SET attempts=attempts+1, notify_at=?, notified=? WHERE trade_no=?')
      .run(accepted ? null : retry, accepted ? 1 : row.notified, row.trade_no)
    if (!accepted) console.warn('Merchant notification unacknowledged (' + row.collect_mode + ' mode, merchant endpoint). Retry scheduled.')
  }

  function startTask(tasks, row, work) {
    const task = work(row).finally(() => tasks.delete(row.trade_no))
    tasks.set(row.trade_no, task)
    return task
  }

  function launch(tasks, rows, work) {
    for (const row of rows) {
      if (tasks.size >= 4) break
      if (tasks.has(row.trade_no)) continue
      startTask(tasks, row, work)
    }
    return Promise.all(Array.from(tasks.values()))
  }

  function notifyDue() {
    if (!cfg.live || one) return
    return launch(delivering, outbound.all(now()), send)
  }

  const ticks = new Set()
  async function runBatch() {
    const time = now()
    const ordinary = byDue.all(time)
    const urgent = closing.all(time, time, time + 60000)
    const rows = [...ordinary.slice(0, 1), ...urgent, ...ordinary.slice(1)]
    if (ordinary[0]?.check_at < time - 60000) console.warn('Overdue payment checks. Verify scheduler and provider capacity.')
    await Promise.all([notifyDue(), launch(scanning, rows, async row => {
      await verify(row)
    }).then(notifyDue)])
  }

  function tick() {
    const tick = runBatch().finally(() => ticks.delete(tick))
    ticks.add(tick)
    return tick
  }

  async function close() {
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await Promise.allSettled([...ticks])
    await Promise.allSettled([...scanning.values(), ...delivering.values(), ...creating.values(), ...Array.from(verifying.values(), check => check.task)])
    db.close()
  }
  return { server, tick, checkout: checkedPage, close }
}
