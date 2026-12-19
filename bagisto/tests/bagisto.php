<?php

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Stapleport\Bagisto\Collect;
use Stapleport\Bagisto\Gateway;
use Webkul\Checkout\Facades\Cart;
use Webkul\Checkout\Models\Cart as Basket;
use Webkul\Checkout\Models\CartAddress;
use Webkul\Checkout\Models\CartItem;
use Webkul\Checkout\Models\CartPayment;
use Webkul\Checkout\Models\CartShippingRate;
use Webkul\Payment\Facades\Payment;
use Webkul\Product\Models\Product;
use Webkul\Sales\Repositories\OrderRepository;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function expectCollect(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

expectCollect(app()->environment('testing') && str_ends_with(DB::connection()->getDatabaseName(), '_test')
    && config('app.url') === 'https://store.example.org' && getenv('COLLECT_FIXTURE_KEY'), 'Use an isolated test store and gateway.mjs.');

Mail::fake();
Queue::fake();
config([
    'stapleport.enabled' => true,
    'stapleport.origin' => 'https://pay.example.org',
    'stapleport.pid' => '1234',
    'stapleport.key' => getenv('COLLECT_FIXTURE_KEY'),
]);
session()->start();
Http::preventStrayRequests();
$fxCalls = 0;
$fxAvailable = false;
Http::fake(function ($request) use (&$fxCalls, &$fxAvailable) {
    if ($request->url() === 'https://pay.example.org/fx/eur' && $request->method() === 'GET') {
        $fxCalls++;

        return Http::response(['currency' => 'EUR', 'usd' => '1.1723', 'date' => gmdate('Y-m-d')], $fxAvailable ? 200 : 503);
    }

    $port = config('stapleport.network') === 'bsc' ? 17351 : 17352;
    expectCollect(str_starts_with($request->url(), 'https://pay.example.org/'), 'Unexpected endpoint');
    $curl = curl_init('http://127.0.0.1:'.$port.parse_url($request->url(), PHP_URL_PATH));
    curl_setopt_array($curl, [
        CURLOPT_POSTFIELDS => $request->body(),
        CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_PROXY => '',
        CURLOPT_TIMEOUT => 5,
    ]);
    $body = curl_exec($curl);

    return Http::response($body, curl_getinfo($curl, CURLINFO_HTTP_CODE));
});

function callCollect(string $url)
{
    $request = Request::create($url);
    if (! str_contains($url, '/checkout/')) {
        return app(Illuminate\Contracts\Http\Kernel::class)->handle($request);
    }
    $request->setLaravelSession(session()->driver());
    app()->instance('request', $request);

    return app('router')->getRoutes()->match($request)->run();
}

DB::beginTransaction();
try {
    foreach ([['sp-testnet', 'USD'], ['bsc', 'USD'], ['bsc', 'EUR']] as [$network, $currency]) {
        config(['stapleport.network' => $network]);
        $physical = $currency === 'USD';
        $product = $physical ? Product::factory()->simple()->create() : Product::factory()->virtual()->create();
        $cart = Basket::factory()->create([
            'grand_total' => '12.50', 'base_grand_total' => '12.50',
            'sub_total' => '12.50', 'base_sub_total' => '12.50',
            'cart_currency_code' => $currency, 'base_currency_code' => $currency, 'channel_currency_code' => $currency,
            'items_qty' => 1, 'is_active' => 1,
        ]);
        CartAddress::factory()->create(['cart_id' => $cart->id]);
        if ($physical) {
            $product->attribute_values()->create([
                'attribute_id' => DB::table('attributes')->where('code', 'manage_stock')->value('id'),
                'boolean_value' => true,
            ]);
            $product->inventories()->create([
                'qty' => 10,
                'inventory_source_id' => core()->getCurrentChannel()->inventory_sources->first()->id,
            ]);
            $address = CartAddress::factory()->create(['cart_id' => $cart->id, 'address_type' => CartAddress::ADDRESS_TYPE_SHIPPING]);
            CartShippingRate::factory()->create([
                'cart_id' => $cart->id, 'cart_address_id' => $address->id,
                'method' => 'free_free', 'method_title' => 'Free', 'carrier' => 'free', 'carrier_title' => 'Free',
            ]);
            $cart->update(['shipping_method' => 'free_free']);
        }
        CartPayment::factory()->create(['cart_id' => $cart->id, 'method' => 'stapleport', 'method_title' => 'Stapleport Collect']);
        CartItem::factory()->create([
            'cart_id' => $cart->id,
            'product_id' => $product->id,
            'type' => $product->type,
            'sku' => $product->sku,
            'name' => 'Test item',
        ] + array_fill_keys(['price', 'price_incl_tax', 'base_price', 'base_price_incl_tax', 'total', 'total_incl_tax', 'base_total', 'base_total_incl_tax'], '12.50'));
        Cart::setCart($cart->fresh());
        $method = app(Collect::class);
        if ($currency === 'EUR') {
            expectCollect(! $method->isAvailable(), 'Accepted failed FX service');
            $fxAvailable = true;
        }
        expectCollect($method->isAvailable(), 'Method unavailable');
        $method->getCart()->cart_currency_code = 'GBP';
        expectCollect(! $method->isAvailable(), 'Accepted GBP');
        $method->getCart()->cart_currency_code = $currency;
        $entry = collect(Payment::getPaymentMethods())->firstWhere('method', 'stapleport');
        expectCollect($entry['method_title'] === 'Stapleport Collect' && str_contains($entry['description'], '12.50'), 'Missing disclosure');
        $url = Payment::getRedirectUrl($cart->fresh());
        if ($physical) {
            expectCollect($product->ordered_inventories()->sum('qty') == 1, 'Expected reservation before redirect');
        }
        $fxAvailable = false;
        session()->forget('stapleport.fx');
        $response = callCollect($url);
        expectCollect($response->isRedirect() && str_starts_with($response->getTargetUrl(), 'https://pay.example.org/pay/'), 'Gateway redirect failed');
        expectCollect(callCollect($url)->getTargetUrl() === $response->getTargetUrl(), 'Retry changed checkout');
        $row = DB::table('stapleport_payments')->where('reference', basename($url))->first();
        expectCollect($row->amount === ($currency === 'EUR' ? '14.66' : '12.50')
            && $row->order_currency === $currency && $row->order_amount === '12.50', 'Price changed');
        $invoices = DB::table('invoices')->where('order_id', $row->order_id);
        $transactions = DB::table('order_transactions')->where('order_id', $row->order_id);
        $query = file_get_contents('http://127.0.0.1:17353/');
        $result = app(Gateway::class)->query($row->reference, $row->trade, $row->amount);
        expectCollect(callCollect(route('stapleport.return').$query)->isSuccessful() && ! $invoices->exists(), 'Return invoiced');
        $endpoint = route('stapleport.notify');
        if ($network === 'sp-testnet') {
            expectCollect($query === '' && $result['status'] === 0 && $result['collect_status'] === 'test_paid', 'Test isolation');
            expectCollect(callCollect($endpoint.'?trade_status=TRADE_SUCCESS')->getStatusCode() === 400
                && ! $invoices->exists() && ! $transactions->exists(), 'Invoiced test order');
            expectCollect($product->ordered_inventories()->sum('qty') == 1, 'Test inventory unexpectedly released');
            app(OrderRepository::class)->cancel($row->order_id);
            expectCollect($product->ordered_inventories()->sum('qty') == 0, 'Reservation still held after cancellation');
            echo "SP 78756 test_paid, no callback, no invoice or transaction, manual cancellation released reservation\n";

            continue;
        }

        expectCollect($result['status'] === 1 && $query !== '', 'Missing paid callback');
        $notify = $endpoint.$query;
        expectCollect(callCollect($notify.'&money=12.50')->getStatusCode() === 400, 'Accepted duplicate parameter');
        expectCollect(callCollect(str_replace($row->amount, '12.51', $notify))->getStatusCode() === 400, 'Accepted wrong amount');
        expectCollect(callCollect(str_replace('https:', 'http:', $notify))->getStatusCode() === 400, 'Accepted HTTP');
        $order = DB::table('orders')->where('id', $row->order_id);
        $order->update(['grand_total' => '12.51']);
        expectCollect(callCollect($notify)->getStatusCode() === 400 && ! $invoices->exists(), 'Accepted modified order');
        $order->update(['grand_total' => '12.50']);
        expectCollect(callCollect($notify)->getContent() === 'success', 'Valid payment failed');
        expectCollect(callCollect($notify)->getContent() === 'success', 'Replay failed');
        expectCollect($invoices->count() === 1 && $transactions->count() === 1 && $transactions->value('transaction_id') === $row->trade
            && $invoices->value('state') === 'paid' && (float) $invoices->value('grand_total') === 12.5, 'Wrong records');
        expectCollect($order->value('status') === ($physical ? 'processing' : 'completed'), 'Unexpected order status');
        echo "BSC simulated $currency 12.50 to USDT $row->amount, one paid invoice, one transaction after replay, order ".$order->value('status')."\n";
    }
    expectCollect($fxCalls === 2, 'Unexpected FX requests');
} finally {
    DB::rollBack();
}
