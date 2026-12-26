<?php

namespace Stapleport\Bagisto;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

final class Controller
{
    /**
     * Keep checkout details out of caches and referrers.
     */
    private const HEADERS = [
        'Cache-Control' => 'no-store, private',
        'Referrer-Policy' => 'no-referrer',
        'X-Content-Type-Options' => 'nosniff',
    ];

    /**
     * Share the same authorization and settlement checks across both endpoints.
     */
    public function __construct(private ResumePayment $resume) {}

    /**
     * Render the original checkout or a status message without the payment address.
     */
    public function checkout(Request $request, string $reference): Response
    {
        try {
            $payment = $this->resume->refresh($request, $reference);

            if (! $payment) {
                return $this->message(trans('stapleport::app.unavailable'), 403);
            }

            if (! ResumePayment::payable($payment)) {
                return $this->closed($payment);
            }

            $nonce = base64_encode(random_bytes(20));
            $statusUrl = ResumePayment::localPath(route('stapleport.status', $reference));
            $storeUrl = rtrim(ResumePayment::localPath(url('/')), '/').'/';

            return response()->view('stapleport::checkout', compact('payment', 'nonce', 'statusUrl', 'storeUrl'), 200, self::HEADERS + [
                'Content-Security-Policy' => "default-src 'none'; connect-src 'self'; img-src data:; style-src 'nonce-$nonce'; script-src 'nonce-$nonce'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            ]);
        } catch (Throwable) {
            return $this->message(trans('stapleport::app.checkout-unavailable'), 503);
        }
    }

    /**
     * Poll this order without issuing any new payment authorization.
     */
    public function status(Request $request, string $reference): Response
    {
        try {
            $row = $this->resume->refresh($request, $reference);

            if (! $row) {
                return $this->message(trans('stapleport::app.unavailable'), 403);
            }

            $value = bcdiv($row->received, '1000000000000000000', 18);
            $received = bccomp($value, bcadd($value, '0', 2), 18) === 0 ? bcadd($value, '0', 2) : rtrim($value, '0');

            return response()->json([
                'reference' => $row->reference,
                'state' => $row->state,
                'received' => $received,
                'payable' => ResumePayment::payable($row),
            ], 200, self::HEADERS);
        } catch (Throwable) {
            return response()->json(['retry' => true], 503, self::HEADERS);
        }
    }

    /**
     * Reuse the checkout's translated payment states when an address must stay hidden.
     */
    private function closed(object $payment): Response
    {
        $state = match ($payment->state) {
            'paid' => $payment->network === 'sp-testnet' ? 'test_invoice' : 'paid',
            'pending' => $payment->received === '0' ? 'expired' : 'partial',
            'expired', 'expiring', 'confirming', 'review', 'test_received' => $payment->state,
            default => 'invalid',
        };

        return $this->message(implode("\n\n", [
            trans('stapleport::app.checkout_'.$state),
            trans('stapleport::app.checkout_'.$state.'_detail'),
            trans('stapleport::app.checkout_reference', ['reference' => $payment->reference]),
        ]), 200);
    }

    /**
     * Send translated text without interpreting any substitutions as HTML.
     */
    private function message(string $text, int $status): Response
    {
        return response($text, $status, self::HEADERS + ['Content-Type' => 'text/plain; charset=UTF-8']);
    }
}
