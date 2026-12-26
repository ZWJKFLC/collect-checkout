<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\Cache;
use Throwable;

/**
 * A public directory can select reviewed nodes, never introduce a new destination.
 * No cart, order, wallet, provider key or network parameter goes to ChainList.
 */
final class ChainList
{
    private const URL = 'https://chainlist.org/rpcs.json';

    private const KEY = 'stapleport:chainlist:v1';

    private const LIFETIME = 21600;

    private const RETRY = 300;

    private const MAX_BYTES = 4194304;

    /**
     * Rotate across distinct host families. Check cached URLs just as strictly as new ones.
     */
    public static function candidates(int $chainId): array
    {
        try {
            $urls = self::directory()[$chainId] ?? [];
            $families = [];
            foreach (self::approved($chainId, $urls) as $url => $family) {
                $families[$family][] = $url;
            }
            shuffle($families);

            return array_map(static fn ($group) => $group[array_rand($group)], array_slice($families, 0, 3));
        } catch (Throwable) {
            // Directory and cache failures must not interfere with the embedded pool.
            return [];
        }
    }

    /**
     * The cache contains only public URLs, shared across channels. A short atomic
     * reservation lets other checkouts use the fallback immediately during refresh.
     */
    private static function directory(): array
    {
        if (! class_exists(Cache::class) || ! Cache::getFacadeRoot()) {
            // Standalone protocol tests do not bootstrap Laravel.
            static $local = [], $until = 0;
            if (time() >= $until) {
                $until = time() + self::RETRY;
                $local = [];
                $local = self::download();
                if ($local) {
                    $until = time() + self::LIFETIME;
                }
            }

            return $local;
        }

        $stored = Cache::get(self::KEY);
        if ($stored !== null) {
            return is_array($stored) ? $stored : [];
        }
        if (! Cache::add(self::KEY.':fetch', true, self::RETRY)) {
            return [];
        }

        $directory = self::download();
        if ($directory) {
            Cache::put(self::KEY, $directory, self::LIFETIME);
        }

        return $directory;
    }

    private static function download(): array
    {
        $body = '';
        $handle = curl_init(self::URL);
        if (! curl_setopt_array($handle, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT_MS => 1000,
            CURLOPT_TIMEOUT_MS => 2000,
            CURLOPT_USERAGENT => 'Stapleport-Collect/Bagisto',
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
            CURLOPT_ENCODING => 'gzip',
            CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body): int {
                if (strlen($body) + strlen($chunk) > self::MAX_BYTES) {
                    return 0;
                }
                $body .= $chunk;

                return strlen($chunk);
            },
        ]) || curl_exec($handle) !== true || curl_getinfo($handle, CURLINFO_RESPONSE_CODE) !== 200) {
            return [];
        }

        return self::parse($body);
    }

    public static function parse(string $json): array
    {
        // Bound allocation during JSON decoding, including many tiny nested entries.
        if (strlen($json) > self::MAX_BYTES
            || substr_count($json, '{') + substr_count($json, '[') > 50000
            || substr_count($json, ',') > 140000) {
            return [];
        }
        $chains = json_decode($json, false, 32);
        if (! is_array($chains)) {
            return [];
        }

        $directory = [];
        foreach ($chains as $chain) {
            $id = $chain->chainId ?? null;
            if (! in_array($id, [56, 78756], true) || ! is_array($chain->rpc ?? null)) {
                continue;
            }
            $urls = array_map(static fn ($entry) => is_string($entry) ? $entry : ($entry->url ?? null), $chain->rpc);
            $approved = self::approved($id, $urls);
            if ($approved) {
                $directory[$id] = array_keys($approved);
            }
        }

        return $directory;
    }

    /**
     * Match entire HTTPS origins, excluding credentials, ports, paths, query
     * strings, templates, IP literals and subdomains outside the reviewed list.
     */
    private static function approved(int $id, array $urls): array
    {
        $approved = [];
        foreach ($urls as $url) {
            if (! is_string($url)) {
                continue;
            }
            if ($id === 56 && preg_match('~^https://(bsc-dataseed[1-4]?\.(bnbchain\.org|defibit\.io|ninicoin\.io)|bsc-rpc\.publicnode\.com)/?$~iD', $url, $match)) {
                $approved['https://'.strtolower($match[1])] = strtolower($match[2] ?? 'publicnode.com');
            } elseif ($id === 78756 && preg_match('~^https://rpc-test\.stapleport\.com/?$~iD', $url)) {
                $approved['https://rpc-test.stapleport.com'] = 'stapleport.com';
            }
        }

        return $approved;
    }
}
