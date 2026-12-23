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
    public const VERSION = '0.1.1';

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
            : 'TEST ONLY. '.$fx."$amount test USDSP on Stapleport Testnet (78756). Isolated test store only. Never send real funds.";
    }

    public function getRedirectUrl(): string
    {
        abort_unless($this->isAvailable(), 409);
        $cart = $this->getCart();
        $gateway = app(Gateway::class);
        $quote = Quote::forCart($cart, $gateway);

        $reference = bin2hex(random_bytes(16));
        $channel = bin2hex(random_bytes(16));
        $sponsor = config('stapleport.sponsor') === true && class_exists(\phpseclib4\Crypt\Hash::class);
        $path = $sponsor
            ? '0x'.bin2hex((new \phpseclib4\Crypt\Hash('keccak256'))->hash($channel))
            : '0x'.bin2hex(random_bytes(32));
        $snap = $gateway->snapshot($path);
        Gateway::check($snap['received'] === '0');
        $opened = time();
        $invoice = [
            'reference' => $reference,
            'network' => $gateway->network,
            'treasury' => $gateway->treasury,
            'hub' => $gateway->hub,
            'token' => $gateway->token,
            'address' => $snap['address'],
            'block' => $snap['block'],
            'hash' => $snap['hash'],
            'path' => $path,
            'baseline' => $snap['received'],
            'opened_unix' => $opened,
            'expires_unix' => $opened + 1800,
            'test_invoices' => $gateway->network === 'sp-testnet' && config('stapleport.test_invoices') === true,
            'state' => 'pending',
            'pid' => 'direct',
            'origin' => 'local',
            'trade' => $channel,
            'sponsor' => config('stapleport.sponsor') === true ? 'unavailable' : 'off',
        ];

        $reference = Cache::lock('checkout.order.'.$cart->id, 30)->block(10, function () use ($cart, $gateway, $quote, $invoice) {
            return DB::transaction(function () use ($cart, $gateway, $quote, $invoice) {
                $locked = $cart->newQuery()->whereKey($cart->id)->lockForUpdate()->firstOrFail();
                $orders = app(OrderRepository::class);
                abort_unless($locked->is_active
                    && $locked->payment()->lockForUpdate()->first()?->method === $this->code
                    && Quote::matches($locked, $locked->cart_currency_code, $quote)
                    && ! $orders->findOneWhere(['cart_id' => $cart->id]), 409);

                $data = (new OrderResource($locked))->jsonSerialize();
                $data['payment']['additional'] = null;
                $data['payment']['method_title'] = $this->getTitle().' ('.strtoupper($gateway->asset).')';
                $order = $orders->create($data);
                DB::table('stapleport_payments')->insert($quote + $invoice + ['order_id' => $order->id]);
                Cart::deActivateCart();

                return $invoice['reference'];
            });
        });
        if ($sponsor) {
            Sponsor::register($gateway, $invoice, $quote['amount']);
        }
        session()->put('stapleport.'.$reference, true);

        return route('stapleport.checkout', $reference);
    }
}
