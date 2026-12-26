<?php

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use phpseclib4\Crypt\Hash;
use Stapleport\Bagisto\Collect;
use Stapleport\Bagisto\Gateway;
use Stapleport\Bagisto\UnverifiedReceipt;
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
    && config('app.url') === 'https://store.example.org', 'Use an isolated test store.');

$real = getenv('SP_REAL_TEST') === '1';
$total = $real && getenv('SP_TEST_AMOUNT') !== false ? getenv('SP_TEST_AMOUNT') : '12.50';
expectCollect(preg_match('/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/D', $total) === 1 && bccomp($total, '0', 2) > 0, 'Invalid SP_TEST_AMOUNT.');
$total = bcadd($total, '0', 2);
$treasury = $real ? strtolower((string) getenv('SP_TEST_TREASURY')) : '0x'.str_repeat('1', 40);
expectCollect(preg_match('/^0x[0-9a-f]{40}$/D', $treasury) === 1, 'Set SP_TEST_TREASURY to a testnet wallet address.');
Mail::fake();
Queue::fake();
config([
    'stapleport.enabled' => true,
    'stapleport.treasury' => $treasury,
    'stapleport.rpc' => $real ? (getenv('SP_TEST_RPC') ?: '') : '',
    'stapleport.eur_rate' => '1.1723',
    'stapleport.eur_date' => gmdate('Y-m-d'),
]);
session()->start();
if (! $real) {
    config(['stapleport.network' => 'sp-testnet', 'stapleport.rpc' => 'https://rpc.example.org']);
    $prior = app(Gateway::class, ['network' => 'bsc', 'treasury' => '0x'.str_repeat('c', 40)]);
    expectCollect($prior->chainId === 56 && $prior->treasury === '0x'.str_repeat('c', 40)
        && $prior->rpc !== 'https://rpc.example.org' && app(Gateway::class)->rpc === 'https://rpc.example.org',
        'History used the current network or modified the configured RPC');
    config(['stapleport.rpc' => '']);
    Http::preventStrayRequests();
    Http::fake(static function ($request) {
        config(['fixture.calls' => config('fixture.calls', 0) + 1]);
        if (! config('stapleport.sponsor') || $request->url() !== 'https://api.stapleport.com/v1/orders') {
            throw new RuntimeException('Unexpected request');
        }
        if (config('fixture.down')) {
            return Http::response([], 503);
        }
        $order = $request->data();
        $order['path'] = '0x'.bin2hex((new Hash('keccak256'))->hash($order['channel']));
        $order['wallet_address'] = '0x'.substr(hash('sha256', $order['path']), 0, 40);
        $order['token'] = ['address' => $order['token']];
        $order['received_base'] = '0';
        $order['expect_amount'] = bcmul($order['expect_amount'], '1000000000000000000', 0);

        return Http::response(['success' => true, 'order' => $order], 201);
    });
    app()->bind(Gateway::class, static fn ($app, array $parameters) => new class($parameters['network'] ?? config('stapleport.network'), $parameters['treasury'] ?? config('stapleport.treasury')) extends Gateway
    {
        public function snapshot(string $path, ?object $saved = null): array
        {
            config(['fixture.lastNetwork' => $this->network, 'fixture.lastTreasury' => $this->treasury]);
            if (config('fixture.outage')) {
                throw new RuntimeException('RPC timeout at https://rpc.example.org/private');
            }
            if (config('fixture.unverified')) {
                throw new UnverifiedReceipt;
            }
            $received = config('fixture.received');

            return [
                'address' => '0x'.substr(hash('sha256', $path), 0, 40),
                'block' => $saved && ! config('fixture.stale') ? '0x2' : '0x1',
                'hash' => '0x'.str_repeat('a', 64),
                'received' => $received,
                'balance' => $received,
                'time' => time(),
            ];
        }
    });
}

function callCollect(string $url)
{
    $request = Request::create($url);
    $request->setLaravelSession(session()->driver());
    app()->instance('request', $request);

    return app('router')->getRoutes()->match($request)->run();
}

