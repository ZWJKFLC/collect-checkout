<?php

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Stapleport\Bagisto\Gateway;
use Symfony\Component\HttpFoundation\Response;
use Webkul\Checkout\Facades\Cart;
use Webkul\Checkout\Models\Cart as Basket;
use Webkul\Checkout\Models\CartAddress;
use Webkul\Checkout\Models\CartItem;
use Webkul\Checkout\Models\CartPayment;
use Webkul\Customer\Models\Customer;
use Webkul\Payment\Facades\Payment;
use Webkul\Product\Models\Product;
use Webkul\Sales\Repositories\OrderRepository;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function expectResume(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

expectResume(
    app()->environment('testing')
    && str_ends_with(DB::connection()->getDatabaseName(), '_test')
    && config('app.url') === 'https://store.example.org',
    'Use an isolated test store.'
);

Mail::fake();
Queue::fake();
Http::preventStrayRequests();
session()->start();
config([
    'stapleport.enabled' => true,
    'stapleport.network' => 'bsc',
    'stapleport.treasury' => '0x'.str_repeat('1', 40),
    'stapleport.sponsor' => false,
    'fixture.received' => '0',
    'fixture.calls' => 0,
]);
$app->bind(Gateway::class, static fn ($app, array $parameters) => new class($parameters['network'], $parameters['treasury']) extends Gateway
{
    /**
     * Simulate finalized chain observations for the original order address.
     */
    public function snapshot(string $path, ?object $saved = null): array
    {
        config(['fixture.calls' => config('fixture.calls') + 1]);

        if (config('fixture.offline')) {
            throw new RuntimeException('Network unavailable');
        }

        return [
            'address' => '0x'.substr(hash('sha256', $path), 0, 40),
            'block' => $saved ? '0x2' : '0x1',
            'hash' => '0x'.str_repeat('a', 64),
            'received' => config('fixture.received'),
            'balance' => config('fixture.received'),
            'time' => time(),
        ];
    }
});

function resumeRequest(string $path, string $base = '', string $proxy = ''): Response
{
    $request = Request::create(config('app.url').$base.$path, 'GET', [], [], [], [
        'SCRIPT_NAME' => $base.'/index.php',
        'SCRIPT_FILENAME' => public_path('index.php'),
        'HTTP_X_FORWARDED_PREFIX' => $proxy,
    ]);
    $request->setLaravelSession(session()->driver());
    app()->instance('request', $request);

    return app('router')->getRoutes()->match($request)->run();
}

Request::setTrustedProxies(['127.0.0.1'], Request::HEADER_X_FORWARDED_PREFIX);
DB::beginTransaction();
try {
    $owner = Customer::factory()->create();
    $other = Customer::factory()->create();
    $guard = auth('customer');
    $guard->setUser($owner);
    $product = Product::factory()->virtual()->create();
    $cart = Basket::factory()->create([
        'customer_id' => $owner->id, 'customer_email' => $owner->email, 'is_guest' => false,
        'grand_total' => 12.50, 'base_grand_total' => 12.50, 'sub_total' => 12.50, 'base_sub_total' => 12.50,
        'items_qty' => 1, 'is_active' => 1,
    ]);
    CartAddress::factory()->create(['cart_id' => $cart->id]);
    CartPayment::factory()->create(['cart_id' => $cart->id, 'method' => 'stapleport', 'method_title' => 'Stapleport Collect']);
    CartItem::factory()->create([
        'cart_id' => $cart->id, 'product_id' => $product->id, 'type' => $product->type,
        'sku' => $product->sku, 'name' => 'Resume test',
    ] + array_fill_keys(['price', 'price_incl_tax', 'base_price', 'base_price_incl_tax', 'total', 'total_incl_tax', 'base_total', 'base_total_incl_tax'], 12.50));
    Cart::setCart($cart->fresh());
    $reference = basename(Payment::getRedirectUrl($cart->fresh()));
    $checkout = '/stapleport/checkout/'.$reference;
    $status = '/stapleport/status/'.$reference;
    $key = 'stapleport.'.$reference;
    $payments = DB::table('stapleport_payments')->where('reference', $reference);
    $payment = $payments->first();
    $order = app(OrderRepository::class)->find($payment->order_id);
    $button = static fn () => view_render_event('bagisto.shop.customers.account.orders.view.before', ['order' => $order->fresh()]);
    $denied = static function () use ($checkout, $status, $button, $reference): void {
        $calls = config('fixture.calls');
        expectResume(! str_contains($button(), $reference), 'Unauthorized order link exposed');
        foreach ([$checkout, $status] as $path) {
            expectResume(resumeRequest($path)->getStatusCode() === 403, 'Unauthorized payment access');
        }
        expectResume(config('fixture.calls') === $calls, 'Unauthorized access contacted the network');
    };
    expectResume(session($key) === true, 'Missing original session');
    $guard->setUser($other);
    $denied();
    $guard->forgetUser();
    $denied();
    session()->forget($key);
    $denied();
    $guard->setUser($owner);
    $owner->status = 0;
    $denied();
    $owner->status = 1;
    $owner->is_suspended = true;
    $denied();
    $owner->is_suspended = false;
    $owner->channel_id = $order->channel_id + 10;
    $denied();
    $owner->channel_id = $order->channel_id;
    $channel = core()->getCurrentChannel();
    $otherChannel = clone $channel;
    $otherChannel->id = $channel->id + 10;
    core()->setCurrentChannel($otherChannel);
    $denied();
    core()->setCurrentChannel($channel);
    config(['stapleport.enabled' => false]);
    $denied();
    config(['stapleport.enabled' => true]);

    $order->update(['is_guest' => true, 'customer_id' => null]);
    $guard->forgetUser();
    $denied();
    session()->put($key, true);
    expectResume(str_contains(resumeRequest($checkout)->getContent(), $payment->address), 'Original guest session denied');
    $guard->setUser($other);
    $denied();
    session()->forget($key);
    $order->update(['is_guest' => false, 'customer_id' => $owner->id]);
    $guard->setUser($owner);

    foreach ([['', ''], ['/shop', ''], ['', '/front'], ['/shop', '/front']] as [$base, $proxy]) {
        $prefix = $proxy.$base;
        $page = resumeRequest($checkout, $base, $proxy);
        $html = $page->getContent();
        expectResume($page->isSuccessful() && str_contains($html, $payment->address), 'Owner could not resume on '.$prefix);
        expectResume(str_contains($html, 'data-status="'.$prefix.$status.'"'), 'Lost polling prefix '.$prefix);
        expectResume(str_contains($html, 'href="'.$prefix.'/"'), 'Lost shop return path '.$prefix);
        expectResume(str_contains($html, 'data-expiry="'.$payment->expires_unix.'"'), 'Expiry changed');
        $calls = config('fixture.calls');
        expectResume(str_contains($button(), 'href="'.$prefix.$checkout.'"'), 'Missing order action '.$prefix);
        expectResume(config('fixture.calls') === $calls, 'Order page contacted the network');
        $json = json_decode(resumeRequest($status, $base, $proxy)->getContent(), true, flags: JSON_THROW_ON_ERROR);
        expectResume($json['payable'] === true && $json['reference'] === $reference, 'Polling failed');
    }
    expectResume(! session()->has($key), 'Owner resume created a transferable session grant');
    expectResume($payments->first()->amount === $payment->amount && $payments->first()->address === $payment->address, 'Requoted payment');
    expectResume(DB::table('orders')->where('cart_id', $cart->id)->count() === 1, 'Duplicated the order');

    $hidden = static function () use ($button, $reference, $checkout, $payment): void {
        expectResume(! str_contains($button(), $reference), 'Closed order still offers payment');
        $page = resumeRequest($checkout);
        expectResume($page->isSuccessful() && ! str_contains($page->getContent(), $payment->address), 'Closed checkout exposed its address');
        expectResume(! str_contains($page->getContent(), 'stapleport::'), 'Untranslated payment status');
    };
    config(['fixture.offline' => true]);
    expectResume(resumeRequest($checkout)->getStatusCode() === 503, 'Offline checkout reopened');
    config(['fixture.offline' => false, 'stapleport.treasury' => '0x'.str_repeat('2', 40)]);
    expectResume(! str_contains($button(), $reference) && resumeRequest($checkout)->getStatusCode() === 503, 'Changed treasury accepted');
    config(['stapleport.treasury' => $payment->treasury]);
    $order->update(['grand_total' => 12.51]);
    $hidden();
    $order->update(['grand_total' => 12.50]);
    foreach (['confirming', 'expiring', 'expired', 'review', 'paid', 'test_received'] as $state) {
        $payments->update(['state' => $state]);
        $hidden();
    }
    $payments->update(['state' => 'pending', 'opened_unix' => time() - 1790, 'expires_unix' => time() + 10]);
    $hidden();
    $payments->update(['opened_unix' => $payment->opened_unix, 'expires_unix' => $payment->expires_unix]);
    config(['fixture.received' => '1000000000000000000']);
    $json = json_decode(resumeRequest($status)->getContent(), true, flags: JSON_THROW_ON_ERROR);
    expectResume($json['payable'] === false, 'Partial transfer allowed another payment');
    $hidden();
    echo "Resume, guest isolation, account switching, channel, amount, expiry, receipt and path checks passed.\n";
} finally {
    DB::rollBack();
}
