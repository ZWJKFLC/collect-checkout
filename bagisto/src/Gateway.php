<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Closure;
use Generator;
use UnexpectedValueException;

class Gateway
{
    private const ZERO = '0x0000000000000000000000000000000000000000';

    private const BSC_ENDPOINTS = [
        'https://bsc-dataseed.bnbchain.org',
        'https://bsc-rpc.publicnode.com',
        'https://bsc-dataseed.defibit.io',
        'https://bsc-dataseed.ninicoin.io',
        'https://bsc-dataseed.nariox.org',
        'https://bsc.nodereal.io',
    ];

    private readonly array $endpoints;

    private readonly bool $discover;

    public readonly string $asset;

    public readonly string $hub;

    public readonly string $token;

    public readonly int $chainId;

    public readonly string $rpc;

    public function __construct(
        public readonly string $network,
        public readonly string $treasury,
        #[\SensitiveParameter] string $rpc = '',
    ) {
        self::check(in_array($network, ['sp-testnet', 'bsc'], true));
        $bsc = $network === 'bsc';
        $this->asset = $bsc ? 'usdt' : 'usdsp';
        $this->chainId = $bsc ? 56 : 78756;
        $this->hub = $bsc ? '0x16c171e909c29d86267150f004bdd26a6b0d2743' : '0xc8e7104416d30bd58782d373ec59b4d4066fc8f1';
        $this->token = $bsc ? '0x55d398326f99059ff775485246999027b3197955' : self::ZERO;
        self::check((bool) preg_match('/^0x[0-9a-f]{40}$/D', $treasury)
            && ! in_array($treasury, [self::ZERO, $this->hub, $this->token], true));

        // The store's list replaces the public defaults, including on failure.
        $this->discover = $rpc === '';
        $urls = $this->discover
            ? ($bsc ? self::BSC_ENDPOINTS : ['https://rpc-test.stapleport.com'])
            : array_map('trim', explode(',', $rpc));
        self::check(count($urls) <= 6);
        foreach ($urls as $url) {
            self::check(! str_contains($url, chr(92)) && (bool) filter_var($url, FILTER_VALIDATE_URL)
                && (bool) preg_match('~^https://[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::[0-9]+)?(?:[/?][^#]*)?$~D', $url));
        }
        $this->endpoints = array_values(array_unique($urls));
        $this->rpc = $this->endpoints[0];
    }

    public static function amount(string $amount): string
    {
        self::check((bool) preg_match('/^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,2})0*)?$/D', $amount, $parts));
        self::check((bool) preg_match('/[1-9]/', $amount));

        return $parts[1].'.'.str_pad($parts[2] ?? '', 2, '0');
    }

    public static function check(bool $condition): void
    {
        if (! $condition) {
            throw new UnexpectedValueException('Collect validation failed.');
        }
    }

    public function call(string $method, array $params): mixed
    {
        return $this->run(function () use ($method, $params): Generator {
            [$chain, $result] = yield [['eth_chainId', []], [$method, $params]];
            self::check($chain === '0x'.dechex($this->chainId));

            return [$result];
        })[0];
    }

    protected function run(Closure $start): array
    {
        // Settings validation and payment method discovery must stay offline.
        $first = $this->discover ? ChainList::candidates($this->chainId) : [];

        return Rpc::race($this->endpoints, $start, $first, $this->discover && $this->chainId === 56);
    }

    private static function height(mixed $value): bool
    {
        return is_string($value) && (bool) preg_match('/^0x[1-9a-f][0-9a-f]{0,11}$/D', $value);
    }

    private static function digest(mixed $value): bool
    {
        return is_string($value) && (bool) preg_match('/^0x[0-9a-f]{64}$/D', $value) && $value !== '0x'.str_repeat('0', 64);
    }

    private static function word(string $hex): string
    {
        return str_pad($hex, 64, '0', STR_PAD_LEFT);
    }

    private static function words(mixed $value, int $count): array
    {
        self::check(is_string($value) && strlen($value) === 2 + 64 * $count
            && (bool) preg_match('/^0x[0-9a-fA-F]+$/D', $value));

        return str_split(strtolower(substr($value, 2)), 64);
    }

    private static function deployed(mixed $code): bool
    {
        return is_string($code) && strlen($code) % 2 === 0 && (bool) preg_match('/^0x[0-9a-fA-F]+$/D', $code)
            && trim(substr($code, 2), '0') !== '';
    }