function collectStatus(string $url, int $retries = 0): array
{
    $response = callCollect($url);
    while ($response->getStatusCode() === 503 && $retries-- > 0) {
        sleep(5);
        $response = callCollect($url);
    }
    expectCollect($response->isSuccessful(), 'Status returned HTTP '.$response->getStatusCode());
    $result = json_decode($response->getContent(), true, flags: JSON_THROW_ON_ERROR);
    expectCollect(isset($result['state'], $result['received']), 'Malformed status');

    return $result;
}

$cases = $real ? [['sp-testnet', 'USD', 'real']] : [
    ['sp-testnet', 'USD', 'test_received'],
    ['sp-testnet', 'USD', 'paid'],
    ['bsc', 'USD', 'paid'],
    ['bsc', 'EUR', 'paid'],
    ['bsc', 'USD', 'cancelled'],
    ['bsc', 'USD', 'modified'],
    ['bsc', 'USD', 'switched'],
    ['bsc', 'USD', 'unverified'],
    ['bsc', 'USD', 'rollback'],
    ['bsc', 'USD', 'mismatch'],
    ['bsc', 'USD', 'historical'],
    ['sp-testnet', 'USD', 'historical-test'],
    ['bsc', 'USD', 'overpaid'],
    ['bsc', 'USD', 'expired'],
    ['bsc', 'USD', 'late'],
    ['sp-testnet', 'USD', 'disabled'],
    ['bsc', 'USD', 'registered'],
    ['bsc', 'USD', 'unavailable'],
];

