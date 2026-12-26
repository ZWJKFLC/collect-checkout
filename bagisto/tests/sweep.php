<?php

declare(strict_types=1);

use Stapleport\Bagisto\Gateway;
use Stapleport\Bagisto\Sweep;

require_once __DIR__.'/../src/Gateway.php';
require_once __DIR__.'/../src/Sweep.php';

function sweepFixture(string $network): array
{
    $gateway = new class($network, '0x'.str_repeat('a', 40), 'https://example.org/private-rpc') extends Gateway {
        public string $balance = '1000000000000000001';

        public function snapshot(string $path, ?object $saved = null): array
        {
            self::check($path === $saved->path);

            return [
                'address' => '0x'.str_repeat('b', 40),
                'balance' => $this->balance,
                'block' => '0x20',
                'hash' => '0x'.str_repeat('c', 64),
            ];
        }
    };
    $row = (object) [
        'reference' => str_repeat('1', 32),
        'address' => '0x'.str_repeat('b', 40),
        'path' => '0x'.str_repeat('d', 64),
        'hub' => $gateway->hub,
        'token' => $gateway->token,
        'treasury' => $gateway->treasury,
        'network' => $network,
    ];

    return [$gateway, $row];
}

function rejectSweep(Gateway $gateway, object $row): void
{
    try {
        Sweep::page($gateway, $row);
    } catch (UnexpectedValueException) {
        return;
    }
    throw new RuntimeException('Accepted an invalid sweep.');
}

$pages = [];
foreach (['sp-testnet', 'bsc'] as $network) {
    [$gateway, $row] = sweepFixture($network);
    $html = Sweep::page($gateway, $row);
    Gateway::check(! str_contains($html, 'private-rpc') && preg_match('~<script>(.*)</script>~s', $html, $matches));
    $pages[] = $matches[1];
    foreach (array_keys((array) $row) as $field) {
        $bad = clone $row;
        $bad->$field = '</script>';
        rejectSweep($gateway, $bad);
    }
    $gateway->balance = '0';
    rejectSweep($gateway, $row);
}

$script = <<<'JS'
const assert = require('node:assert/strict')
const vm = require('node:vm')
const encode = (...values) => '0x' + values.map(value => BigInt(value).toString(16).padStart(64,'0')).join('')
async function exercise(source, chain) {
    const nodes = {}
    const document = {
        getElementById(id) {
            return nodes[id] ??= {append(...items){this.rows.push(...items)},replaceChildren(){this.rows=[]}}
        },
        createElement(){return {}}
    }
    const expectedLogic = chain === 56 ? '0xf9529450a9f48acbe94796bf5ebf1d0c44f638e9' : '0x9b894fb82af211dc4fcddbca38471e7a2aa7c95f'
    let current = 1, gas = 0n, balance = 1000000000000000001n, fail = false, logic = expectedLogic, price = '0x12'
    const sends = []
    const simulations = []
    const unexpected = []
    const account = '0x' + 'e'.repeat(40)
    const ethereum = {async request({method, params}) {
        switch (method) {
            case 'eth_requestAccounts': case 'eth_accounts': return [account]
            case 'eth_chainId': return '0x' + current.toString(16)
            case 'eth_blockNumber': return '0x22'
            case 'eth_getBlockByNumber': return {hash:'0x' + 'c'.repeat(64)}
            case 'eth_getBalance': return encode(params[0] === account ? gas : balance)
            case 'eth_estimateGas': return '0x50000'
            case 'eth_gasPrice': return price
            case 'eth_sendTransaction': sends.push(params[0]); return '0x' + 'f'.repeat(64)
            case 'eth_call':
                switch (params[0].data.slice(0,10)) {
                    case '0xe79bd9dd': return encode('0x' + 'b'.repeat(40))
                    case '0x70a08231': return encode(balance)
                    case '0x9ccfa66f':
                        assert.equal(params[0].data,'0x9ccfa66f' + 'd8af2e8f'.padEnd(64,'0'))
                        return encode(logic)
                    case '0xd8af2e8f':
                        simulations.push(params[0].data)
                        if (fail) throw Error('Route unavailable')
                        return '0x'
                    default: unexpected.push(params[0].data)
                }
        }
        throw Error(method)
    }}
    vm.runInNewContext(source, {document,window:{ethereum}})
    await nodes.preview.onclick()
    assert.match(nodes.status.textContent,/Switch/)
    current = chain
    await nodes.preview.onclick()
    assert.match(nodes.status.textContent,/Insufficient/)
    gas = 10n**18n
    logic = 0
    await nodes.preview.onclick()
    assert.match(nodes.status.textContent,/collectLean contract/)
    assert.equal(nodes.send.disabled,true)
    logic = expectedLogic
    fail = true
    await nodes.preview.onclick()
    assert.match(nodes.status.textContent,/eth_call failed/)
    assert.equal(nodes.send.disabled,true)
    fail = false
    await nodes.preview.onclick()
    assert.equal(nodes.send.disabled,false)
    const asset = chain === 56 ? 'USDT' : 'USDSP'
    assert.equal(nodes.estimate.rows[3].textContent,'0 ' + asset)
    assert.equal(nodes.estimate.rows[5].textContent,'1.000000000000000001 ' + asset)
    logic = '0x' + '9'.repeat(40)
    await nodes.send.onclick()
    assert.match(nodes.status.textContent,/collectLean contract/)
    assert.equal(nodes.send.disabled,true)
    logic = expectedLogic
    await nodes.preview.onclick()
    fail = true
    await nodes.send.onclick()
    assert.match(nodes.status.textContent,/eth_call failed/)
    assert.equal(nodes.send.disabled,true)
    fail = false
    await nodes.preview.onclick()
    current = 1
    await nodes.send.onclick()
    assert.match(nodes.status.textContent,/Switch/)
    current = chain
    await nodes.preview.onclick()
    balance = 0n
    await nodes.send.onclick()
    assert.match(nodes.status.textContent,/balance changed/)
    assert.equal(sends.length,0)
    balance = 1000000000000000001n
    await nodes.preview.onclick()
    price = '0x13'
    await nodes.send.onclick()
    assert.match(nodes.status.textContent,/Estimate or account changed/)
    assert.equal(sends.length,0)
    await Promise.all([nodes.send.onclick(),nodes.send.onclick()])
    assert.equal(sends.length,1)
    const tx = sends[0]
    assert.equal(tx.chainId,'0x' + chain.toString(16))
    assert.equal(tx.value,'0x0')
    assert.equal(tx.from,account)
    assert.equal(tx.to,chain === 56 ? '0x16c171e909c29d86267150f004bdd26a6b0d2743' : '0xc8e7104416d30bd58782d373ec59b4d4066fc8f1')
    const token = chain === 56 ? '0x55d398326f99059ff775485246999027b3197955' : 0
    assert.equal(tx.data,'0xd8af2e8f' + encode('0x'+'a'.repeat(40),token,192,0,0,0,1,'0x'+'d'.repeat(64)).slice(2))
    assert.ok(simulations.length > 1 && simulations.every(input => input === tx.data))
    assert.deepEqual(unexpected,[])
    assert.match(nodes.status.textContent,/Submitted/)
}
JS;
$process = proc_open(['node'], [['pipe', 'r'], STDOUT, STDERR], $pipes);
Gateway::check(is_resource($process));
fwrite($pipes[0], $script."\nPromise.all(".json_encode($pages, JSON_THROW_ON_ERROR).".map((page,i)=>exercise(page,i ? 56 : 78756)))\n");
fclose($pipes[0]);
Gateway::check(proc_close($process) === 0);
echo "Manual sweep checks passed.\n";
