<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

final class Rpc
{
    private const MAX_BYTES = 4194304;

    private const FIRST_BATCH_WITH_FALLBACK_NS = 1_200_000_000;

    public static function race(
        #[\SensitiveParameter] array $urls,
        \Closure $start,
        array $first = [],
        bool $publicBsc = false,
    ): array {
        Gateway::check(count($urls) > 0 && count($urls) <= 6 && count($first) <= 3);
        $groups = array_chunk(array_diff($urls, $first), 3);
        if ($first) {
            array_unshift($groups, $first);
        }
        if ($publicBsc) {
            $recent = ChainList::recentBscFallback();
            if ($recent !== null && isset($urls[$recent])) {
                self::prefer($groups, $urls[$recent]);
            }
        }
        $deadline = hrtime(true) + 6_000_000_000;
        foreach ($groups as $index => $group) {
            $now = hrtime(true);
            $remaining = $deadline - $now;
            if ($remaining <= 0) {
                break;
            }
            $left = count($groups) - $index;
            $budget = min(3_000_000_000, intdiv($remaining, $left));
            $firstBatch = $left > 1 ? min($budget, self::FIRST_BATCH_WITH_FALLBACK_NS) : $budget;
            $answer = self::group($group, $start, $now + $firstBatch, $now + $budget);
            if ($answer !== null) {
                [$result, $winner] = $answer;
                if ($publicBsc && $index > 0 && isset($result['received'])
                    && hrtime(true) - $now < self::FIRST_BATCH_WITH_FALLBACK_NS) {
                    $position = array_search($winner, $urls, true);
                    if ($position !== false) {
                        ChainList::rememberBscFallback($position);
                    }
                }

                return $result;
            }
        }

        throw new \UnexpectedValueException('No verified RPC result.');
    }

    private static function prefer(array &$groups, string $url): void
    {
        foreach ($groups as $index => $group) {
            $position = array_search($url, $group, true);
            if ($position !== false) {
                if ($index !== 0) {
                    $slot = array_key_last($groups[0]);
                    $groups[$index][$position] = $groups[0][$slot];
                    $groups[0][$slot] = $url;
                }

                return;
            }
        }
    }

    private static function group(
        #[\SensitiveParameter] array $urls,
        \Closure $start,
        int $firstDeadline,
        int $deadline,
    ): ?array {
        $pool = curl_multi_init();
        $pending = [];
        $observed = false;
        try {
            foreach ($urls as $url) {
                self::enqueue($pool, $pending, $url, $start(), $firstDeadline);
            }

            while ($pending && hrtime(true) < $deadline) {
                if (curl_multi_exec($pool, $running) !== CURLM_OK) {
                    break;
                }

                $changed = false;
                while ($event = curl_multi_info_read($pool)) {
                    $changed = true;
                    $handle = $event['handle'];
                    $id = spl_object_id($handle);
                    [$url, $read, $buffer] = $pending[$id];
                    unset($pending[$id]);
                    curl_multi_remove_handle($pool, $handle);

                    try {
                        Gateway::check($event['result'] === CURLE_OK
                            && curl_getinfo($handle, CURLINFO_RESPONSE_CODE) === 200
                            && hrtime(true) < $deadline);
                        $read->send(self::decode($buffer->body, count($read->current())));
                        if (! $read->valid()) {
                            $result = $read->getReturn();
                            if (! $observed || ($result['received'] ?? '0') !== '0') {
                                return [$result, $url];
                            }

                            continue;
                        }
                        $observed = $observed || $read->key() === 'receipt';
                        self::enqueue($pool, $pending, $url, $read, $deadline);
                    } catch (UnverifiedReceipt $error) {
                        throw $error;
                    } catch (\UnexpectedValueException) {
                        continue;
                    }
                }

                if (! $changed && $running > 0) {
                    $remaining = max(0, $deadline - hrtime(true)) / 1e9;
                    if (curl_multi_select($pool, min(0.2, $remaining)) === -1) {
                        usleep(1000);
                    }
                }
            }
        } finally {
            foreach ($pending as [$url, $read, $buffer, $handle]) {
                curl_multi_remove_handle($pool, $handle);
            }
            curl_multi_close($pool);
        }
        if ($observed) {
            throw new UnverifiedReceipt('Receipt could not be verified');
        }

        return null;
    }

    private static function enqueue(
        \CurlMultiHandle $pool,
        #[\SensitiveParameter] array &$pending,
        #[\SensitiveParameter] string $url,
        \Generator $read,
        int $deadline,
    ): void {
        $requests = [];
        foreach ($read->current() as [$method, $params]) {
            Gateway::check(in_array($method, [
                'eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call',
                'eth_estimateGas', 'eth_gasPrice', 'eth_getBalance',
            ], true) && array_is_list($params));
            $requests[] = ['jsonrpc' => '2.0', 'id' => count($requests) + 1, 'method' => $method, 'params' => $params];
        }
        $ms = max(1, (int) ceil(($deadline - hrtime(true)) / 1e6));
        $buffer = (object) ['body' => ''];
        $handle = curl_init($url);
        Gateway::check(curl_setopt_array($handle, [
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT_MS => $ms,
            CURLOPT_CONNECTTIMEOUT_MS => min(1500, $ms),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_POSTFIELDS => json_encode($requests, JSON_THROW_ON_ERROR),
            CURLOPT_WRITEFUNCTION => static function ($handle, string $data) use ($buffer): int {
                if (strlen($buffer->body) + strlen($data) > self::MAX_BYTES) {
                    return 0;
                }
                $buffer->body .= $data;

                return strlen($data);
            },
        ]));
        Gateway::check(curl_multi_add_handle($pool, $handle) === CURLM_OK);
        $pending[spl_object_id($handle)] = [$url, $read, $buffer, $handle];
    }

    public static function decode(string $body, int $count): array
    {
        $rows = json_decode($body, false, 32);
        Gateway::check(is_array($rows) && count($rows) === $count);
        $results = [];
        foreach ($rows as $row) {
            $id = $row->id ?? null;
            Gateway::check(is_object($row) && ($row->jsonrpc ?? null) === '2.0'
                && is_int($id) && $id >= 1 && $id <= $count && ! isset($results[$id])
                && ! property_exists($row, 'error') && isset($row->result));
            $results[$id] = is_object($row->result) ? (array) $row->result : $row->result;
        }
        ksort($results);

        return array_values($results);
    }
}