DB::beginTransaction();
try {
    foreach ($cases as [$network, $currency, $case]) {
        config([
            'stapleport.network' => $network,
            'stapleport.test_invoices' => $network === 'sp-testnet' && $case !== 'test_received',
            'stapleport.sponsor' => in_array($case, ['registered', 'unavailable'], true),
            'fixture.down' => $case === 'unavailable',
            'fixture.calls' => 0,
            'fixture.received' => '0',
        ]);
        $physical = $currency === 'USD';
        $product = $physical ? Product::factory()->simple()->create() : Product::factory()->virtual()->create();
        $cart = Basket::factory()->create([
            'grand_total' => $total, 'base_grand_total' => $total,
            'sub_total' => $total, 'base_sub_total' => $total,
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
        ] + array_fill_keys(['price', 'price_incl_tax', 'base_price', 'base_price_incl_tax', 'total', 'total_incl_tax', 'base_total', 'base_total_incl_tax'], $total));
        Cart::setCart($cart->fresh());
        $method = app(Collect::class);
        if ($currency === 'EUR') {
            config(['stapleport.eur_date' => '2000-01-01']);
            expectCollect(! $method->isAvailable(), 'Accepted stale FX rate');
            config(['stapleport.eur_date' => gmdate('Y-m-d')]);
        }
        expectCollect($method->isAvailable(), 'Method unavailable');
        $method->getCart()->cart_currency_code = 'GBP';
        expectCollect(! $method->isAvailable(), 'Accepted GBP');
        $method->getCart()->cart_currency_code = $currency;
        $entry = collect(Payment::getPaymentMethods())->firstWhere('method', 'stapleport');
        expectCollect($entry['method_title'] === 'Stapleport Collect' && str_contains($entry['description'], $total), 'Missing disclosure');
        if ($case === 'paid' && $network === 'bsc' && $physical) {
            foreach (['outage', 'unverified'] as $fault) {
                config(['fixture.'.$fault => true]);
                try {
                    Payment::getRedirectUrl($cart->fresh());
                    throw new RuntimeException('Order accepted without a verified empty address');
                } catch (HttpResponseException $e) {
                    $response = $e->getResponse();
                    expectCollect($response->getStatusCode() === 503
                        && $response->getData(true) === ['message' => trans('stapleport::app.network-error')]
                        && ! str_contains($response->getContent(), 'rpc.example.org'), 'Invalid network error');
                } finally {
                    config(['fixture.'.$fault => false]);
                }
                expectCollect($cart->fresh()->is_active && ! DB::table('orders')->where('cart_id', $cart->id)->exists()
                    && $product->ordered_inventories()->sum('qty') == 0, 'RPC outage left a reservation');
            }
        }
        $url = Payment::getRedirectUrl($cart->fresh());
        if ($physical) {
            expectCollect($product->ordered_inventories()->sum('qty') == 1, 'Expected reservation before redirect');
        }
        $reference = basename($url);
        $payments = DB::table('stapleport_payments')->where('reference', $reference);
        $row = $payments->first();
        expectCollect($row && $row->network === $network && $row->treasury === $treasury
            && $row->amount === ($currency === 'EUR' ? '14.66' : $total)
            && $row->order_currency === $currency && $row->order_amount === $total, 'Wrong payment details');
        if (! $real) {
            expectCollect(config('fixture.calls') === (config('stapleport.sponsor') ? 1 : 0)
                && $row->sponsor === (config('stapleport.sponsor') ? $case : 'off'), 'Invalid sponsorship');
        }
        $status = config('app.url').'/stapleport/status/'.$reference;
        $key = 'stapleport.'.$reference;
        $access = session()->pull($key);
        foreach ([$url, $status] as $endpoint) {
            expectCollect(in_array(callCollect($endpoint)->getStatusCode(), [403, 404], true), 'Missing session allowed');
        }
        session()->put($key, $access);
        if (! $real && $case === 'test_received') {
            DB::table('orders')->where('id', $row->order_id)->update(['increment_id' => 'SHOP-00042']);
        }
        $number = DB::table('orders')->where('id', $row->order_id)->value('increment_id');
        $label = trans('stapleport::app.checkout_order', ['order' => $number]);
        for ($attempt = 0; $attempt < 2; $attempt++) {
            $page = callCollect($url);
            expectCollect($page->isSuccessful() && str_contains(strtolower($page->getContent()), strtolower($row->address))
                && str_contains($page->getContent(), $row->amount), 'Checkout details missing');
            expectCollect(str_contains($page->getContent(), '<h1>'.e($label).'</h1>'), 'Wrong customer-facing order number');
        }
        expectCollect($payments->value('address') === $row->address, 'Retry changed address');
        if (getenv('SP_RENDER')) {
            file_put_contents(getenv('SP_RENDER').'/'.$network.'.html', $page->getContent());
        }
        $invoices = DB::table('invoices')->where('order_id', $row->order_id);
        $transactions = DB::table('order_transactions')->where('order_id', $row->order_id);
        $order = DB::table('orders')->where('id', $row->order_id);
        $unpaid = static function () use ($payments, $invoices, $transactions, $case) {
            expectCollect(! $invoices->exists() && ! $transactions->exists() && $payments->value('paid_at') === null,
                "Unexpected settlement for $case");
        };
        $initial = collectStatus($status, $real ? 2 : 0);
        expectCollect($initial['state'] === 'pending' && bccomp($initial['received'], '0', 18) === 0
            && $initial['reference'] === $reference && $initial['payable'] === true, 'Not initially pending');
        $unpaid();
        if ($real) {
            echo "TEST ONLY 78756 address=$row->address amount=$row->amount reference=$reference\n";
            fflush(STDOUT);
            $deadline = time() + 600;
            do {
                sleep(5);
                $result = collectStatus($status, 2);
            } while ($result['state'] === 'pending' && time() < $deadline);
        } else {
            $wei = bcmul($row->amount, '1000000000000000000', 0);
            if ($case === 'paid') {
                config(['fixture.received' => '1000000000000000000']);
                $partial = collectStatus($status);
                expectCollect($partial['state'] === 'pending' && bccomp($partial['received'], '1', 18) === 0, 'Wrong partial status');
                expectCollect(! $partial['payable'] && ! str_contains(callCollect($url)->getContent(), $row->address), 'Partial exposed address');
                config(['fixture.received' => '0']);
                expectCollect(callCollect($status)->getStatusCode() === 503 && callCollect($url)->getStatusCode() === 503
                    && $payments->value('received') === '1000000000000000000', 'Regression cleared previous receipt');
                $unpaid();
            } elseif ($case === 'unverified' || $case === 'rollback') {
                config(['fixture.unverified' => $case === 'unverified', 'fixture.stale' => $case === 'rollback', 'fixture.received' => $wei]);
                expectCollect(callCollect($status)->getStatusCode() === 503, 'Invalid snapshot accepted');
                config(['fixture.unverified' => false, 'fixture.stale' => false, 'fixture.received' => '0']);
                $held = collectStatus($status);
                expectCollect($held['state'] === 'confirming' && ! $held['payable'] && $held['received'] === '0.00'
                    && ! str_contains(callCollect($url)->getContent(), $row->address), 'Zero after a failed receipt check reopened checkout');
                $unpaid();
            } elseif ($case === 'mismatch') {
                config(['stapleport.network' => 'sp-testnet']);
                expectCollect(callCollect($status)->getStatusCode() === 503, 'Network mismatch accepted');
                config(['stapleport.network' => $network, 'stapleport.treasury' => '0x'.str_repeat('c', 40)]);
                expectCollect(callCollect($status)->getStatusCode() === 503, 'Treasury mismatch accepted');
                config(['stapleport.treasury' => $treasury]);
                $payments->update(['pid' => 'legacy']);
                expectCollect(callCollect($status)->getStatusCode() === 503, 'Legacy checkout accepted');
                $payments->update(['pid' => 'direct']);
                $unpaid();
            } elseif (in_array($case, ['historical', 'historical-test'], true)) {
                $other = $network === 'bsc' ? 'sp-testnet' : 'bsc';
                $changed = '0x'.str_repeat('c', 40);
                $one = ['reference' => $reference];
                $inspect = $one + ['--inspect' => true, '--operator' => 'staging'];
                config(['stapleport.network' => $other, 'stapleport.treasury' => $changed, 'fixture.received' => $wei,
                    'fixture.lastNetwork' => null, 'fixture.lastTreasury' => null]);
                expectCollect(Artisan::call('stapleport:reconcile', ['--history' => true]) === 0, 'History failed');
                $history = Artisan::output();
                expectCollect(str_contains($history, "reference=$reference state=pending network=$network")
                    && str_contains($history, 'reason=network'), 'History missed old network');
                expectCollect(Artisan::call('stapleport:reconcile', ['--history' => true, '--after' => $row->order_id]) === 0
                    && ! str_contains(Artisan::output(), $reference), 'History cursor ignored');
                expectCollect(Artisan::call('stapleport:reconcile') === 0
                    && str_contains(Artisan::output(), '--history'), 'No warning for skipped payment');
                expectCollect(Artisan::call('stapleport:reconcile', $one) !== 0, 'Mismatched normal reconciliation accepted');
                config(['stapleport.network' => $network]);
                expectCollect(Artisan::call('stapleport:reconcile', ['--history' => true]) === 0
                    && str_contains(Artisan::output(), 'reason=treasury'), 'Changed treasury not visible');
                config(['stapleport.enabled' => false, 'stapleport.network' => $other]);
                expectCollect(Artisan::call('stapleport:reconcile', ['--history' => true]) === 0
                    && str_contains(Artisan::output(), 'reason=disabled'), 'Disabled method not visible');
                expectCollect(Artisan::call('stapleport:reconcile', $one) !== 0
                    && Artisan::call('stapleport:reconcile', $one + ['--inspect' => true]) !== 0
                    && Artisan::call('stapleport:reconcile', $inspect + ['--history' => true]) !== 0
                    && ! config('fixture.lastNetwork'), 'Disabled checkout, invalid options or history performed RPC');
                expectCollect(Artisan::call('stapleport:reconcile', $inspect) === 0
                    && str_contains(Artisan::output(), "received_base=$wei")
                    && config('fixture.lastNetwork') === $network && config('fixture.lastTreasury') === $treasury
                    && $payments->value('state') === 'confirming', 'Inspection lost the original payment');
                $unpaid();
                config(['stapleport.enabled' => true, 'stapleport.network' => $network, 'stapleport.treasury' => $treasury,
                    'stapleport.test_invoices' => false, 'fixture.received' => '0']);
                expectCollect(! collectStatus($status)['payable'], 'Inspection allowed duplicate payment');
                config(['fixture.received' => $wei]);
                foreach ([1, 2] as $attempt) {
                    expectCollect(Artisan::call('stapleport:reconcile', $one + ['--operator' => 'staging']) === 0, 'Retry failed');
                }
            } elseif ($case === 'disabled') {
                config(['stapleport.test_invoices' => false]);
            } elseif ($case === 'expired' || $case === 'late') {
                if ($case === 'expired') {
                    $wei = '0';
                }
                $payments->update(['opened_unix' => time() - 1810, 'expires_unix' => time() - 10]);
            } elseif ($case === 'cancelled') {
                app(OrderRepository::class)->cancel($row->order_id);
                expectCollect($product->ordered_inventories()->sum('qty') == 0, 'Reservation still held after cancellation');
            } elseif ($case === 'modified') {
                $order->update(['grand_total' => '12.51']);
            } elseif ($case === 'switched') {
                DB::table('order_payment')->where('order_id', $row->order_id)->update(['method' => 'cashondelivery']);
            } elseif ($case === 'overpaid') {
                $wei = bcadd($wei, '10000000000000000', 0);
            }
            config(['fixture.received' => $wei]);
            if (in_array($case, ['unavailable', 'unverified', 'rollback'], true)) {
                expectCollect(Artisan::call('stapleport:reconcile') === 0 && $invoices->count() === 1, 'CLI failed');
            }
            $result = collectStatus($status);
        }
        $expected = match ($case) {
            'real', 'paid', 'registered', 'unavailable', 'unverified', 'rollback', 'mismatch', 'historical' => 'paid',
            'late' => 'review',
            'disabled', 'historical-test' => 'test_received',
            'cancelled', 'modified', 'switched', 'overpaid' => 'review',
            default => $case,
        };
        expectCollect($result['state'] === $expected, "$case expected $expected, received ".$result['state']);
        expectCollect(! $result['payable'] && ! str_contains(callCollect($url)->getContent(), $row->address), "Terminal checkout open for $case");
        if ($case === 'switched') {
            expectCollect(DB::table('order_payment')->where('order_id', $row->order_id)->value('method') === 'cashondelivery'
                && $order->value('status') === 'pending', 'Other payment method changed');
        }
        expectCollect(collectStatus($status)['state'] === $expected, "Replay changed $case");
        if ($expected !== 'paid') {
            $unpaid();
            if ($case === 'expired') {
                expectCollect($order->value('status') === 'canceled' && $product->ordered_inventories()->sum('qty') == 0,
                    'Verified empty checkout retained its order or stock');
            }
            if ($case === 'test_received') {
                expectCollect($product->ordered_inventories()->sum('qty') == 1, 'Test reservation released');
                app(OrderRepository::class)->cancel($row->order_id);
                expectCollect($product->ordered_inventories()->sum('qty') == 0, 'Cancellation did not release stock');
            }
            echo "$network $case $expected, no invoice or transaction\n";

            continue;
        }
        expectCollect($invoices->count() === 1 && $transactions->count() === 1
            && $payments->value('paid_at') !== null && $transactions->value('invoice_id') == $invoices->value('id')
            && $invoices->value('state') === 'paid' && bccomp($invoices->value('grand_total'), $total, 4) === 0, 'Wrong records');
        expectCollect($order->value('status') === ($physical ? 'processing' : 'completed'), 'Unexpected order status');
        if ($real && getenv('SP_TEST_SWEEP')) {
            $code = Artisan::call('stapleport:sweep', ['reference' => $reference]);
            expectCollect($code === 0, 'Sweep preparation failed');
            echo Artisan::output();
        }
        echo "$network $case $currency $total quoted $row->amount, one paid invoice and one transaction after replay\n";
    }
} finally {
    DB::rollBack();
}