    private static function decimal(string $word): string
    {
        $number = '0';
        foreach (str_split($word, 4) as $part) {
            $number = bcadd(bcmul($number, '65536', 0), (string) hexdec($part), 0);
        }

        return $number;
    }

    public function snapshot(string $path, ?object $saved = null): array
    {
        self::check((bool) preg_match('/^0x[0-9a-f]{64}$/D', $path));

        return $this->run(fn () => $this->readSnapshot($path, $saved));
    }

    /**
     * One generator per endpoint. All three reads stay on that endpoint.
     */
    private function readSnapshot(string $path, ?object $saved): Generator
    {
        $header = static fn (string $tag) => ['eth_getBlockByNumber', [$tag, false]];
        $calls = [['eth_chainId', []], $header('finalized')];
        if ($saved) {
            self::check(self::height($saved->block ?? null) && self::digest($saved->hash ?? null));
            $calls[] = $header($saved->block);
        }
        $results = yield $calls;
        [$chain, $head] = $results;
        $block = $head['number'] ?? null;
        $hash = $head['hash'] ?? null;
        $timestamp = $head['timestamp'] ?? null;
        self::check($chain === '0x'.dechex($this->chainId) && self::height($block)
            && self::digest($hash) && self::height($timestamp));
        $time = hexdec($timestamp);
        self::check($time <= time() + 15 && ($this->network === 'sp-testnet' || $time >= time() - 90));
        if ($saved) {
            self::check(($results[2]['number'] ?? null) === $saved->block && ($results[2]['hash'] ?? null) === $saved->hash
                && hexdec($block) >= hexdec($saved->block) && ($block !== $saved->block || $hash === $saved->hash));
        }

        $owner = self::word(substr($this->treasury, 2));
        $token = self::word(substr($this->token, 2));
        $key = substr($path, 2);
        $code = static fn (string $to) => ['eth_getCode', [$to, $block]];
        $read = static fn (string $to, string $data) => ['eth_call', [compact('to', 'data'), $block]];
        $calls = [
            $code($this->hub),
            $read($this->hub, '0xe51a9fea'),
            $read($this->hub, '0xe79bd9dd'.$owner.$key),
            $read($this->hub, '0x25b9516b'.$owner.self::word('40').self::word('1').self::word('20')
                .$token.self::word('40').self::word('1').$key),
        ];
        if ($this->token !== self::ZERO) {
            $calls[] = $code($this->token);
            $calls[] = $read($this->token, '0x313ce567');
        }
        $reads = yield $calls;
        $wallet = self::words($reads[2], 1)[0];
        $address = '0x'.substr($wallet, 24);
        self::check($wallet === self::word(substr($address, 2))
            && ! in_array($address, [self::ZERO, $this->token, $this->hub, $this->treasury], true)
            && (! $saved || ($saved->address ?? null) === $address));
        $row = self::words($reads[3], 12);
        self::check(array_slice($row, 6, 3) === [$key, $token, $wallet]);
        $balance = self::decimal($row[9]);
        $received = self::decimal($row[11]);
        $swept = self::decimal($row[10]);
        try {
            self::check(self::deployed($reads[0]) && self::words($reads[1], 1)[0] === self::word('1'));
            if ($this->token !== self::ZERO) {
                self::check(self::deployed($reads[4]) && self::words($reads[5], 1)[0] === self::word('12'));
            }
            self::check(array_slice($row, 0, 6) === [
                self::word('20'), self::word('1'), self::word('20'), self::word('40'), $row[11], self::word('1'),
            ] && $row[11] !== str_repeat('f', 64));
            self::check($received === bcadd($balance, $swept, 0));
            // Never let another provider's zero mask an observed, unverified payment.
            [$after] = yield ($received === '0' ? 'empty' : 'receipt') => [$header($block)];
            self::check(($after['number'] ?? null) === $block && ($after['hash'] ?? null) === $hash
                && ($after['timestamp'] ?? null) === $timestamp);
        } catch (\Throwable $error) {
            if ($received !== '0' || $balance !== '0' || $swept !== '0') {
                throw new UnverifiedReceipt('Receipt could not be verified', 0, $error);
            }
            throw $error;
        }

        return compact('address', 'block', 'hash', 'received', 'balance', 'time');
    }
}
