<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Throwable;
use Webkul\Checkout\Facades\Cart;
use Webkul\Payment\Payment\Payment;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Sales\Transformers\OrderResource;

final class Collect extends Payment
{
    protected string $code = 'stapleport';

    public function isAvailable(): bool
    {
        if (config('stapleport.enabled') !== true || ! request()->isSecure()) {
            return false;
        }

        try {
            $cart = $this->getCart();

            return $cart && $cart->is_active && Quote::forCart($cart, app(Gateway::class))['amount'] !== '';
        } catch (Throwable) {
            return false;
        }
    }

    public function getDescription(): string
    {
        $quote = Quote::forCart($this->getCart(), app(Gateway::class));
        $amount = $quote['amount'];
        $fx = $quote['order_currency'] === 'EUR'
            ? "EUR {$quote['order_amount']} at {$quote['rate']} USD/EUR ({$quote['rate_date']}), rounded up to cents. "
            : '';

        return config('stapleport.network') === 'bsc'
            ? $fx."Pay $amount USDT on BNB Smart Chain (BSC, 56). 1 USD = 1 USDT. Network fees apply. Refunds are manual."
            : 'TEST ONLY. '.$fx."$amount test USDSP on Stapleport Testnet (78756). No fulfillment. Never send real funds.";
    }

    public function getRedirectUrl(): string
    {
        abort_unless($this->isAvailable(), 409);
        $cart = $this->getCart();
        $gateway = app(Gateway::class);
        $quote = Quote::forCart($cart, $gateway);

        $reference = Cache::lock('checkout.order.'.$cart->id, 30)->block(10, function () use ($cart, $gateway, $quote) {
            return DB::transaction(function () use ($cart, $gateway, $quote) {
                $locked = $cart->newQuery()->whereKey($cart->id)->lockForUpdate()->firstOrFail();
                $orders = app(OrderRepository::class);
                abort_unless($locked->is_active
                    && $locked->payment?->method === $this->code
                    && Quote::matches($locked, $locked->cart_currency_code, $quote)
                    && ! $orders->findOneWhere(['cart_id' => $cart->id]), 409);

                $data = (new OrderResource($locked))->jsonSerialize();
                $data['payment']['additional'] = null;
                $data['payment']['method_title'] = $this->getTitle().' ('.strtoupper($gateway->asset).')';
                $order = $orders->create($data);
                $reference = bin2hex(random_bytes(16));
                DB::table('stapleport_payments')->insert($quote + [
                    'order_id' => $order->id,
                    'reference' => $reference,
                    'network' => $gateway->network,
                    'pid' => $gateway->pid,
                    'origin' => $gateway->origin,
                ]);
                Cart::deActivateCart();

                return $reference;
            });
        });
        session()->put('stapleport.'.$reference, true);

        return route('stapleport.checkout', $reference);
    }
}
