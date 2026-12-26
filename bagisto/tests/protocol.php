<?php

use Stapleport\Bagisto\ChainList;
use Stapleport\Bagisto\Gateway;
use Stapleport\Bagisto\Quote;
use Stapleport\Bagisto\Rpc;
use Stapleport\Bagisto\UnverifiedReceipt;

require __DIR__.'/../src/UnverifiedReceipt.php';
require __DIR__.'/../src/Rpc.php';
require __DIR__.'/../src/ChainList.php';
require __DIR__.'/../src/Gateway.php';
require __DIR__.'/../src/Quote.php';

function rejects(Closure $scenario): void
{
    try {
        $scenario();
    } catch (UnexpectedValueException) {
        return;
    }

    throw new RuntimeException('Accepted invalid input');
}

foreach (['', '0', '0.00', '-1.00', '1.001', '1e4', '1.00 ', '01', '1000000000000'] as $bad) {
    rejects(fn () => Gateway::amount($bad));
}
Gateway::check(Gateway::amount('12.5000') === '12.50');
$today = new DateTimeImmutable('2026-12-19', new DateTimeZone('UTC'));
$fx = ['currency' => 'EUR', 'usd' => '1.1723', 'date' => '2026-12-18'];
Gateway::check(Quote::convert('12.50', $fx, $today)['amount'] === '14.66');
Gateway::check(Quote::convert('100.00', ['date' => '2026-12-15'] + $fx, $today)['amount'] === '117.23');
Gateway::check(Quote::usd('0.01', '1.000000000001') === '0.02');
foreach (['2026-12-14', '2026-12-20', '2026-11-49', '19/12/2026'] as $date) {
    rejects(fn () => Quote::convert('12.50', ['date' => $date] + $fx, $today));
}
foreach (['0', '1.23e4', '-0.1', 1.1723, '1.0000000000001'] as $rate) {
    rejects(fn () => Quote::convert('12.50', ['usd' => $rate] + $fx, $today));
}
rejects(fn () => Quote::convert('12.50', ['currency' => 'USD'] + $fx, $today));

function word(string $value): string
{
    return str_pad($value, 64, '0', STR_PAD_LEFT);
}

final class FixtureGateway extends Gateway
{
    public array $replies;

    public array $requests = [];

    protected function run(Closure $start): array
    {
        $read = $start();
        while ($read->valid()) {
            $this->requests[] = $read->current();
            $read->send(array_shift($this->replies));
        }

        return $read->getReturn();
    }
}

$owner = '0x'.str_repeat('1', 40);
$path = '0x'.str_repeat('3', 64);
$gateway = new FixtureGateway('bsc', $owner);
$wallet = '0x'.str_repeat('2', 40);
$saved = (object) ['block' => '0xff', 'hash' => '0x'.str_repeat('a', 64), 'address' => $wallet];
$head = ['number' => '0x100', 'hash' => '0x'.str_repeat('b', 64), 'timestamp' => '0x'.dechex(time())];
$old = ['number' => $saved->block, 'hash' => $saved->hash];
$row = array_map('word', [
    '20', '1', '20', '40', '10000000000000001', '1', substr($path, 2), substr($gateway->token, 2),
    substr($wallet, 2), '10000000000000000', '1', '10000000000000001',
]);
$valid = [
    ['0x38', $head, $old],
    ['0x01', '0x'.word('1'), '0x'.$row[8], '0x'.implode($row), '0xff', '0x'.word('12')],
    [$head],
];
$gateway->replies = $valid;
$snapshot = $gateway->snapshot($path, $saved);
Gateway::check($snapshot['balance'] === '18446744073709551616' && $snapshot['received'] === '18446744073709551617'
    && $snapshot['address'] === $wallet && $snapshot['time'] === hexdec($head['timestamp']));
