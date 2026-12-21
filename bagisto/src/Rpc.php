<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

final class Rpc
{
    public static function batch(string $url, array $calls): array
    {
        $requests = [];
        foreach ($calls as [$method, $params]) {
            Gateway::check(in_array($method, [
                'eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call',
                'eth_estimateGas', 'eth_gasPrice', 'eth_getBalance',
            ], true) && array_is_list($params));
            $requests[] = ['jsonrpc' => '2.0', 'id' => count($requests) + 1, 'method' => $method, 'params' => $params];
        }
        $context = stream_context_create(['http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/json\r\nConnection: close",
            'content' => json_encode($requests, JSON_THROW_ON_ERROR),
            'timeout' => 8,
            'follow_location' => 0,
        ]]);
        $body = @file_get_contents($url, false, $context, 0, 4194305);
        $headers = function_exists("http_get_last_response_headers") ? http_get_last_response_headers() : ($http_response_header ?? []);
        Gateway::check(is_string($body) && strlen($body) <= 4194304
            && (bool) preg_match('~^HTTP/\S+ 200\b~', $headers[0] ?? ''));

        return self::decode($body, count($requests));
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
