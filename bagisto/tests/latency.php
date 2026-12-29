<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use CurlHandle;
use CurlMultiHandle;
use RuntimeException;
use UnexpectedValueException;

if (PHP_SAPI !== 'cli') {
    exit(1);
}

$baseline = ($argv[1] ?? '') === '--baseline';
$src = realpath(($baseline ? ($argv[2] ?? '') : __DIR__.'/..').'/src');
if (! $src || ($baseline && ! isset($argv[2]))) {
    throw new RuntimeException('Pass --baseline followed by the extracted Collect directory.');
}
if ($baseline) {
    if (! preg_match("/public const VERSION = '(0\\.1\\.[67])';/", file_get_contents($src.'/Collect.php'), $match)) {
        throw new RuntimeException('Expected Bagisto Collect version 0.1.6 or 0.1.7.');
    }
    $baseline = $match[1];
    echo 'Baseline '.$baseline."\n";
}
foreach (['UnverifiedReceipt', 'ChainList', 'Rpc', 'Gateway'] as $class) {
    require $src.'/'.$class.'.php';
}

final class Network
{
    public const DIRECTORY = 'https://chainlist.org/rpcs.json';
    public const SP = 'https://rpc-test.stapleport.com';
    public const HINT = 'stapleport:rpc:bsc:fallback:v1';
    public const BSC = [
        'https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com',
        'https://bsc-dataseed.defibit.io', 'https://bsc-dataseed.ninicoin.io',
        'https://bsc-dataseed.nariox.org', 'https://bsc.nodereal.io',
    ];

    public static int $now = 0;
    public static array $cache = [];
    public static array $expires = [];
    public static int $hintReads = 0;
    public static bool $failHint = false;
    public static array $requests = [];
    public static array $pending = [];
    public static \WeakMap $handles;
    public static \Closure $respond;

    public static function reset(\Closure $respond): void
    {
        self::$now = 0;
        self::$cache = self::$expires = self::$requests = self::$pending = [];
        self::$hintReads = 0;
        self::$failHint = false;
        self::$handles = new \WeakMap();
        self::$respond = $respond;
    }

    public static function getFacadeRoot(): bool
    {
        return true;
    }

    public static function get(string $key): mixed
    {
        if ($key === self::HINT) {
            self::$hintReads++;
            if (self::$failHint) {
                throw new RuntimeException('Cache read failed');
            }
        }
        if (isset(self::$expires[$key]) && self::$now >= self::$expires[$key]) {
            return null;
        }

        return self::$cache[$key] ?? null;
    }

    public static function add(string $key, mixed $value, int $seconds): bool
    {
        if (self::get($key) !== null) {
            return false;
        }
        self::put($key, $value, $seconds);

        return true;
    }

    public static function put(string $key, mixed $value, int $seconds): void
    {
        if ($key === self::HINT && self::$failHint) {
            throw new RuntimeException('Cache write failed');
        }
        self::$cache[$key] = $value;
        self::$expires[$key] = self::$now + 1000 * $seconds;
    }
}

class_alias(Network::class, 'Illuminate\Support\Facades\Cache');

