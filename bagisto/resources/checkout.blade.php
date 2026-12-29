@php
    $locale = collect([app()->getLocale(), app()->getFallbackLocale(), 'en'])
        ->first(fn ($code) => trans()->hasForLocale('stapleport::app.checkout_order', $code));
    $rtl = in_array($locale, ['ar', 'fa', 'he'], true);
    $order = trans('stapleport::app.checkout_order', ['order' => $payment->order_number], $locale);
    $messages = [
        'pending' => trans('stapleport::app.checkout_pending', [], $locale),
        'test_invoice' => trans('stapleport::app.checkout_test_invoice', [], $locale),
        'test_invoice_detail' => trans('stapleport::app.checkout_test_invoice_detail', [], $locale),
        'paid' => trans('stapleport::app.checkout_paid', [], $locale),
        'paid_detail' => trans('stapleport::app.checkout_paid_detail', [], $locale),
        'test_received' => trans('stapleport::app.checkout_test_received', [], $locale),
        'test_received_detail' => trans('stapleport::app.checkout_test_received_detail', [], $locale),
        'expiring' => trans('stapleport::app.checkout_expiring', [], $locale),
        'expiring_detail' => trans('stapleport::app.checkout_expiring_detail', [], $locale),
        'expired' => trans('stapleport::app.checkout_expired', [], $locale),
        'expired_detail' => trans('stapleport::app.checkout_expired_detail', [], $locale),
        'review' => trans('stapleport::app.checkout_review', [], $locale),
        'review_detail' => trans('stapleport::app.checkout_review_detail', [], $locale),
        'partial' => trans('stapleport::app.checkout_partial', [], $locale),
        'partial_detail' => trans('stapleport::app.checkout_partial_detail', [], $locale),
        'submitted' => trans('stapleport::app.checkout_submitted', [], $locale),
        'submitted_detail' => trans('stapleport::app.checkout_submitted_detail', [], $locale),
        'confirming' => trans('stapleport::app.checkout_confirming', [], $locale),
        'confirming_detail' => trans('stapleport::app.checkout_confirming_detail', [], $locale),
        'unavailable' => trans('stapleport::app.checkout_unavailable', [], $locale),
        'unavailable_detail' => trans('stapleport::app.checkout_unavailable_detail', [], $locale),
        'invalid' => trans('stapleport::app.checkout_invalid', [], $locale),
        'invalid_detail' => trans('stapleport::app.checkout_invalid_detail', [], $locale),
        'connect' => trans('stapleport::app.checkout_connect', [], $locale),
        'connect_hint' => trans('stapleport::app.checkout_connect_hint', [], $locale),
        'check_wallet' => trans('stapleport::app.checkout_check_wallet', [], $locale),
        'switch_pay' => trans('stapleport::app.checkout_switch_pay', [], $locale),
        'web_locks' => trans('stapleport::app.checkout_web_locks', [], $locale),
        'connected' => trans('stapleport::app.checkout_connected', [], $locale),
        'received' => trans('stapleport::app.checkout_received', [], $locale),
        'wallet_browser' => trans('stapleport::app.checkout_wallet_browser', [], $locale),
        'wallet_changed' => trans('stapleport::app.checkout_wallet_changed', [], $locale),
        'select_account' => trans('stapleport::app.checkout_select_account', [], $locale),
        'wallet_busy' => trans('stapleport::app.checkout_wallet_busy', [], $locale),
        'recheck' => trans('stapleport::app.checkout_recheck', [], $locale),
        'check_transaction' => trans('stapleport::app.checkout_check_transaction', [], $locale),
        'verify_transaction' => trans('stapleport::app.checkout_verify_transaction', [], $locale),
        'cancelled' => trans('stapleport::app.checkout_cancelled', [], $locale),
        'reconnect' => trans('stapleport::app.checkout_reconnect', [], $locale),
        'copied' => trans('stapleport::app.checkout_copied', [], $locale),
        'clipboard_unavailable' => trans('stapleport::app.checkout_clipboard_unavailable', [], $locale),
    ];
