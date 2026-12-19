<?php

namespace Stapleport\Bagisto;

use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\Http;

final class Quote
{
    public static function matches(object $record, string $currency, array $quote): bool
    {
        foreach (self::totals($record, $currency) as $field => $value) {
            if ($quote[$field] !== $value) {
                return false;
            }
        }

        return true;
    }

    private static function totals(object $record, string $currency): array
    {
        foreach ([$currency, $record->base_currency_code, $record->channel_currency_code] as $code) {
            Gateway::check(in_array($code, ['USD', 'EUR'], true));
        }
        $amount = Gateway::amount((string) $record->grand_total);
        $base = Gateway::amount((string) $record->base_grand_total);
        Gateway::check($record->base_currency_code !== $currency || $amount === $base);

        return [
            'order_currency' => $currency,
            'order_amount' => $amount,
            'base_currency' => $record->base_currency_code,
            'base_amount' => $base,
            'channel_currency' => $record->channel_currency_code,
        ];
    }

    public static function forCart(object $cart, Gateway $gateway): array
    {
        $totals = self::totals($cart, $cart->cart_currency_code);
        if ($totals['order_currency'] === 'USD') {
            return $totals + ['amount' => $totals['order_amount'], 'rate' => '1', 'rate_date' => null];
        }

        $key = 'stapleport.fx';
        $cached = session()->get($key);
        $source = [$gateway->origin, $gateway->network, $cart->id];
        $refresh = ($cached['source'] ?? null) !== $source || $cached['expires'] <= time();
        if ($refresh) {
            $response = Http::withoutRedirecting()->connectTimeout(2)->timeout(4)->get($gateway->origin.'/fx/eur');
            Gateway::check($response->ok());
            $fx = $response->json();
        } else {
            $fx = $cached['fx'];
        }
        $quote = self::convert($totals['order_amount'], $fx, new DateTimeImmutable('today', new DateTimeZone('UTC')));
        if ($refresh) {
            session()->put($key, ['source' => $source, 'expires' => time() + 300, 'fx' => $fx]);
        }

        return $totals + $quote;
    }

    public static function convert(string $amount, array $fx, DateTimeImmutable $today): array
    {
        Gateway::check(($fx['currency'] ?? null) === 'EUR' && is_string($fx['usd'] ?? null)
            && is_string($fx['date'] ?? null) && preg_match('/^\d{4}-\d{2}-\d{2}$/D', $fx['date']));
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $fx['date'], new DateTimeZone('UTC'));
        Gateway::check($date && $date->format('Y-m-d') === $fx['date']
            && $date <= $today && $date >= $today->modify('-4 days'));

        return [
            'amount' => self::usd($amount, $fx['usd']),
            'rate' => $fx['usd'],
            'rate_date' => $fx['date'],
        ];
    }

    public static function usd(string $amount, string $rate): string
    {
        Gateway::check((bool) preg_match('/^(0|[1-9][0-9]{0,3})(?:\.[0-9]{1,12})?$/D', $rate));
        $value = bcmul(Gateway::amount($amount), $rate, 14);
        $cents = bcadd($value, '0', 2);

        return Gateway::amount(bccomp($value, $cents, 14) > 0 ? bcadd($cents, '0.01', 2) : $cents);
    }
}
