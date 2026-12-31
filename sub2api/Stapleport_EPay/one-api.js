import { createHash, randomBytes } from 'node:crypto'
import { requireInput } from './protocol.js'

const cookie = '__Host-oneapi'
const random = () => randomBytes(32).toString('hex')

function owner(req) {
  return req.headers.cookie?.match(/(?:^|; *)__Host-oneapi=([a-f0-9]{64})(?:;|$)/)?.[1]
}

export function offer(req, res, cfg) {
  if (!owner(req)) res.setHeader('Set-Cookie', cookie + '=' + random() + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800')
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>One API · Collect</title><main><h1>One API · ${cfg.quota} quota units</h1>
<p>${cfg.market.name} · ${cfg.market.chainId}</p>
<p>${cfg.live ? 'After payment, copy the code from this browser and redeem it in One API. Save your checkout link and keep cookies enabled.' : 'Test only. No redemption code will be issued.'}</p>
<form method="post" action="/one-api"><input type="hidden" name="nonce" value="${random()}">
<button>Open checkout · ${cfg.price} ${cfg.market.symbol}</button></form></main></html>`
}

export function purchase(req, p, cfg) {
  const secret = owner(req)
  requireInput(req.headers.origin === cfg.origin && secret && Object.keys(p).length === 1 && /^[a-f0-9]{64}$/.test(p.nonce))
  return { out_trade_no: createHash('sha256').update(secret + p.nonce).digest('hex'),
    name: 'One API · ' + cfg.quota + ' quota units', money: cfg.price,
    owner: createHash('sha256').update(secret).digest('hex') }
}

export function reveal(db, req, row, cfg) {
  const secret = owner(req)
  requireInput(secret && createHash('sha256').update(secret).digest('hex') === JSON.parse(row.order_data).owner)
  if (cfg.live && row.state === 'paid') {
    return db.prepare('SELECT code FROM codes WHERE trade=?').get(row.trade_no).code
  }
}

export function stock(db, text) {
  const codes = text.trim().split(/\s+/)
  requireInput(codes.every(code => /^[0-9a-f]{32}$/.test(code)), 'Invalid One API codes')
  const insert = db.prepare('INSERT INTO codes(code) VALUES (?)')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const code of codes) insert.run(code)
    db.exec('COMMIT')
  } catch {
    db.exec('ROLLBACK')
    throw new Error('Code import failed. Check for duplicates.')
  }
}
