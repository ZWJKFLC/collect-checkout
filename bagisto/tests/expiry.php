<?php

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Stapleport\Bagisto\Gateway;
use Stapleport\Bagisto\Settlement;
use Stapleport\Bagisto\UnverifiedReceipt;
use Webkul\CartRule\Models\CartRule;
use Webkul\Checkout\Facades\Cart;
use Webkul\Checkout\Models\Cart as Basket;
use Webkul\Checkout\Models\CartAddress;
use Webkul\Checkout\Models\CartItem;
use Webkul\Checkout\Models\CartPayment;
use Webkul\Checkout\Models\CartShippingRate;
use Webkul\Core\Repositories\CoreConfigRepository;
use Webkul\Customer\Models\Customer;
use Webkul\Payment\Facades\Payment;
use Webkul\Product\Models\Product;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function verifyExpiry(bool $passed, string $message): void
{
    if (! $passed) {
        throw new RuntimeException($message);
    }
}

verifyExpiry(app()->environment('testing') && str_ends_with(DB::connection()->getDatabaseName(), '_test')
    && config('app.url') === 'https://store.example.org', 'Use an isolated test store.');
Mail::fake();
Queue::fake();
Http::preventStrayRequests();
session()->start();
config([
    'stapleport.enabled' => true, 'stapleport.network' => 'bsc', 'stapleport.sponsor' => false,
    'stapleport.treasury' => '0x'.str_repeat('1', 40),
]);
app()->bind(Gateway::class, static fn ($app, array $params) => new class($params['network'] ?? 'bsc', $params['treasury'] ?? config('stapleport.treasury')) extends Gateway
{
    /**
     * Emulate independent, cumulative receipts per order.
     */
    public function snapshot(string $path, ?object $saved = null): array
    {
        $id = $saved?->order_id ?? 0;
        $received = config("expiry.$id.received", '0');
        if ($received === 'uncertain') {
            throw new UnverifiedReceipt;
        }
        if ($received === 'offline') {
            throw new RuntimeException('RPC offline');
        }

        return [
            'address' => '0x'.substr(hash('sha256', $path), 0, 40),
            'block' => $saved ? config("expiry.$id.block", '0x2') : '0x1',
            'hash' => '0x'.str_repeat('a', 64),
            'received' => $received, 'balance' => $received,
            'time' => config("expiry.$id.time", time()),
        ];
    }
});

