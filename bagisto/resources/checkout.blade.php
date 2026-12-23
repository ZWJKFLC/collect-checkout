<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Order #{{ $payment->order_id }} · Stapleport Collect</title>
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
h1{font:inherit;margin:50px 0 0}
#total{font-size:clamp(28px,4vw,42px);font-weight:650;letter-spacing:-1.5px;line-height:1.3}
#symbol{font-size:.62em;letter-spacing:-.5px}
p{margin:8px 0 0;color:#536563}
section p{color:#c1e1d8;margin:14px 0 32px}
#summary{margin-top:auto;border-top:1px solid #ffffff38;padding-top:18px}
#summary .row{flex-wrap:wrap}
#state{font-weight:650}
#state:before{content:"";display:inline-block;margin-right:10px;width:9px;height:9px;border-radius:50%;background:#9bf1bc}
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
<body data-reference="{{ $payment->reference }}" data-network="{{ $payment->network }}" data-token="{{ $payment->token }}" data-expiry="{{ $payment->expires_unix }}" data-status="{{ $statusUrl }}" data-invoicing="{{ $payment->test_invoices ? '1' : '0' }}">
<header>
<strong class="brand"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" rx="8" fill="#046450"/><path d="M21 8H11a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7" stroke="#abf9ce" fill="none" stroke-width="3"/></svg>Stapleport Collect</strong>
<a href="{{ $storeUrl }}">← Back to store</a>
</header>
<main>
<section>
<div id="network">{{ $payment->network === 'sp-testnet' ? 'Stapleport Testnet · 78756' : 'BNB Smart Chain · 56' }}</div>
<h1>Order #{{ $payment->order_id }}</h1>
<div id="total"><span id="amount">{{ $payment->amount }}</span> <span id="symbol">{{ $payment->network === 'sp-testnet' ? 'USDSP' : 'USDT' }}</span></div>
<p>{{ $payment->network === 'sp-testnet' ? ($payment->test_invoices ? 'Test coins only. Test invoicing is enabled. Keep extra USDSP for gas.' : 'Test coins only. This payment won’t trigger fulfillment. Keep extra USDSP for gas.') : 'Send only USDT on BNB Smart Chain (BEP-20). Keep BNB in your wallet for gas.' }}</p>
<div id="summary">
<div class="row"><span id="state" role="status">Checking payment…</span><time id="time" aria-label="Time remaining"></time></div>
<div id="received" hidden></div>
<div id="reference">Reference · {{ $payment->reference }}</div>
</div>
</section>
<article>
<noscript>Enable JavaScript to check this order before paying.</noscript>
<div id="actions" hidden>
<h2>Pay with your wallet</h2>
<p id="account">Connect a browser wallet to review the transfer.</p>
<button id="wallet">Connect wallet</button>
@if ($payment->network === 'sp-testnet')
<a id="faucet" href="https://faucet.stapleport.com/app/" target="_blank" rel="noopener noreferrer">Get free test USDSP ↗</a>
@endif
<div class="divider">Or transfer manually</div>
<div id="manual">
<canvas id="qr" width="148" height="148" aria-label="Scan the receiving address"></canvas>
<code id="address">{{ $payment->address }}</code>
</div>
<div class="row"><button class="secondary" id="copy">Copy address</button><button class="secondary" id="copyAmount">Copy amount</button></div>
<p>Send the exact amount once. This page checks for payment automatically.</p>
</div>
<div id="result" hidden>
<h2 id="headline"></h2>
<p id="detail"></p>
<button id="retry" hidden>Check again</button>
<a class="button" href="{{ $storeUrl }}">Return to store</a>
</div>
<a id="receipt" hidden target="_blank" rel="noopener noreferrer">View transaction ↗</a>
<p id="issue" role="alert"></p>
</article>
</main>
<footer>Always check the network, recipient and amount in your wallet before signing.</footer>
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
    const labels = {
        paid: testInvoice ? ['Test invoice issued', 'The store received your test payment and issued a test invoice.'] : ['Payment confirmed', 'The store has confirmed your payment.'],
        test_received: ['Test payment received', 'No goods will be delivered for this test order.'],
        expired: ['Payment window closed', 'Do not send funds. If you already paid, contact the store with your reference.'],
        review: ['Payment under review', 'Do not pay again. Contact the store with your reference.'],
        partial: ['Partial payment received', 'Do not send the full amount again. Contact the store with your reference and transfer details.'],
        submitted: ['Awaiting confirmation', 'Check your wallet for a pending request or transfer. Do not pay again.'],
        confirming: ['Checking a transfer', 'Do not pay again. Wait for confirmation or contact the store with your reference.'],
        unavailable: ['Status unavailable', 'Wait for verification before paying. We’ll retry automatically.'],
        invalid: ['Invalid payment details', 'Do not pay. Contact the store with your reference.']
    }
    let state = 'loading', account = '', busy = false, polling, sent = '', received = '', held = false
    let generation = 0, verified = -1, qrVisible = false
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
        put('wallet', busy ? 'Check your wallet…' : account ? 'Switch network & pay' : 'Connect wallet')
        put('account', !coordinated ? 'Automatic wallet payment requires Web Locks. Keep one checkout page open.' :
            account ? 'Connected · ' + account.slice(0, 6) + '…' + account.slice(-4) : 'Connect a browser wallet to review the transfer.')
        if (screen !== 'loading') {
            const [title, detail] = labels[screen] || ['Waiting for payment', '']
            put('state', title)
            put('headline', title)
            put('detail', detail)
        }
        byId('received').hidden = !received
        put('received', 'Received · ' + received + ' ' + symbol)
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
            if (data.reference !== reference || !['pending', 'confirming', 'review', 'expired', ...(test ? (testInvoice ? ['paid', 'test_received'] : ['test_received']) : ['paid'])].includes(data.state) ||
                typeof data.received !== 'string' || !/^\d+\.\d{2,18}$/.test(data.received)) throw Error()
            received = /[1-9]/.test(data.received) ? data.received : ''
            if (received || data.state === 'confirming') held = true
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
        }
    }
    function poll() {
        if (!document.hidden && ['loading', 'pending', 'confirming', 'unavailable'].includes(state)) return polling ||= check()
    }
    async function fresh() {
        if (polling) await polling
        if (byId('actions').hidden || held || sent || document.hidden) return false
        await poll()
        return state === 'pending' && !held && !sent && !document.hidden && verified === generation &&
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
            guard(provider?.request, 'Open this page in a wallet browser or transfer manually.')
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
            const changed = 'Wallet changed. Reconnect and verify the network.'
            guard(await call('eth_chainId') === chainId && provider === window.ethereum, changed)
            if (!account) {
                const [from] = await call('eth_requestAccounts')
                guard(valid(from), 'Select an account in your wallet.')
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
                guard(granted, 'This order is open in another wallet request. Check your wallet before continuing.')
                if (!await fresh()) return
                const checkedAt = Date.now()
                const [current] = await call('eth_accounts')
                const chain = await call('eth_chainId')
                guard(current?.toLowerCase() === from.toLowerCase() && chain === chainId && provider === window.ethereum, changed)
                guard(state === 'pending' && !polling && !held && !sent && !document.hidden && verified === generation &&
                    seconds() > 15 && Date.now() - checkedAt < 10000, 'Recheck the order before continuing.')
                sent = localStorage.getItem(lock)
                if (sent) return
                const pending = 'waiting:' + crypto.randomUUID()
                localStorage.setItem(lock, pending)
                attempt = pending
                sent = pending
                const request = call('eth_sendTransaction', [tx])
                draw()
                const hash = await request
                guard(validHash(hash), 'Check your wallet for a transaction.')
                sent = hash
                if (localStorage.getItem(lock) === attempt) localStorage.setItem(lock, hash)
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
            if (state === 'pending') put('issue', sent ? 'Verify the transaction in your wallet before taking further action.' :
                error?.code === 4001 ? 'Wallet request cancelled.' :
                error instanceof WalletError ? error.message : 'Check your wallet account, network and browser storage, then reconnect.')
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
                button.textContent = 'Copied'
                setTimeout(() => { button.textContent = original }, 1600)
            } catch {
                put('issue', 'Clipboard unavailable. Select the text and copy it manually.')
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
        generation++
        draw()
    }
    window.addEventListener('pagehide', invalidate)
    window.addEventListener('pageshow', () => poll())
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
    poll()
    setInterval(poll, 5000)
    setInterval(() => { if (state === 'pending') draw() }, 1000)
})()
</script>
</body>
</html>
