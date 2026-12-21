<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Throwable;

final class Sponsor
{
    public static function register(Gateway $gateway, array $invoice, string $amount): void
    {
        try {
            $response = Http::withoutRedirecting()->connectTimeout(2)->timeout(5)
                ->post('https://api.stapleport.com/v1/orders', [
                    'kind' => 'order',
                    'chain_id' => $gateway->chainId,
                    'treasury' => $gateway->treasury,
                    'token' => $gateway->token,
                    'channel' => $invoice['trade'],
                    'expect_amount' => $amount,
                ]);
            $order = $response->json('order');
            Gateway::check($response->successful() && $response->json('success') === true
                && $order['kind'] === 'order' && $order['chain_id'] === $gateway->chainId
                && $order['channel'] === $invoice['trade'] && $order['path'] === $invoice['path']
                && strtolower($order['treasury']) === $gateway->treasury
                && strtolower($order['token']['address']) === $gateway->token
                && strtolower($order['wallet_address']) === $invoice['address']
                && $order['received_base'] === '0'
                && $order['expect_amount'] === bcmul($amount, '1000000000000000000', 0));
            DB::table('stapleport_payments')->where('reference', $invoice['reference'])->update(['sponsor' => 'registered']);
        } catch (Throwable) {
            return;
        }
    }
}