function reserveFixture(bool $guest = false, int $overdue = 10): array
{
    $customer = $guest ? null : Customer::factory()->create();
    $product = Product::factory()->simple()->create();
    $product->attribute_values()->create([
        'attribute_id' => DB::table('attributes')->where('code', 'manage_stock')->value('id'),
        'boolean_value' => true,
    ]);
    $product->inventories()->create([
        'qty' => 1, 'inventory_source_id' => core()->getCurrentChannel()->inventory_sources->first()->id,
    ]);
    $rule = CartRule::factory()->create([
        'coupon_type' => 1, 'usage_per_customer' => 1, 'uses_per_coupon' => 1, 'discount_amount' => 10,
    ]);
    $code = 'ONCE'.$rule->id;
    $coupon = DB::table('cart_rule_coupons')->insertGetId([
        'code' => $code, 'is_primary' => 1, 'cart_rule_id' => $rule->id, 'usage_limit' => 1, 'usage_per_customer' => 1,
    ]);
    $cart = Basket::factory()->create([
        'grand_total' => 9, 'base_grand_total' => 9, 'sub_total' => 10, 'base_sub_total' => 10,
        'items_qty' => 1, 'is_active' => 1, 'shipping_method' => 'free_free',
        'is_guest' => $guest, 'customer_id' => $customer?->id,
        'applied_cart_rule_ids' => (string) $rule->id, 'coupon_code' => $code,
        'discount_amount' => 1, 'base_discount_amount' => 1,
    ]);
    CartAddress::factory()->create(['cart_id' => $cart->id]);
    $address = CartAddress::factory()->create(['cart_id' => $cart->id, 'address_type' => CartAddress::ADDRESS_TYPE_SHIPPING]);
    CartShippingRate::factory()->create([
        'cart_id' => $cart->id, 'cart_address_id' => $address->id, 'method' => 'free_free',
        'method_title' => 'Free', 'carrier' => 'free', 'carrier_title' => 'Free', 'price' => 0, 'base_price' => 0,
    ]);
    CartPayment::factory()->create(['cart_id' => $cart->id, 'method' => 'stapleport', 'method_title' => 'Stapleport Collect']);
    CartItem::factory()->create([
        'cart_id' => $cart->id, 'product_id' => $product->id, 'type' => $product->type,
        'sku' => $product->sku, 'name' => 'Test item', 'discount_amount' => 1, 'base_discount_amount' => 1,
    ] + array_fill_keys(['price', 'price_incl_tax', 'base_price', 'base_price_incl_tax', 'total', 'total_incl_tax', 'base_total', 'base_total_incl_tax'], 10));
    Cart::setCart($cart->fresh());
    $reference = basename(Payment::getRedirectUrl($cart->fresh()));
    $payment = DB::table('stapleport_payments')->where('reference', $reference);
    $id = $payment->value('order_id');
    $deadline = time() - $overdue;
    $payment->update(['opened_unix' => $deadline - 1800, 'expires_unix' => $deadline]);
    $check = static function (string $state, bool $released) use ($id, $product, $customer, $coupon, $rule, $payment): void {
        $expected = $released ? 0 : 1;
        $order = DB::table('orders')->find($id);
        verifyExpiry($payment->value('state') === $state && $payment->value('paid_at') === null, "Order $id expected $state");
        verifyExpiry($order->status === ($released ? 'canceled' : 'pending'), "Order $id wrong status");
        verifyExpiry($product->ordered_inventories()->sum('qty') == $expected, "Order $id wrong reservation");
        verifyExpiry($rule->fresh()->times_used == $expected && DB::table('cart_rule_coupons')->find($coupon)->times_used == $expected,
            "Order $id wrong shared counters");
        if ($customer) {
            verifyExpiry(DB::table('cart_rule_customers')->where('customer_id', $customer->id)->where('cart_rule_id', $rule->id)->value('times_used') === $expected
                && DB::table('cart_rule_coupon_usage')->where('customer_id', $customer->id)->where('cart_rule_coupon_id', $coupon)->value('times_used') === $expected,
                "Order $id wrong customer usage");
        }
        foreach (['invoices', 'order_transactions'] as $table) {
            verifyExpiry(! DB::table($table)->where('order_id', $id)->exists(), "Order $id unexpected $table");
        }
    };
    $check('pending', false);

    return [$id, $reference, $payment, $check];
}

function reconcileFixture(array $options = [], bool $success = true): string
{
    $result = Artisan::call('stapleport:reconcile', $options);
    $output = Artisan::output();
    verifyExpiry(($result === 0) === $success, 'Unexpected result '.$output);

    return $output;
}

