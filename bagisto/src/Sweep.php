<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

final class Sweep
{
    public static function page(Gateway $gateway, object $payment): string
    {
        Gateway::check(preg_match('/^[0-9a-f]{32}$/D', $payment->reference)
            && preg_match('/^0x[0-9a-f]{64}$/D', $payment->path)
            && $payment->network === $gateway->network
            && $payment->treasury === $gateway->treasury
            && $payment->hub === $gateway->hub
            && $payment->token === $gateway->token);
        $snapshot = $gateway->snapshot($payment->path, $payment);
        Gateway::check($snapshot['address'] === $payment->address);
        if ($snapshot['balance'] === '0') {
            throw new \UnexpectedValueException('Empty channel.');
        }
        $config = [
            'reference' => $payment->reference,
            'path' => $payment->path,
            'address' => $payment->address,
            'balance' => $snapshot['balance'],
            'block' => $snapshot['block'],
            'hash' => $snapshot['hash'],
            'chain' => $gateway->chainId,
            'treasury' => $gateway->treasury,
            'hub' => $gateway->hub,
            'collectLogic' => match ($gateway->chainId) {
                56 => '0xf9529450a9f48acbe94796bf5ebf1d0c44f638e9',
                78756 => '0x9b894fb82af211dc4fcddbca38471e7a2aa7c95f',
            },
            'token' => $gateway->token,
            'asset' => strtoupper($gateway->asset),
        ];

        return str_replace('__CONFIG__', json_encode($config, JSON_THROW_ON_ERROR | JSON_HEX_TAG), <<<'HTML'
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Manual sweep · Bagisto</title>
<style>
body{margin:auto;max-width:46rem;padding:1rem;color:#142d39;background:#f4f8fa;font:1rem/1.45 system-ui;overflow-wrap:anywhere}
main{padding:clamp(1rem,3vw,2rem);background:white;border:1px solid #ccdbe3;border-radius:1rem}
h1{font-size:1.6rem;margin:0}dl{display:grid;grid-template-columns:9rem 1fr;gap:.45rem}
dt{color:#425c6a}dd{margin:0;font: .94rem/1.5 monospace}
button{padding:.75rem 1rem;margin:.25rem 0;background:#095d56;color:white;border:0;border-radius:.5rem;cursor:pointer;font:inherit}
button:disabled{background:#e0e8eb;color:#526672;cursor:default}
#status{font-weight:600}#status.error{color:#a32a13}
@media(max-width:36rem){dl{display:block}dd{margin-bottom:.6rem}button{width:100%}}
</style>
<main>
<h1>Manual sweep · collectLean</h1>
<p id="network"></p>
<dl id="order"></dl>
<details><summary>Contract and channel details</summary><dl id="details"></dl></details>
<p>Check the treasury and contract against your store settings. This call sends the full channel balance to the treasury with zero protocol fee and no gas reimbursement. The signer pays network gas separately, even if the transaction fails.</p>
<p>Later deposits, another sweep or a contract upgrade can change the result. Never enter a private key or seed phrase here.</p>
<dl id="estimate"></dl>
<button id="preview">Connect &amp; simulate</button>
<button id="send" disabled>Review sweep in wallet</button>
<p role="status" id="status"></p>
</main>
<script>
'use strict'
const config = __CONFIG__
const el = id => document.getElementById(id)
const wallet = window.ethereum
const native = config.chain === 56 ? 'BNB' : 'USDSP'
const chainId = '0x' + config.chain.toString(16)
const word = value => value.slice(2).padStart(64, '0')
const owner = word(config.treasury)
const path = word(config.path)
const collectLean = '0xd8af2e8f'
const data = collectLean + [owner,word(config.token),word('0xc0'),
    word('0x0'),word('0x0'),word('0x0'),word('0x1'),path].join('')
const scale = 10n ** 18n
function amount(value, symbol = config.asset) {
    const decimal = (value % scale).toString().padStart(18,'0').replace(/0+$/, '')
    return String(value / scale) + (decimal ? '.' + decimal : '') + ' ' + symbol
}
function display(id, rows) {
    el(id).replaceChildren()
    for (const [label, value] of Object.entries(rows)) {
        const key = document.createElement('dt')
        key.textContent = label
        const item = document.createElement('dd')
        item.textContent = value
        el(id).append(key, item)
    }
}
el('network').textContent = config.chain === 56 ? 'BNB Smart Chain · 56 · Real funds' : 'Stapleport Testnet · 78756 · Test funds only'
display('order', {Reference: config.reference, Channel: config.address, Treasury: config.treasury, 'Finalized balance': amount(BigInt(config.balance))})
display('details', {Contract: config.hub, 'Expected logic': config.collectLogic, Asset: config.chain === 56 ? config.token : 'Native USDSP', Path: config.path, 'Call data': data})
function check(ok, reason = 'Invalid wallet RPC response. Check your network and retry.') {
    if (!ok) throw new Error(reason)
}
async function rpc(method, params = []) {
    check(wallet?.request, 'No wallet found. Allow local file access in your wallet or open this page on localhost.')
    try {
        return await wallet.request({method, params})
    } catch (error) {
        throw new Error(error.code === 4001 ? 'Wallet request declined.' : method + ' failed. Check the wallet, network and sweep permissions.')
    }
}
function quantity(value) {
    check(typeof value === 'string' && /^0x[0-9a-f]{1,64}$/i.test(value))
    return BigInt(value)
}
async function identity(method) {
    const [from] = await rpc(method)
    check(/^0x[0-9a-f]{40}$/i.test(from), 'Connect an authorized wallet.')
    check(quantity(await rpc('eth_chainId')) === BigInt(config.chain), 'Switch the wallet to chain ' + config.chain + ' and simulate again.')
    return from.toLowerCase()
}
async function simulate(from) {
    const block = await rpc('eth_blockNumber')
    check(quantity(block) >= quantity(config.block), 'Wallet RPC is behind the finalized payment.')
    const anchor = await rpc('eth_getBlockByNumber', [config.block, false])
    check(anchor?.hash === config.hash, 'Finalized block mismatch. Verify the wallet network and regenerate this page.')
    async function read(input, count, to = config.hub) {
        const result = await rpc('eth_call', [{to, data: input}, block])
        check(typeof result === 'string' && result.length === 2 + count * 64 && /^0x[0-9a-f]+$/i.test(result))
        return result.slice(2).match(/.{64}/g).map(v => BigInt('0x' + v))
    }
    const [channel] = await read('0xe79bd9dd' + owner + path, 1)
    check(channel === BigInt(config.address), 'Unexpected channel. Verify the store configuration.')
    const gross = config.chain === 56
        ? (await read('0x70a08231' + word(config.address), 1, config.token))[0]
        : quantity(await rpc('eth_getBalance', [config.address, block]))
    check(gross > 0n && gross === BigInt(config.balance), 'Channel balance changed. Check prior sweeps and regenerate this page.')
    const [logic] = await read('0x9ccfa66f' + collectLean.slice(2).padEnd(64, '0'), 1)
    check(logic === BigInt(config.collectLogic), 'The collectLean contract has changed or is unavailable. Stop and verify the deployment before upgrading the plugin.')
    const tx = {from, to: config.hub, value: '0x0', data}
    check(await rpc('eth_call', [tx, 'latest']) === '0x', 'Unexpected sweep simulation result.')
    const gas = quantity(await rpc('eth_estimateGas', [tx]))
    const price = quantity(await rpc('eth_gasPrice'))
    const cost = gas * price
    check(gas > 0n)
    display('estimate', {Signer: from, 'Protocol fee': amount(0n), 'Treasury net': amount(gross),
        'Estimated gas': gas + ' units', 'Network cost': amount(cost, native)})
    check(quantity(await rpc('eth_getBalance', [from, 'latest'])) >= cost, 'Insufficient ' + native + ' for gas.')
    return {tx, cost}
}
let quote
let busy = false
let submitted = false
async function run(send) {
    if (busy || submitted || (send && !quote)) return
    busy = true
    el('send').disabled = el('preview').disabled = true
    const previous = quote
    quote = null
    const status = el('status')
    status.className = ''
    status.textContent = 'Checking wallet and simulating…'
    display('estimate', {})
    try {
        const from = await identity(send ? 'eth_accounts' : 'eth_requestAccounts')
        const next = await simulate(from)
        check(from === await identity('eth_accounts'), 'Wallet changed. Simulate again.')
        if (!send || previous.tx.from !== from || previous.cost < next.cost) {
            quote = next
            status.textContent = send ? 'Estimate or account changed. Review the new figures before continuing.' : 'Simulation passed. Review the estimates and verify the final gas charge in your wallet.'
            return
        }
        submitted = true
        status.textContent = 'Check the contract, chain and zero transfer value in your wallet.'
        const hash = await rpc('eth_sendTransaction', [{...next.tx, chainId}])
        check(/^0x[0-9a-f]{64}$/i.test(hash))
        status.textContent = 'Submitted ' + hash + '. Check the receipt and treasury balance before retrying. Submission does not confirm settlement.'
    } catch (error) {
        status.className = 'error'
        status.textContent = submitted ? 'Submission unconfirmed. Check wallet history before reloading or retrying.' : error.message
    } finally {
        busy = false
        el('preview').disabled = submitted
        el('send').disabled = !quote
    }
}
el('preview').onclick = () => run(false)
el('send').onclick = () => run(true)
</script>
</html>
HTML);
    }
}
