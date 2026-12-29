<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use phpseclib4\Crypt\Hash;
use Throwable;
use UnexpectedValueException;
use Webkul\CartRule\Exceptions\CouponUsageLimitExceededException;
use Webkul\Checkout\Facades\Cart;
use Webkul\Payment\Payment\Payment;
use Webkul\Sales\Exceptions\InsufficientInventoryException;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Sales\Transformers\OrderResource;

final class Collect extends Payment
{
    public const VERSION = '0.1.8';

    protected string $code = 'stapleport';

    private function checkout(): array
    {
        $cart = $this->getCart();
        Gateway::check(request()->isSecure() && $cart && $cart->is_active);
        $settings = Settings::forChannelId((int) $cart->channel_id);
        Gateway::check($settings->enabled && $settings->channel === core()->getCurrentChannelCode());

        return [$settings, $settings->gateway(), Quote::forCart($cart, $settings)];
    }

    public function isAvailable(): bool
    {
        try {
            $this->checkout();

            return true;
        } catch (Throwable) {
            return false;
        }
    }

    private function displaySetting(string $field): string
    {
        return trim((string) core()->getConfigData(
            'sales.payment_methods.'.$this->code.'.'.$field,
            core()->getCurrentChannelCode(),
            app()->getLocale(),
        ));
    }

    public function getTitle(): string
    {
        $title = $this->displaySetting('title');

        return $title === '' ? config('payment_methods.stapleport.title') : $title;
    }

    public function getImage(): string
    {
        $image = $this->displaySetting('image');
        if ($image !== '') {
            return Storage::url($image);
        }

        $svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">'
            .'<rect width="28" height="28" rx="8" fill="#046450"/>'
            .'<path d="M21 8H11a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7" stroke="#abf9ce" fill="none" stroke-width="3"/></svg>';

        return 'data:image/svg+xml;base64,'.base64_encode($svg);
    }

    public function getDescription(): string
    {
        [, $gateway, $quote] = $this->checkout();
        $fx = $quote['order_currency'] === 'EUR'
            ? trans('stapleport::app.quote-eur', [
                'total' => $quote['order_amount'], 'rate' => $quote['rate'], 'date' => $quote['rate_date'],
            ]).' '
            : '';

        $disclosure = $fx.trans('stapleport::app.'.($gateway->network === 'bsc' ? 'quote-bsc' : 'quote-test'), [
            'amount' => $quote['amount'],
        ]);
        $description = $this->displaySetting('description');

        return $description === '' ? $disclosure : $description.' '.$disclosure;
    }

    private function reject(string $key, int $status = 409): never
    {
        throw new HttpResponseException(response()->json([
            'message' => trans('stapleport::app.'.$key),
        ], $status));
    }

    public function getRedirectUrl(): string
    {
        try {
            [$settings, $gateway, $quote] = $this->checkout();
        } catch (UnexpectedValueException) {
            $this->reject('cart-error');
        }
        $cart = $this->getCart();

        if (session('stapleport_requote') === [$cart->id, $cart->payment?->id]) {
            session()->flash('error', trans('stapleport::app.coupon-error'));

            return route('shop.checkout.cart.index');
        }

        $reference = bin2hex(random_bytes(16));
        $channel = bin2hex(random_bytes(16));
        $sponsor = $settings->sponsor && class_exists(Hash::class);
        $path = $sponsor
            ? '0x'.bin2hex((new Hash('keccak256'))->hash($channel))
            : '0x'.bin2hex(random_bytes(32));
        try {
            $snap = $gateway->snapshot($path);
            Gateway::check($snap['received'] === '0');
        } catch (Throwable) {
            $this->reject('network-error', 503);
        }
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
            'test_invoices' => $gateway->network === 'sp-testnet' && $settings->test_invoices,
            'state' => 'pending',
            'pid' => 'direct',
            'origin' => 'local',
            'trade' => $channel,
            'sponsor' => $settings->sponsor ? 'unavailable' : 'off',
        ];

        try {
            Cache::lock('checkout.order.'.$cart->id, 30)->block(10, function () use ($cart, $gateway, $quote, $invoice) {
                try {
                    $this->reserve($cart, $gateway, $quote, $invoice);
                } catch (CouponUsageLimitExceededException) {
                    session()->put('stapleport_requote', [$cart->id, $cart->payment?->id]);
                    $coupon = $cart->coupon_code;
                    Cart::removeCouponCode();
                    if ($coupon) {
                        $cart->all_items()->where('coupon_code', $coupon)->update(['coupon_code' => null]);
                    }
                    Cart::collectTotals();
                    $this->reject('coupon-error');
                } catch (InsufficientInventoryException) {
                    $this->reject('inventory-error');
                }
            });
        } catch (LockTimeoutException) {
            $this->reject('cart-error');
        }

        if ($sponsor) {
            Sponsor::register($gateway, $invoice, $quote['amount']);
        }
        session()->put('stapleport.'.$reference, true);

        return route('stapleport.checkout', $reference);
    }

    private function reserve(object $cart, Gateway $gateway, array $quote, array $invoice): void
    {
        DB::transaction(function () use ($cart, $gateway, $quote, $invoice) {
            $locked = $cart->newQuery()->whereKey($cart->id)->lockForUpdate()->first();
            $orders = app(OrderRepository::class);
            if (! $locked?->is_active
                || $locked->channel_id !== $cart->channel_id
                || $locked->payment()->lockForUpdate()->first()?->method !== $this->code
                || ! Quote::matches($locked, $locked->cart_currency_code, $quote)
                || $orders->findOneWhere(['cart_id' => $cart->id])) {
                $this->reject('cart-error');
            }

            $data = (new OrderResource($locked))->jsonSerialize();
            $data['payment']['additional'] = null;
            $data['payment']['method_title'] = $this->getTitle().' ('.strtoupper($gateway->asset).')';
            $order = $orders->create($data);
            Reservation::capture($order);
            DB::table('stapleport_payments')->insert($quote + $invoice + ['order_id' => $order->id]);
            Cart::deActivateCart();
        });
    }
}
