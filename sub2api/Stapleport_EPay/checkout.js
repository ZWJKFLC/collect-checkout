import { callback, deadline } from './protocol.js'

const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')

export function checkout(row, cfg, now, nonce, redemption) {
  const order = JSON.parse(row.order_data)
  const invoice = JSON.parse(row.invoice)
  const { address, token } = invoice
  const expiresAt = deadline(order, invoice)
  const polling = ['pending', 'unavailable', 'confirming'].includes(row.state)
  const state = polling && now - row.check_at > 60000 ? 'unavailable' : row.state
  const active = state === 'pending' && now < expiresAt
  const status = {
    pending: active ? 'Awaiting payment' : 'Payment window closed. Checking the final status.',
    confirming: 'Payment detected. Do not pay again. Wait for confirmation or contact the merchant.',
    unavailable: 'Verification unavailable. Please wait for the next check before paying.',
    paid: 'Payment confirmed',
    test_paid: 'Test payment confirmed. No order will be fulfilled.',
    review: 'Payment needs review. Contact the merchant before sending anything else.',
    expired: 'Expired. Do not pay. Contact the merchant if you already sent funds.'
  }[state]
  const { name, chainId, native, symbol } = cfg.market
  const network = escape(name) + ' · ' + chainId
  const quote = cfg.mode === 'sub2api' ? order.quote : undefined
  const price = quote
    ? '<p>Order total: ' + escape(order.money) + ' CNY</p><p>Merchant rate: 1 ' + escape(symbol) + ' = ' +
      escape(quote.cny_per_token) + ' CNY. Rounded up to six decimal places.</p>'
    : ''
  const instruction = cfg.live
    ? '<p>Use ' + escape(symbol) + ' only. Keep ' + escape(native) + ' for network fees.</p>' +
      (symbol === native ? '' : '<details><summary>Token contract</summary><code>' + escape(token) + '</code></details>')
    : '<p>Use test USDSP only. <a href="https://faucet.stapleport.com/app/" target="_blank" rel="noreferrer">Open test faucet</a></p>'
  const destination = active
    ? (cfg.checkout || cfg.mode === 'one-api' ? '' : '<p>Check the original store order first. This store does not send live order changes.</p>') +
      '<div id="destination" hidden><h2>Send to</h2><code class="address">' + escape(address) + '</code>' +
      '<button type="button" id="copy">Copy address</button>' + instruction +
      '<p>Pay once. If you already sent funds, wait for confirmation.</p><small>Pay before ' + new Date(expiresAt).toUTCString() + '</small></div>' +
      '<p id="warning">Refresh to verify this order. Enable JavaScript to view payment details.</p>' +
      guard(nonce, Math.min(20000, expiresAt - now))
    : ''
  const back = redemption
    ? '<p>One API redemption code</p><code class="address">' + escape(redemption) +
      '</code><p>Copy this private code, then <a href="' + escape(cfg.back) + '">redeem it in One API</a>.</p>'
    : row.state === 'paid' && order.redirect
    ? '<p><a href="' + escape(callback(row, cfg, true).href) + '">Return to store</a></p>' : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${polling ? '<meta http-equiv="refresh" content="20">' : ''}
<title>Checkout · Stapleport Collect</title>
<style>
body{color-scheme:dark;background:rgb(20 20 20);color:whitesmoke;font:1rem/1.55 system-ui;margin:0}
main{max-width:30rem;margin:4vh auto;padding:1.25rem;overflow-wrap:anywhere}
section{border:thin solid dimgrey;border-radius:.75rem;padding:1.25rem;background:rgb(29 29 29)}
h1{font-size:1.85rem;margin:0}h2,summary{font-size:1rem}summary{cursor:pointer}
small,footer{color:silver}a{color:aquamarine}strong{color:gold}
code{display:block;font-size:1rem}.address{color:aquamarine;user-select:all;padding:1rem;background:black;border-radius:.5rem}
</style></head><body><main><p>Stapleport Collect · ${network}</p>
${cfg.live ? '' : '<p><strong>Test only · No real funds or delivery</strong></p>'}
<section><small>${escape(order.name)}</small><h1>${escape(quote ? quote.token_amount : order.money)} ${cfg.type.toUpperCase()}</h1>${price}
<p>${status}</p>${destination}${back}
${polling ? '<p><a href="">Refresh status</a></p>' : ''}
</section><footer><p>Order ${escape(order.out_trade_no)}</p></footer></main></body></html>`
}

function guard(nonce, lifetime) {
  return `<script nonce="${nonce}">
const destination = document.getElementById('destination')
const warning = document.getElementById('warning')
const button = document.getElementById('copy')
const limit = ${lifetime}
const valid = () => !document.hidden && navigator.onLine && performance.now() < limit
function lock() {
  destination.hidden = true
  warning.hidden = false
  warning.textContent = 'Payment details paused. Refresh to check this order before paying.'
}
if (valid()) {
  warning.hidden = true
  destination.hidden = false
  setTimeout(lock, limit - performance.now())
} else lock()
addEventListener('pagehide', lock)
addEventListener('offline', lock)
document.addEventListener('visibilitychange', lock)
async function copy() {
  if (!valid() || destination.hidden || button.disabled) return
  button.disabled = true
  try {
    const response = await fetch('?copy', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) })
    const result = await response.json()
    if (!response.ok || result.payable !== true || result.address !== destination.querySelector('code').textContent ||
        destination.hidden || !valid()) return lock()
    await navigator.clipboard.writeText(result.address)
    button.textContent = 'Address copied'
  } catch {
    lock()
  } finally {
    button.disabled = false
  }
}
button.addEventListener('click', copy)
document.addEventListener('copy', event => {
  if (!getSelection()?.containsNode(destination.querySelector('code'), true)) return
  event.preventDefault()
  copy()
})
</script>`
}