@endphp
<!doctype html>
<html lang="{{ str_replace('_', '-', $locale) }}" dir="{{ $rtl ? 'rtl' : 'ltr' }}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>{{ $order }} · Stapleport Collect</title>
<style nonce="{{ $nonce }}">
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:auto;max-width:1000px;padding:0 24px 40px;color:#142e30;background:#f4f6f3;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
header,.row,.brand,button,.button{display:flex;align-items:center;justify-content:space-between;gap:10px}
header{min-height:96px;flex-wrap:wrap;padding:16px 0}
.brand{font-size:21px;letter-spacing:-.8px}
a{color:#00654e;font-weight:600;text-underline-offset:4px}
main{display:grid;grid-template-columns:44% 56%;background:white;border-radius:26px;box-shadow:0 24px 64px #002e2212;overflow:hidden}
section,article{padding:clamp(22px,4vw,42px);min-width:0;display:flex;flex-direction:column}
section{background:linear-gradient(145deg,#094c40,#102c2e);color:white}
#network,time{color:#abf9ce;font:600 14px/1.5 ui-monospace,monospace}
[dir=rtl] #network,[dir=rtl] #total{text-align:right}
h1{font:inherit;margin:50px 0 0}
#total{font-size:clamp(28px,4vw,42px);font-weight:650;letter-spacing:-1.5px;line-height:1.3}
#symbol{font-size:.62em;letter-spacing:-.5px}
p{margin:8px 0 0;color:#536563}
section p{color:#c1e1d8;margin:14px 0 32px}
#summary{margin-top:auto;border-top:1px solid #ffffff38;padding-top:18px}
#summary .row{flex-wrap:wrap}
#state{font-weight:650}
#state:before{content:"";display:inline-block;margin-inline-end:10px;width:9px;height:9px;border-radius:50%;background:#9bf1bc}
#reference,#received{color:#c1e1d8;font-size:13px;margin-top:8px}
article{justify-content:center}
h2{font-size:24px;letter-spacing:-.7px;margin:0}
button,.button{cursor:pointer;justify-content:center;background:#046450;border:0;color:white;border-radius:12px;min-height:48px;font:inherit;font-weight:650;text-decoration:none;width:100%;margin-top:18px;padding:10px}
button:hover,.button:hover{filter:brightness(.91)}
button:disabled{opacity:.6;cursor:wait}
#faucet,#receipt{display:block;width:fit-content;margin:12px auto 0}
.divider{text-align:center;display:flex;align-items:center;gap:12px;font-size:14px;color:#536563;margin:24px 0 14px}
.divider:before,.divider:after{content:"";height:1px;background:#dbe6e0;flex:1}
#address{display:block;user-select:all;font:15px/1.55 ui-monospace,monospace;word-break:break-all}
#manual{display:grid;grid-template-columns:148px minmax(0,1fr);align-items:center;gap:12px}
#qr{display:block;max-width:100%;height:auto;justify-self:center;image-rendering:pixelated}
@media(max-width:460px){#manual{grid-template-columns:1fr;gap:4px}}
.secondary{background:#e9f3ee;color:#074334;font-size:14px;margin-top:12px;min-height:44px}
#issue{color:#953904}
#issue:empty{display:none}
footer{text-align:center;font-size:13px;color:#526563;padding-top:20px}
@media(max-width:760px){
body{max-width:560px;padding:0 14px 28px}
header{min-height:68px;font-size:13px}
.brand{font-size:18px;gap:6px}
main{display:block;border-radius:20px}
h1{margin-top:16px}
section p{margin:8px 0 16px}
#summary{padding-top:12px}
h2{font-size:21px}
}
</style>
</head>
<body data-checked-at="{{ (int) ($payment->checked_unix ?? 0) * 1000 }}" data-reference="{{ $payment->reference }}" data-network="{{ $payment->network }}" data-token="{{ $payment->token }}" data-expiry="{{ $payment->expires_unix }}" data-status="{{ $statusUrl }}" data-invoicing="{{ $payment->test_invoices ? '1' : '0' }}">
<header>
<strong class="brand" dir="ltr"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="8" fill="#046450"/><path d="M21 8H11a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7" stroke="#abf9ce" fill="none" stroke-width="3"/></svg>Stapleport Collect</strong>
<a href="{{ $storeUrl }}">{{ $rtl ? '→' : '←' }} {{ trans('stapleport::app.checkout_back', [], $locale) }}</a>
</header>
<main>
<section>
<div id="network" dir="ltr">{{ $payment->network === 'sp-testnet' ? 'Stapleport Testnet · 78756' : 'BNB Smart Chain · 56' }}</div>
<h1>{{ $order }}</h1>
<div id="total" dir="ltr"><span id="amount">{{ $payment->amount }}</span> <span id="symbol">{{ $payment->network === 'sp-testnet' ? 'USDSP' : 'USDT' }}</span></div>
<p>{{ $payment->network === 'sp-testnet' ? ($payment->test_invoices ? trans('stapleport::app.checkout_test_invoice_notice', [], $locale) : trans('stapleport::app.checkout_test_notice', [], $locale)) : trans('stapleport::app.checkout_bsc_notice', [], $locale) }}</p>
<div id="summary">
<div class="row"><span id="state" role="status">{{ trans('stapleport::app.checkout_checking', [], $locale) }}</span><time id="time" dir="ltr" aria-label="{{ trans('stapleport::app.checkout_time_left', [], $locale) }}"></time></div>
<div id="received" hidden></div>
<div id="reference">{{ trans('stapleport::app.checkout_reference', ['reference' => $payment->reference], $locale) }}</div>
</div>
</section>
<article>
<noscript>{{ trans('stapleport::app.checkout_javascript', [], $locale) }}</noscript>
<div id="actions" hidden>
<h2>{{ trans('stapleport::app.checkout_pay_with_wallet', [], $locale) }}</h2>
<p id="account">{{ trans('stapleport::app.checkout_connect_hint', [], $locale) }}</p>
<button id="wallet">{{ trans('stapleport::app.checkout_connect', [], $locale) }}</button>
@if ($payment->network === 'sp-testnet')
<a id="faucet" href="https://faucet.stapleport.com/app/" target="_blank" rel="noopener noreferrer">{{ trans('stapleport::app.checkout_faucet', [], $locale) }} ↗</a>
@endif
<div class="divider">{{ trans('stapleport::app.checkout_manual', [], $locale) }}</div>
<div id="manual">
<canvas id="qr" width="148" height="148" aria-label="{{ trans('stapleport::app.checkout_scan', [], $locale) }}"></canvas>
<code id="address" dir="ltr">{{ $payment->address }}</code>
</div>
<div class="row"><button class="secondary" id="copy">{{ trans('stapleport::app.checkout_copy_address', [], $locale) }}</button><button class="secondary" id="copyAmount">{{ trans('stapleport::app.checkout_copy_amount', [], $locale) }}</button></div>
<p>{{ trans('stapleport::app.checkout_exact_amount', [], $locale) }}</p>
</div>
<div id="result" hidden>
<h2 id="headline"></h2>
<p id="detail"></p>
<button id="retry" hidden>{{ trans('stapleport::app.checkout_retry', [], $locale) }}</button>
<a class="button" href="{{ $storeUrl }}">{{ trans('stapleport::app.checkout_return', [], $locale) }}</a>
</div>
<a id="receipt" hidden target="_blank" rel="noopener noreferrer">{{ trans('stapleport::app.checkout_transaction', [], $locale) }} ↗</a>
<p id="issue" role="alert"></p>
</article>
</main>
<footer>{{ trans('stapleport::app.checkout_signing_notice', [], $locale) }}</footer>
<script nonce="{{ $nonce }}">
(() => {
    const byId = id => document.getElementById(id)
    const put = (id, value) => { byId(id).textContent = value }
    const {network, token, expiry, status, reference} = document.body.dataset
    const address = byId('address').textContent
    const amount = byId('amount').textContent
    const test = network === 'sp-testnet'
    const testInvoice = test && document.body.dataset.invoicing === '1'
    const symbol = byId('symbol').textContent
    const chainId = test ? '0x133a4' : '0x38'
    const explorer = test ? 'https://blockscan-test.stapleport.com' : 'https://bscscan.com'
    const zero = '0x' + '0'.repeat(40)
    const usdt = '0x55d398326f99059fF775485246999027B3197955'
    const valid = value => /^0x[0-9a-f]{40}$/i.test(value) && value.toLowerCase() !== zero
    const lock = 'collect:sent:' + network + ':' + address.toLowerCase()
    const coordinated = typeof navigator.locks?.request === 'function'
    const validHash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)
    const seconds = () => Math.ceil(Number(expiry) - Date.now() / 1000)
    const messages = @js($messages);
    const ltr = value => document.documentElement.dir === 'rtl' ? '\u2066' + value + '\u2069' : value
    let state = 'loading', account = '', busy = false, polling, sent = '', received = '', held = false
    let generation = 0, verified = -1, qrVisible = false, timer
    function draw() {
        const active = state === 'pending'
        const screen = active && received ? 'partial' : active && sent ? 'submitted' : active && seconds() <= 15 ? 'expired' : state
        const show = screen === 'pending' && !document.hidden && verified === generation
        byId('actions').hidden = !show
        if (qrVisible !== show) {
            if (show) drawAddressQR()
            else byId('qr').width = 148
            qrVisible = show
        }
        byId('result').hidden = screen === 'pending' || screen === 'loading'
        byId('retry').hidden = screen !== 'unavailable'
        byId('wallet').hidden = !coordinated
        byId('wallet').disabled = busy
        put('wallet', busy ? messages.check_wallet : account ? messages.switch_pay : messages.connect)
        put('account', !coordinated ? messages.web_locks :
            account ? messages.connected.replace(':account', ltr(account.slice(0, 6) + '…' + account.slice(-4))) : messages.connect_hint)
        if (screen !== 'loading') {
            const key = screen === 'paid' && testInvoice ? 'test_invoice' : screen
            put('state', messages[key])
            put('headline', messages[key])
            put('detail', messages[key + '_detail'] || '')
        }
        byId('received').hidden = !received
        put('received', messages.received.replace(':amount', ltr(received + ' ' + symbol)))
        const s = seconds()
        put('time', screen === 'pending' ? [Math.floor(s / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':') : '')
        if (validHash(sent)) {
            byId('receipt').href = explorer + '/tx/' + sent
            byId('receipt').hidden = false
        }
    }
    async function check() {
        const started = generation
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 10000)
        try {
            const response = await fetch(status, {mode:'same-origin', redirect:'error', cache:'no-store', headers:{Accept:'application/json'}, signal:controller.signal})
            if (!response.ok) throw Error()
            const data = await response.json()
            if (controller.signal.aborted || data.reference !== reference || !['pending', 'confirming', 'review', 'expiring', 'expired', ...(test ? (testInvoice ? ['paid', 'test_received'] : ['test_received']) : ['paid'])].includes(data.state) ||
                typeof data.received !== 'string' || !/^\d+\.\d{2,18}$/.test(data.received)) throw Error()
            received = /[1-9]/.test(data.received) ? data.received : ''
            if (received || data.state === 'confirming' || data.state === 'expiring') held = true
            if (data.state === 'pending' && !received && (held || data.payable !== true)) throw Error()
            state = data.state
            verified = started
            if (state !== 'pending') put('issue', '')
        } catch {
            state = 'unavailable'
        } finally {
            clearTimeout(timeout)
            polling = null
            draw()
            schedule(started === generation ? 5000 : 0)
        }
    }
    function canPoll() {
        return !document.hidden && ['loading', 'pending', 'confirming', 'expiring', 'unavailable'].includes(state)
    }
    function schedule(delay) {
        clearTimeout(timer)
        if (!polling && canPoll()) timer = setTimeout(poll, delay)
    }
    function poll() {
        clearTimeout(timer)
        if (canPoll()) return polling ||= Promise.resolve().then(check)
    }
    async function fresh() {
        const started = generation
        if (polling) await polling
        if (started !== generation || byId('actions').hidden || held || sent || document.hidden) return false
        await poll()
        return started === generation && state === 'pending' && !held && !sent && !document.hidden && verified === generation &&
            seconds() > 15 && !localStorage.getItem(lock)
    }
    class WalletError extends Error {}
    function guard(condition, message) {
        if (!condition) throw new WalletError(message)
    }
    async function pay() {
        if (!coordinated || busy || byId('actions').hidden) return
        busy = true
        put('issue', '')
        draw()
        const provider = window.ethereum
        const call = (method, params = []) => provider.request({method, params})
        let attempt = ''
        try {
            guard(provider?.request, messages.wallet_browser)
            if (await call('eth_chainId') !== chainId) {
                try {
                    await call('wallet_switchEthereumChain', [{chainId}])
                } catch (error) {
                    if (error.code !== 4902) throw error
                    const currency = test ? 'USDSP' : 'BNB'
                    await call('wallet_addEthereumChain', [{
                        chainId, chainName:test ? 'Stapleport Testnet' : 'BNB Smart Chain Mainnet',
                        nativeCurrency:{name:currency, symbol:currency, decimals:18},
                        rpcUrls:[test ? 'https://rpc-test.stapleport.com' : 'https://bsc-dataseed1.bnbchain.org'],
                        blockExplorerUrls:[explorer]
                    }])
                    await call('wallet_switchEthereumChain', [{chainId}])
                }
            }
            const changed = messages.wallet_changed
            guard(await call('eth_chainId') === chainId && provider === window.ethereum, changed)
            if (!account) {
                const [from] = await call('eth_requestAccounts')
                guard(valid(from), messages.select_account)
                const [current] = await call('eth_accounts')
                guard(current?.toLowerCase() === from.toLowerCase() && await call('eth_chainId') === chainId &&
                    provider === window.ethereum, changed)
                account = from
                return
            }
            const from = account
            const units = (BigInt(amount.replace('.', '')) * 10n ** 16n).toString(16)
            const tx = test ? {from, chainId, to:address, value:'0x' + units} : {
                from, chainId, to:usdt, value:'0x0',
                data:'0xa9059cbb' + address.slice(2).toLowerCase().padStart(64, '0') + units.padStart(64, '0')
            }
            await navigator.locks.request(lock, {ifAvailable: true}, async granted => {
                guard(granted, messages.wallet_busy)
                if (!await fresh()) return
                // A scheduled poll must not invalidate the post-click check while the
                // wallet reads its account and chain. A page change still invalidates it.
                clearTimeout(timer)
                const checkedAt = performance.now()
                const checkedGeneration = generation
                let watchdog
                try {
                    const limit = new Promise((_, reject) => {
                        watchdog = setTimeout(() => reject(new WalletError(messages.recheck)), 10000)
                    })
                    const [current] = await Promise.race([call('eth_accounts'), limit])
                    const chain = await Promise.race([call('eth_chainId'), limit])
                    guard(current?.toLowerCase() === from.toLowerCase() && chain === chainId && provider === window.ethereum, changed)
                } finally {
                    clearTimeout(watchdog)
                    schedule(5000)
                }
                guard(state === 'pending' && !polling && !held && !sent && !document.hidden && verified === generation &&
                    generation === checkedGeneration && seconds() > 15 && performance.now() - checkedAt < 10000, messages.recheck)
                sent = localStorage.getItem(lock)
                if (sent) return
                const pending = 'waiting:' + crypto.randomUUID()
                localStorage.setItem(lock, pending)
                attempt = pending
                sent = pending
                const request = call('eth_sendTransaction', [tx])
                draw()
                const hash = await request
                guard(validHash(hash), messages.check_transaction)
                sent = hash
                if (localStorage.getItem(lock) === attempt) localStorage.setItem(lock, hash)
                poll()
            })
        } catch (error) {
            account = ''
            if (attempt) {
                try {
                    if (localStorage.getItem(lock) === attempt) {
                        const hash = [error?.hash, error?.transactionHash, error?.data?.transactionHash, error?.receipt?.transactionHash].find(validHash)
                        if (hash) {
                            sent = hash
                            localStorage.setItem(lock, hash)
                        } else if (error?.code === 4001 && !error.hash && !error.transactionHash && !error.data &&
                            !error.receipt && !error.cause && !/0x[0-9a-f]{64}/i.test(error.message || '')) {
                            localStorage.removeItem(lock)
                            sent = ''
                        }
                    }
                } catch { sent ||= attempt }
            }
            if (!sent && state === 'pending') {
                invalidate()
                if (polling) await polling
                await poll()
            }
            if (state === 'pending') put('issue', sent ? messages.verify_transaction :
                error?.code === 4001 ? messages.cancelled :
                error instanceof WalletError ? error.message : messages.reconnect)
        } finally {
            busy = false
            draw()
        }
    }
    function copy(id, value) {
        const button = byId(id)
        const original = button.textContent
        button.onclick = async () => {
            try {
                if (busy || !await fresh()) return
                await navigator.clipboard.writeText(value)
                button.textContent = messages.copied
                setTimeout(() => { button.textContent = original }, 1600)
            } catch {
                put('issue', messages.clipboard_unavailable)
            }
        }
    }
    function drawAddressQR() {
        const modules = Array.from({length:29}, () => Array(29).fill(null))
        function square(x, y, radius, dark) {
            for (let j = -radius; j <= radius; j++) {
                for (let i = -radius; i <= radius; i++) {
                    if (modules[y+j] && x+i >= 0 && x+i < 29) modules[y+j][x+i] = dark(Math.max(Math.abs(i), Math.abs(j)))
                }
            }
        }
        for (let i = 8; i < 21; i++) modules[6][i] = modules[i][6] = !(i % 2)
        for (const [x,y] of [[3,3],[25,3],[3,25]]) square(x, y, 4, r => r < 2 || r === 3)
        square(22, 22, 2, r => r !== 1)
        const formatLowMaskZero = 0x77c4
        for (let i = 0; i < 15; i++) {
            const bit = Boolean(formatLowMaskZero & (1 << i))
            modules[i < 6 ? i : i < 8 ? i+1 : 14+i][8] = bit
            modules[8][i < 8 ? 28-i : i === 8 ? 7 : 14-i] = bit
        }
        modules[21][8] = true
        const words = [0x40 | (address.length >> 4), address.length << 4 & 255]
        for (const char of address) {
            const byte = char.charCodeAt(0)
            words[words.length-1] |= byte >> 4
            words.push(byte << 4 & 255)
        }
        while (words.length < 55) words.push(words.length % 2 ? 0x11 : 0xec)
        function multiply(a, b) {
            let result = 0
            while (b) {
                if (b & 1) result ^= a
                a = (a << 1) ^ (a & 128 ? 0x11d : 0)
                b >>= 1
            }
            return result
        }
        const divisor = [1]
        for (let i = 0, root = 1; i < 15; i++, root = multiply(root, 2)) {
            divisor.push(0)
            for (let j = i+1; j > 0; j--) divisor[j] ^= multiply(divisor[j-1], root)
        }
        const parity = Array(15).fill(0)
        for (const byte of words) {
            const factor = byte ^ parity.shift()
            parity.push(0)
            for (let j = 0; j < 15; j++) parity[j] ^= multiply(divisor[j+1], factor)
        }
        words.push(...parity)
        let index = 0
        for (let right = 28, up = true; right > 0; right -= 2, up = !up) {
            if (right === 6) right--
            for (let step = 0; step < 29; step++) {
                const y = up ? 28-step : step
                for (let x = right; x > right-2; x--) {
                    if (modules[y][x] !== null) continue
                    const bit = (words[index >> 3] >> (7 - index % 8)) & 1
                    modules[y][x] = bit ^ ((x+y) % 2 === 0)
                    index++
                }
            }
        }
        const context = byId('qr').getContext('2d')
        if (!context) return
        context.fillStyle = '#fff'
        context.fillRect(0, 0, 148, 148)
        context.fillStyle = '#102c2e'
        modules.forEach((row, y) => row.forEach((dark, x) => {
            if (dark) context.fillRect(16+x*4, 16+y*4, 4, 4)
        }))
    }
    if (window.top !== window.self || !valid(address) || !/^\d+\.\d{2}$/.test(amount) || Number(amount) <= 0 ||
        amount.length > 62 || !Number.isSafeInteger(Number(expiry)) || !status ||
        !(test ? token === zero : network === 'bsc' && token.toLowerCase() === usdt.toLowerCase())) {
        state = 'invalid'
        draw()
        return
    }
    function invalidate() {
        clearTimeout(timer)
        generation++
        draw()
    }
    window.addEventListener('pagehide', invalidate)
    window.addEventListener('pageshow', event => { if (event.persisted) poll() })
    document.addEventListener('visibilitychange', () => {
        invalidate()
        poll()
    })
    try { sent = localStorage.getItem(lock) } catch {
        state = 'invalid'
        draw()
        return
    }
    window.addEventListener('storage', event => {
        if (event.key === lock) {
            if (event.newValue) {
                sent = event.newValue
                draw()
            } else if (event.oldValue?.startsWith('waiting:') && event.oldValue === sent && !localStorage.getItem(lock)) {
                sent = ''
                invalidate()
                poll()
            }
        }
    })
    copy('copy', address)
    copy('copyAmount', amount)
    byId('wallet').onclick = pay
    byId('retry').onclick = poll
    // Count a fresh server check as the first poll. A click always starts its own
    // check. Restores, clock skew and pending submissions require an immediate read.
    const age = Date.now() - Number(document.body.dataset.checkedAt)
    const navigation = performance.getEntriesByType('navigation')[0]
    if (!sent && !document.hidden && navigation?.type === 'navigate' && age >= 0 && age < 2000) {
        state = 'pending'
        verified = generation
        draw()
        schedule(5000 - age)
    } else {
        poll()
    }
    setInterval(() => { if (state === 'pending') draw() }, 1000)
})()
</script>
</body>
</html>
