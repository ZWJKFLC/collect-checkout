<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Theme\ViewRenderEventManager;

final class ResumePayment
{
    /**
     * Show an eligible order's link without waiting for a network call on the account page.
     */
    public function handle(ViewRenderEventManager $event): void
    {
        try {
            $order = $event->getParam('order');

            if (
                ! $order
                || ! $this->owns(request(), $order)
                || $order->status !== 'pending'
                || $order->payment?->method !== 'stapleport'
            ) {
                return;
            }

            $reference = DB::table('stapleport_payments')->where('order_id', $order->id)->value('reference');

            if (! is_string($reference) || ! preg_match('/^[a-f0-9]{32}$/D', $reference)) {
                return;
            }

            $settlement = $this->settlement($order);
            $payment = $settlement?->payment($reference);

            if (
                $payment
                && (int) $payment->order_id === (int) $order->id
                && self::payable($payment)
                && $settlement->eligible($payment, $order, false)
            ) {
                $event->addTemplate('stapleport::resume-payment', [
                    'stapleportCheckout' => self::localPath(route('stapleport.checkout', $reference)),
                ]);
            }
        } catch (Throwable) {
            return;
        }
    }

    /**
     * Check ownership before contacting the network and again after the payment refresh.
     */
    public function refresh(Request $request, string $reference): ?object
    {
        if (
            ! $request->isSecure()
            || ! $request->isMethod('GET')
            || (! auth('customer')->check() && $request->session()->get('stapleport.'.$reference) !== true)
        ) {
            return null;
        }

        $id = DB::table('stapleport_payments')->where('reference', $reference)->value('order_id');
        $orders = app(OrderRepository::class);
        $order = $id ? $orders->findOneWhere(['id' => $id]) : null;

        if (! $order || ! $this->owns($request, $order, $reference)) {
            return null;
        }

        $payment = $this->settlement($order)?->refresh($reference);

        if (! $payment || (int) $payment->order_id !== (int) $id) {
            return null;
        }

        $order = $orders->findOneWhere(['id' => $id]);

        if (! $order || ! $this->owns($request, $order, $reference)) {
            return null;
        }

        $payment->order_number = $order->increment_id;

        return $payment;
    }

    /**
     * Apply the wallet's safety margin before exposing any payment address.
     */
    public static function payable(object $payment): bool
    {
        $now = time();

        return $payment->state === 'pending'
            && $payment->received === '0'
            && $payment->paid_at === null
            && $payment->opened_unix <= $now
            && $payment->expires_unix === $payment->opened_unix + 1800
            && $payment->expires_unix > $now + 15;
    }

    /**
     * Retain the installation prefix that Laravel strips when generating a relative route.
     */
    public static function localPath(string $url): string
    {
        $path = parse_url($url, PHP_URL_PATH) ?? '/';
        Gateway::check(
            is_string($path)
            && str_starts_with($path, '/')
            && ! str_starts_with($path, '//')
            && ! str_contains($path, '\\')
        );

        return $path;
    }

    /**
     * Require an active account on this channel or the original guest checkout session.
     */
    private function owns(Request $request, object $order, ?string $reference = null): bool
    {
        if (
            ! $request->isSecure()
            || ! $request->isMethod('GET')
            || ! $order->channel_id
            || (int) $order->channel_id !== (int) core()->getCurrentChannel()?->id
        ) {
            return false;
        }

        $customer = auth('customer')->user();

        if ($order->is_guest) {
            return ! $customer
                && $order->customer_id === null
                && $reference !== null
                && $request->session()->get('stapleport.'.$reference) === true;
        }

        return $customer
            && $customer->status
            && ! $customer->is_suspended
            && (int) $order->customer_id === (int) $customer->id
            && (! $customer->channel_id || (int) $customer->channel_id === (int) $order->channel_id);
    }

    /**
     * Resolve the order channel's live configuration before validating the stored payment.
     */
    private function settlement(object $order): ?Settlement
    {
        $settings = Settings::forChannelId((int) $order->channel_id);

        return $settings->enabled ? app(Settlement::class, ['gateway' => $settings->gateway()]) : null;
    }
}