DB::beginTransaction();
try {
    [$id, $reference, $payment, $check] = reserveFixture();
    config(["expiry.$id.time" => $payment->value('expires_unix') - 1]);
    reconcileFixture();
    $check('expiring', false);
    config(["expiry.$id.time" => $payment->value('expires_unix'), "expiry.$id.block" => '0x1']);
    reconcileFixture();
    $check('expiring', false);
    config(["expiry.$id.block" => '0x2']);
    reconcileFixture();
    $check('expired', true);
    reconcileFixture(['reference' => $reference]);
    $check('expired', true);
    echo "Finality delay, stock, rule, coupon, customer and replay passed.\n";

    $late = '9000000000000000000';
    config(["expiry.$id.received" => $late, "expiry.$id.time" => time()]);
    $payment->update(['checked_unix' => time() - 901]);
    reconcileFixture();
    $check('review', true);
    verifyExpiry($payment->value('received') === $late && app(Settlement::class)->refresh($reference)->state === 'review', 'Lost late receipt');
    $history = reconcileFixture(['--history' => true, '--limit' => 500]);
    verifyExpiry(str_contains($history, "received_base=$late"), 'History missed late receipt');
    echo "Scheduled late receipt stays closed and recorded.\n";

    [$id, $reference, $payment, $check] = reserveFixture(true, 90000);
    reconcileFixture();
    $check('expired', true);
    config(["expiry.$id.received" => '1', 'stapleport.enabled' => false]);
    reconcileFixture(['reference' => $reference, '--inspect' => true, '--operator' => 'fixture']);
    $check('review', true);
    verifyExpiry($payment->value('received') === '1', 'Inspection missed old late receipt');
    config(['stapleport.enabled' => true]);
    echo "Guest, prolonged downtime and manual inspection passed.\n";

    [$id, $reference, $payment, $check] = reserveFixture();
    Event::listen('sales.order.cancel.after', static function ($order) use ($id) {
        if ($order->id === $id && config('expiry.failCancellation')) {
            throw new RuntimeException('Simulated cancellation listener failure');
        }
    });
    config(['expiry.failCancellation' => true]);
    reconcileFixture(['reference' => $reference], false);
    $check('pending', false);
    config(['expiry.failCancellation' => false]);
    reconcileFixture(['reference' => $reference]);
    $check('expired', true);
    echo "Native cancellation rollback and retry passed.\n";

    foreach (['uncertain', 'offline', 'partial', 'legacy', 'changed', 'previously-expired'] as $case) {
        [$id, $reference, $payment, $check] = reserveFixture();
        $one = ['reference' => $reference];
        if ($case === 'uncertain' || $case === 'offline') {
            config(["expiry.$id.received" => $case]);
            reconcileFixture($one, false);
            $check($case === 'offline' ? 'pending' : 'confirming', false);
            config(["expiry.$id.received" => '0']);
        } elseif ($case === 'partial') {
            config(["expiry.$id.received" => '1']);
        } elseif ($case === 'legacy') {
            DB::table('order_payment')->where('order_id', $id)->update(['additional' => null]);
        } elseif ($case === 'changed') {
            DB::table('order_items')->where('order_id', $id)->update(['qty_ordered' => 2]);
        } else {
            $payment->update(['state' => 'expired']);
        }
        reconcileFixture($one);
        $check(match ($case) {
            'offline', 'previously-expired' => 'expired',
            default => 'review',
        }, $case === 'offline');
        echo "$case passed.\n";
    }

    [$id, $reference, $payment, $check] = reserveFixture(true);
    $coupon = DB::table('cart_rule_coupons')->where('code', DB::table('orders')->find($id)->coupon_code)->first();
    DB::table('cart_rule_coupons')->where('id', $coupon->id)->update(['code' => 'RETIRED'.$coupon->id]);
    $replacement = DB::table('cart_rule_coupons')->insertGetId([
        'code' => $coupon->code, 'cart_rule_id' => $coupon->cart_rule_id, 'times_used' => 1,
    ]);
    reconcileFixture(['reference' => $reference]);
    $check('review', false);
    verifyExpiry(DB::table('cart_rule_coupons')->find($replacement)->times_used === 1, 'Changed a replacement coupon');
    echo "Reissued coupon code kept both counters.\n";

    [$id, $reference, $payment, $check] = reserveFixture(true);
    config(["expiry.$id.received" => '1']);
    reconcileFixture(['reference' => $reference, '--inspect' => true, '--operator' => 'fixture']);
    $check('review', false);
    verifyExpiry($payment->value('received') === '1', 'Inspection lost receipt before scheduled expiry');
    echo "Inspection of overdue pending order retained the receipt.\n";

    app(CoreConfigRepository::class)->create([
        'channel' => core()->getCurrentChannelCode(),
        'sales' => ['payment_methods' => ['stapleport' => [
            'active' => '1', 'network' => 'bsc', 'treasury' => config('stapleport.treasury'),
        ]]],
    ]);
    config(['stapleport.enabled' => false, 'stapleport.network' => 'sp-testnet']);
    [$id, $reference, $payment, $check] = reserveFixture(true);
    reconcileFixture();
    $check('expired', true);
    echo "Scheduling respected the order's channel settings.\n";
} finally {
    DB::rollBack();
}
