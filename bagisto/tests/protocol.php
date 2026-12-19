<?php

use Stapleport\Bagisto\Gateway;
use Stapleport\Bagisto\Quote;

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

$key = bin2hex(random_bytes(32));
$reference = bin2hex(random_bytes(16));
$trade = bin2hex(random_bytes(16));
$origin = 'https://pay.example.org';
$notify = 'https://store.example.org/stapleport/notify';
$back = 'https://store.example.org/stapleport/return';
$paid = [
    'code' => 1, 'status' => 1, 'collect_status' => 'paid', 'type' => 'usdt',
    'currency' => 'USDT', 'network' => 'bsc', 'pid' => 1234, 'name' => 'Bagisto order',
    'money' => '12.50', 'out_trade_no' => $reference, 'trade_no' => $trade,
];
$response = $paid;
$post = static function (string $url, array $fields) use (&$response, $reference, $trade, $key): array {
    if (str_ends_with($url, '/api.php')) {
        Gateway::check(! isset($fields['key']) && $fields['sign_type'] === 'MD5'
            && $fields['sign'] === md5("act=order&out_trade_no=$reference&pid=1234&trade_no=$trade".$key));
    }

    return $response;
};
$gateway = new Gateway('bsc', '1234', $key, $origin, $notify, $back, $post);
$test = new Gateway('sp-testnet', '1234', $key, $origin, $notify, $back, $post);
$callback = "money=12.50&name=Bagisto order&out_trade_no=$reference&pid=1234&trade_no=$trade&trade_status=TRADE_SUCCESS&type=usdt";
$query = str_replace(' ', '+', $callback).'&sign_type=MD5&sign='.md5($callback.$key);
Gateway::check($gateway->notification($query)['trade_no'] === $trade);
$gateway->confirm($reference, $trade, '12.50');
rejects(fn () => $test->notification($query));
rejects(fn () => $test->confirm($reference, $trade, '12.50'));
rejects(fn () => $gateway->notification($query.'&pid=1234'));
rejects(fn () => $gateway->notification($query.'&other=1'));
rejects(fn () => $gateway->notification(str_replace('12.50', '12.51', $query)));
rejects(fn () => new Gateway('bsc', '1234', $key, 'http://pay.example.org', $notify, $back, $post));
foreach ([
    'code' => -1, 'pid' => 1235, 'network' => 'sp-testnet', 'currency' => 'USDSP',
    'type' => 'usdsp', 'money' => '12.500', 'status' => 0, 'collect_status' => 'test_paid',
    'trade_no' => $reference, 'out_trade_no' => $trade, 'name' => 'Other order',
] as $field => $wrong) {
    $response = [$field => $wrong] + $paid;
    rejects(fn () => $gateway->confirm($reference, $trade, '12.50'));
}
$response = ['code' => 1, 'trade_no' => $trade, 'payurl' => 'https://pay.example.org.evil.example/pay/'.$trade];
rejects(fn () => $gateway->create($reference, '12.50', '127.0.0.1'));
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
echo "PASS signature, dual IDs, gateway fields, test isolation, exact amounts and EUR conversion\n";