function verify(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

function hrtime(bool $numeric): int
{
    return Network::$now * 1_000_000;
}

function curl_init(string $url): CurlHandle
{
    $handle = \curl_init();
    Network::$handles[$handle] = (object) ['url' => $url];

    return $handle;
}

function curl_setopt_array(CurlHandle $handle, array $options): bool
{
    verify($options[CURLOPT_PROTOCOLS] === CURLPROTO_HTTPS && $options[CURLOPT_FOLLOWLOCATION] === false, 'Unexpected transport');
    $request = Network::$handles[$handle];
    $payload = json_decode($options[CURLOPT_POSTFIELDS] ?? '[]', true, 32, JSON_THROW_ON_ERROR);
    Network::$requests[] = $request->url;
    [$delay, $body] = (Network::$respond)($request->url, $payload);
    $timeout = $options[CURLOPT_TIMEOUT_MS];
    $request->due = Network::$now + min($delay, $timeout);
    $request->code = $delay > $timeout ? CURLE_OPERATION_TIMEDOUT : CURLE_OK;
    $request->write = $options[CURLOPT_WRITEFUNCTION];
    $request->body = json_encode($body, JSON_THROW_ON_ERROR);

    return true;
}

function curl_exec(CurlHandle $handle): bool
{
    $request = Network::$handles[$handle];
    Network::$now = max(Network::$now, $request->due);

    return $request->code === CURLE_OK && ($request->write)($handle, $request->body) === strlen($request->body);
}

function curl_getinfo(CurlHandle $handle, int $option): int
{
    verify($option === CURLINFO_RESPONSE_CODE, 'Unexpected response info');

    return 200;
}

function curl_multi_add_handle(CurlMultiHandle $pool, CurlHandle $handle): int
{
    Network::$pending[spl_object_id($handle)] = $handle;
    verify(count(Network::$pending) <= 3, 'Concurrency exceeded');

    return CURLM_OK;
}

function curl_multi_exec(CurlMultiHandle $pool, &$running): int
{
    $running = count(Network::$pending);

    return CURLM_OK;
}

function curl_multi_info_read(CurlMultiHandle $pool): array|false
{
    foreach (Network::$pending as $handle) {
        if (Network::$handles[$handle]->due <= Network::$now) {
            curl_exec($handle);

            return ['handle' => $handle, 'result' => Network::$handles[$handle]->code];
        }
    }

    return false;
}

function curl_multi_remove_handle(CurlMultiHandle $pool, CurlHandle $handle): int
{
    unset(Network::$pending[spl_object_id($handle)]);

    return CURLM_OK;
}

function curl_multi_select(CurlMultiHandle $pool, float $seconds): int
{
    $next = Network::$now + max(1, (int) round($seconds * 1000));
    foreach (Network::$pending as $handle) {
        $next = min($next, Network::$handles[$handle]->due);
    }
    Network::$now = $next;

    return 1;
}

function word(string $value): string
{
    return str_pad($value, 64, '0', STR_PAD_LEFT);
}

function answer(array $batch, string $amount = '0'): array
{
    global $gateway, $path, $address, $head;
    $wallet = word(substr($address, 2));
    $row = ['20', '1', '20', '40', $amount, '1', substr($path, 2), substr($gateway->token, 2), $wallet, $amount, '0', $amount];
    $responses = [];
    foreach ($batch as ['method' => $method, 'id' => $id, 'params' => $params]) {
        $result = match ($method) {
            'eth_chainId' => '0x'.dechex($gateway->chainId),
            'eth_getBalance' => '0x1',
            'eth_getBlockByNumber' => $head,
            'eth_getCode' => '0x01',
            'eth_call' => match (substr($params[0]['data'], 0, 10)) {
                '0xe51a9fea' => '0x'.word('1'),
                '0xe79bd9dd' => '0x'.$wallet,
                '0x25b9516b' => '0x'.implode(array_map(word(...), $row)),
                '0x313ce567' => '0x'.word('12'),
            },
        };
        $responses[] = ['jsonrpc' => '2.0', 'id' => $id, 'result' => $result];
    }

    return $responses;
}

function checkReads(string $label, array $expected): void
{
    global $gateway, $path, $address;
    $opened = $gateway->snapshot($path);
    $elapsed = [Network::$now];
    foreach (['page', 'poll'] as $stage) {
        $read = $gateway->snapshot($path, (object) $opened);
        verify($read === $opened && $read['address'] === $address && $read['received'] === '0', 'Mismatched '.$stage);
        $elapsed[] = Network::$now;
    }
    verify($elapsed === $expected && ! Network::$pending, 'Unexpected timings for '.$label.' '.json_encode($elapsed));
    echo 'PASS '.$label.' cumulative simulated ms (order, page, status) '.implode(', ', $elapsed)."\n";
}

$owner = '0x'.str_repeat('1', 40);
$address = '0x'.str_repeat('2', 40);
$path = '0x'.str_repeat('3', 64);
$head = ['number' => '0x10', 'hash' => '0x'.str_repeat('a', 64), 'timestamp' => '0x'.dechex(time())];
$gateway = new Gateway('sp-testnet', $owner);
Network::reset(static fn ($url, $batch) => $url === Network::DIRECTORY ? [5000, []] : [80, answer($batch)]);
$legacy = $baseline === '0.1.6';
checkReads('SP, cold cache and stalled directory', $legacy ? [2240, 2480, 2720] : [240, 480, 720]);
verify(Network::$requests === array_merge($legacy ? [Network::DIRECTORY] : [], array_fill(0, 9, Network::SP)), 'Unexpected SP provider');
verify(Network::$hintReads === 0 && ! isset(Network::$cache[Network::HINT]), 'BSC preference affected SP');

$gateway = new Gateway('bsc', $owner);
Network::reset(static function ($url, $batch) {
    $slow = $url === Network::DIRECTORY || in_array($url, array_slice(Network::BSC, 0, 3), true);

    return [$slow ? 5000 : 80, answer($batch)];
});
checkReads('BSC, stalled directory and first three nodes', match ($baseline) {
    '0.1.6' => [5240, 8480, 11720],
    '0.1.7' => [2440, 3880, 5320],
    default => [2440, 2680, 2920],
});
verify(count(array_keys(Network::$requests, Network::DIRECTORY, true)) === 1, 'Retried directory too soon');
if (! $baseline) {
    verify(Network::$cache === ['stapleport:chainlist:v1:fetch' => true, Network::HINT => 3]
        && Network::$expires[Network::HINT] === 32440, 'Unexpected cached data or expiry');
    Network::$now = 32440;
    Network::$requests = [];
    $gateway->snapshot($path);
    verify(Network::$now === 33880 && array_slice(Network::$requests, 0, 6) === Network::BSC, 'Expired preference still used');
}

Network::reset(static function ($url, $batch) {
    if ($url === Network::DIRECTORY) {
        return [90, [['chainId' => 56, 'rpc' => ['https://bsc-dataseed2.bnbchain.org', 'https://invalid.example.org']]]];
    }
    $response = answer($batch);
    if ($url === 'https://bsc-dataseed2.bnbchain.org') {
        $response[0]['result'] = '0x1';
    }

    return [80, $response];
});
checkReads('BSC, wrong chain in cached selection', $baseline ? [410, 730, 1050] : [410, 650, 890]);
verify(! in_array('https://invalid.example.org', Network::$requests, true), 'Unreviewed origin');

Network::reset(static function ($url, $batch) {
    if ($url === Network::DIRECTORY) {
        return [80, [['chainId' => 56, 'rpc' => [Network::BSC[0]]]]];
    }

    return [$batch[0]['method'] === 'eth_getCode' ? 1600 : 80, answer($batch)];
});
checkReads('BSC, slow contract reads on a responsive first node', [1840, 3600, 5360]);
verify(Network::$requests === array_merge([Network::DIRECTORY], array_fill(0, 9, Network::BSC[0])), 'Early cutoff during validation');
verify(! isset(Network::$cache[Network::HINT]), 'First group success set a preference');

$additional = ['https://bsc-dataseed2.bnbchain.org', 'https://bsc-dataseed1.defibit.io', 'https://bsc-dataseed3.ninicoin.io'];
Network::reset(static fn ($url, $batch) => $url === Network::DIRECTORY
    ? [80, [['chainId' => 56, 'rpc' => $additional]]]
    : [5000, []]);
try {
    $gateway->snapshot($path);
    throw new RuntimeException('Accepted a timeout');
} catch (UnexpectedValueException) {
    verify(Network::$now === ($legacy ? 6080 : 5480), 'Unexpected shared timeout');
    verify(! isset(Network::$cache[Network::HINT]), 'Timeout selected a winner');
    verify(count(Network::$requests) === 10 && ! array_diff($additional, Network::$requests)
        && array_slice(Network::$requests, 4) === Network::BSC, 'Incomplete fallback sequence');
}
echo 'PASS BSC, nine stalled nodes rejected at '.Network::$now." simulated ms\n";

if (! $baseline) {
    $directoryKey = 'stapleport:chainlist:v1';
    $blocked = static fn ($url, $batch) => [5000, []];
    foreach ([[$additional, 5], [[Network::BSC[1]], 1], [[], 5]] as [$directory, $preferred]) {
        Network::reset($blocked);
        Network::$cache = [$directoryKey => [56 => $directory], Network::HINT => $preferred];
        try {
            $gateway->snapshot($path);
            throw new RuntimeException('Accepted a stalled preference');
        } catch (UnexpectedValueException) {
            $expected = array_unique(array_merge($directory, Network::BSC));
            $first = array_slice(Network::$requests, 0, count($directory) ?: 3);
            verify(in_array(Network::BSC[$preferred], $first, true) && count(Network::$requests) === count($expected)
                && ! array_diff($expected, Network::$requests) && ! Network::$pending, 'Lost or repeated a candidate');
        }
    }

    $fallback = static fn ($url, $batch) => [in_array($url, array_slice(Network::BSC, 0, 3), true) ? 5000 : 80, answer($batch)];
    foreach ([-1, 6, '4', ['url' => Network::BSC[4]], 'https://unapproved.example.org', null] as $invalid) {
        Network::reset($fallback);
        Network::$cache = [$directoryKey => [], Network::HINT => $invalid];
        Network::$failHint = $invalid === null;
        $gateway->snapshot($path);
        verify(Network::$now === 1440 && array_slice(Network::$requests, 0, 6) === Network::BSC, 'Invalid cache changed fallback');
    }
    verify(Network::$cache[Network::HINT] === null, 'Cache failure fixture did not run');

    Network::reset(static function ($url, $batch) {
        if ($url !== Network::BSC[5]) {
            return [5000, []];
        }

        return [$batch[0]['method'] === 'eth_chainId' ? 1600 : 80, answer($batch)];
    });
    Network::$cache = [$directoryKey => []];
    checkReads('BSC, only working fallback needs the final group timeout', [2960, 5920, 8880]);
    verify(! isset(Network::$cache[Network::HINT]), 'Slow fallback promoted to a shorter deadline');

    Network::reset(static function ($url, $batch) {
        $response = answer($batch);
        if ($url !== Network::BSC[2]) {
            $response[0]['result'] = '0x1';
        }

        return [80, $response];
    });
    Network::$cache = [$directoryKey => [], Network::HINT => 5];
    $before = $gateway->snapshot($path);
    verify(array_slice(Network::$requests, 0, 6) === array_map(static fn ($i) => Network::BSC[$i], [0, 1, 5, 3, 4, 2])
        && Network::$cache[Network::HINT] === 2, 'Displaced node could not recover a wrong-chain preference');
    Network::$respond = static fn ($url, $batch) => [80, answer($batch, '1')];
    verify($gateway->snapshot($path, (object) $before)['received'] === '1', 'Reused a previous receipt');

    Network::reset($fallback);
    Network::$cache = [$directoryKey => []];
    verify($gateway->call('eth_getBalance', [$address, 'finalized']) === '0x1'
        && ! isset(Network::$cache[Network::HINT]), 'A single RPC response set a preference');
    Network::reset(static function ($url, $batch) {
        $response = answer($batch);
        if (count($batch) === 1) {
            $response[0]['result']['hash'] = '0x'.str_repeat('b', 64);
        }

        return [80, $response];
    });
    Network::$cache = [$directoryKey => []];
    try {
        $gateway->snapshot($path);
        throw new RuntimeException('Accepted a changed header');
    } catch (UnexpectedValueException) {
        verify(! isset(Network::$cache[Network::HINT]), 'Incomplete verification set a preference');
    }

    Network::reset(static function ($url, $batch) {
        $paid = $url === Network::BSC[5];

        return [$paid ? (count($batch) === 1 ? 5000 : 40) : 80, answer($batch, $paid ? '1' : '0')];
    });
    Network::$cache = [$directoryKey => [], Network::HINT => 5];
    try {
        $gateway->snapshot($path);
        throw new RuntimeException('Zero obscured a receipt on the preferred node');
    } catch (UnverifiedReceipt) {
        verify(! Network::$pending && ! isset(Network::$expires[Network::HINT]), 'Unverified preference refreshed');
    }

    Network::reset($fallback);
    Network::$cache = [Network::HINT => 5];
    $gateway = new Gateway('bsc', $owner, implode(',', Network::BSC));
    $gateway->snapshot($path);
    verify(Network::$hintReads === 0 && Network::$cache === [Network::HINT => 5]
        && array_slice(Network::$requests, 0, 6) === Network::BSC, 'Merchant RPC list used a public preference');
    echo "PASS public BSC preference, expiry, cache failures, rollover, complete verification and merchant isolation\n";
}

$providers = ['https://one.example.org', 'https://two.example.org'];
$gateway = new Gateway('bsc', $owner, implode(',', $providers));
Network::reset(static fn ($url, $batch) => [5000, []]);
try {
    $gateway->snapshot($path);
    throw new RuntimeException('Accepted an unavailable node');
} catch (UnexpectedValueException) {
    verify(Network::$now === 3000 && Network::$requests === $providers, 'Custom provider fallback escaped');
}
Network::reset(static function ($url, $batch) use ($providers) {
    $paid = $url === $providers[0];

    return [$paid ? (count($batch) === 1 ? 5000 : 40) : 80, answer($batch, $paid ? '1' : '0')];
});
try {
    $gateway->snapshot($path);
    throw new RuntimeException('Zero obscured a pending receipt');
} catch (UnverifiedReceipt) {
    verify(! Network::$pending, 'Leaked request');
}
echo "PASS provider isolation, final timeout and unverified receipt protection\n";
