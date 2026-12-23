<?php

namespace Stapleport\Bagisto;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

final class Controller
{
    private const HEADERS = [
        'Cache-Control' => 'no-store, private',
        'Referrer-Policy' => 'no-referrer',
        'X-Content-Type-Options' => 'nosniff',
    ];

    private function allowed(Request $request, string $reference): bool
    {
        return $request->isSecure() && $request->method() === 'GET'
            && config('stapleport.enabled') === true
            && $request->session()->get('stapleport.'.$reference) === true;
    }

    public function checkout(Request $request, string $reference): Response
    {
        if (! $this->allowed($request, $reference)) {
            return response('Unavailable', 403, self::HEADERS);
        }

        try {
            $payment = app(Settlement::class)->refresh($reference);
            if ($payment->state === 'confirming' || ($payment->state === 'pending' && $payment->received !== '0')) {
                return response('A transfer was detected. Do not pay again. Reload to check or contact the store with reference '.e($reference).'.', 200, self::HEADERS);
            }
            if ($payment->state !== 'pending') {
                return response('Payment status is '.e($payment->state).'. Do not pay again. Check your order with the store.', 200, self::HEADERS);
            }
            $nonce = base64_encode(random_bytes(20));
            $statusUrl = route('stapleport.status', $reference, false);
            $storeUrl = url('/');

            return response()->view('stapleport::checkout', compact('payment', 'nonce', 'statusUrl', 'storeUrl'), 200, self::HEADERS + [
                'Content-Security-Policy' => "default-src 'none'; connect-src 'self'; img-src data:; style-src 'nonce-$nonce'; script-src 'nonce-$nonce'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            ]);
        } catch (Throwable) {
            return response('Checkout unavailable. Retry this page. Do not place a second order.', 503, self::HEADERS);
        }
    }

    public function status(Request $request, string $reference): Response
    {
        if (! $this->allowed($request, $reference)) {
            return response('Unavailable', 403, self::HEADERS);
        }

        try {
            $row = app(Settlement::class)->refresh($reference);
            $value = bcdiv($row->received, '1000000000000000000', 18);
            $received = bccomp($value, bcadd($value, '0', 2), 18) === 0 ? bcadd($value, '0', 2) : rtrim($value, '0');

            return response()->json([
                'reference' => $row->reference, 'state' => $row->state, 'received' => $received,
                'payable' => $row->state === 'pending' && $row->received === '0' && $row->expires_unix > time() + 15,
            ], 200, self::HEADERS);
        } catch (Throwable) {
            return response()->json(['retry' => true], 503, self::HEADERS);
        }
    }
}