Gateway::check($gateway->requests[0][1][1] === ['finalized', false] && $gateway->requests[0][2][1] === ['0xff', false]);
foreach ($gateway->requests[1] as [, $args]) {
    Gateway::check($args[1] === '0x100');
}
foreach ([
    [0, 0, '0x1'], [0, 1, ['number' => '0xf'] + $head], [0, 1, ['number' => '0xff'] + $head],
    [0, 1, ['timestamp' => '0x'.dechex(time() - 100)] + $head],
    [0, 1, ['timestamp' => '0x'.dechex(time() + 30)] + $head],
    [0, 2, $head], [0, 2, ['hash' => $head['hash']] + $old],
    [1, 0, '0x00'], [1, 1, '0x1'], [1, 2, '0x'.word('0')], [1, 3, $valid[1][3].'00'],
    [1, 4, '0x'], [1, 5, '0x'.word('6')], [2, 0, $old],
] as [$group, $index, $wrong]) {
    $gateway->replies = $valid;
    $gateway->replies[$group][$index] = $wrong;
    rejects(fn () => $gateway->snapshot($path, $saved));
}
foreach (array_keys($row) as $index) {
    $gateway->replies = $valid;
    $gateway->replies[1][3] = '0x'.implode(array_replace($row, [$index => word('0')]));
    rejects(fn () => $gateway->snapshot($path, $saved));
}
foreach ([[2, 0, $old], [1, 5, '0x'.word('6')], [1, 3, '0x'.implode(array_replace($row, [11 => word('0')]))]] as [$group, $index, $wrong]) {
    $gateway->replies = $valid;
    $gateway->replies[$group][$index] = $wrong;
    try {
        $gateway->snapshot($path, $saved);
        throw new RuntimeException('Accepted unverified receipt');
    } catch (UnverifiedReceipt $error) {
        Gateway::check($error->getPrevious() instanceof UnexpectedValueException);
    }
}
$gateway->replies = $valid;
rejects(fn () => $gateway->snapshot($path, (object) (['address' => $owner] + (array) $saved)));
rejects(fn () => $gateway->snapshot($path."\n"));
rejects(fn () => new Gateway('base', $owner));
foreach ([$gateway->hub, $gateway->token, '0x'.str_repeat('0', 40), '0xabc'] as $bad) {
    rejects(fn () => new Gateway('bsc', $bad));
}
foreach (['http://rpc.example.org', 'https://user@rpc.example.org', 'https://rpc.example.org/#x'] as $bad) {
    rejects(fn () => new Gateway('bsc', $owner, $bad));
}
$private = 'https://one.example.org/v1/key';
$pool = new Gateway('bsc', $owner, $private.', https://two.example.org/?key=abc');
Gateway::check($pool->rpc === $private);
foreach ([$private.',', $private.',http://two.example.org', implode(',', array_fill(0, 7, $private))] as $bad) {
    rejects(fn () => new Gateway('bsc', $owner, $bad));
}
$reply = ['jsonrpc' => '2.0', 'id' => 1, 'result' => 'first'];
$second = ['id' => 2, 'result' => 'second'] + $reply;
Gateway::check(Rpc::decode(json_encode([$second, $reply]), 2) === ['first', 'second']);
foreach ([$reply, ['id' => '2'] + $second, ['error' => null] + $second, ['result' => null] + $second,
    ['jsonrpc' => '1.0'] + $second, ['id' => 3] + $second] as $bad) {
    rejects(fn () => Rpc::decode(json_encode([$reply, $bad]), 2));
}
rejects(fn () => Rpc::decode('[]', 1));
rejects(fn () => Rpc::decode('invalid', 1));
$seed = 'https://bsc-dataseed2.bnbchain.org';
$node = 'https://bsc-rpc.publicnode.com';
$sp = 'https://rpc-test.stapleport.com';
$directory = [
    ['chainId' => 56, 'rpc' => [
        strtoupper($seed).'/', ['url' => $seed], ['url' => $node, 'tracking' => 'none'],
        $sp, null, [], ['url' => []], 0, 'http://bsc-dataseed.bnbchain.org',
        'https://127.0.0.1', 'https://bsc-dataseed5.bnbchain.org', 'https://key@bsc-rpc.publicnode.com',
        $node.'?key=1', $node.':443', $node.'.example.org', $node.'/#', $node.'/{KEY}', $node."\n",
    ]],
    ['chainId' => 78756, 'rpc' => [$seed, $sp.'/']],
    ['chainId' => '56', 'rpc' => [$node]],
    ['chainId' => 1, 'rpc' => [$seed]],
];
Gateway::check(ChainList::parse(json_encode($directory)) === [56 => [$seed, $node], 78756 => [$sp]]);
foreach (['{', '{}', '[null]', '[{"chainId":56,"rpc":{}}]', str_repeat(' ', 4194304).json_encode($directory),
    '['.str_repeat('[],', 50000).json_encode($directory[0]).']'] as $invalid) {
    Gateway::check(ChainList::parse($invalid) === []);
}
echo "PASS ChainList network isolation, URL filtering, deduplication and input limits\n";
echo "PASS finalized snapshots, cumulative receipts, invalid RPC, exact amounts and EUR conversion\n";

if (in_array('--live', $argv, true)) {
    foreach ([
        'bsc' => '0x2bc85fdc5f6691fb5f03ff2b40b719d4cdc75416',
        'sp-testnet' => '0x0e9c02eef15a5aa8cff580bc8cdfd001b923f19f',
    ] as $network => $expected) {
        $live = new Gateway($network, $owner);
        $before = $live->snapshot($path);
        $after = $live->snapshot($path, (object) $before);
        Gateway::check($expected === $before['address'] && $before['address'] === $after['address'] && bccomp($after['received'], $before['received'], 0) >= 0);
        echo "PASS $network {$before['block']} to {$after['block']} {$after['address']}\n";
    }
}
