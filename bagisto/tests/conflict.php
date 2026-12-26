<?php

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Stapleport\Bagisto\Gateway;
use Webkul\CartRule\Models\CartRule;
use Webkul\Checkout\Facades\Cart;
use Webkul\Checkout\Models\Cart as Basket;
use Webkul\Checkout\Models\CartAddress;
use Webkul\Checkout\Models\CartItem;
use Webkul\Checkout\Models\CartPayment;
use Webkul\Checkout\Models\CartShippingRate;
use Webkul\Payment\Facades\Payment;
use Webkul\Product\Models\Product;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();
set_exception_handler(static function (Throwable $error): never {
    fwrite(STDERR, $error->getMessage().PHP_EOL);
    exit(1);
});

function verifyConflict(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

verifyConflict(app()->environment('testing') && str_ends_with(DB::connection()->getDatabaseName(), '_test')
    && config('app.url') === 'https://store.example.org', 'Use an isolated test store.');
Mail::fake();
Queue::fake();
Http::preventStrayRequests();
config([
    'cache.default' => 'array', 'session.driver' => 'array',
    'stapleport.enabled' => true, 'stapleport.network' => 'bsc', 'stapleport.sponsor' => false,
    'stapleport.treasury' => '0x'.str_repeat('1', 40),
]);
session()->start();
app()->bind(Gateway::class, static fn () => new class('bsc', config('stapleport.treasury')) extends Gateway
{
    /**
     * Supply an empty ledger without contacting an RPC endpoint.
     */
    public function snapshot(string $path, ?object $saved = null): array
    {
        return [
            'address' => '0x'.substr(hash('sha256', $path), 0, 40),
            'block' => '0x1', 'hash' => '0x'.str_repeat('a', 64),
            'received' => '0', 'balance' => '0', 'time' => time(),
        ];
    }
});

function conflictProduct(int $quantity): Product
{
    $channel = core()->getCurrentChannel();
    $product = Product::factory()->simple()->create();
    foreach (['manage_stock', 'status', 'price'] as $code) {
        $attribute = DB::table('attributes')->where('code', $code)->first();
        $product->attribute_values()->create([
            'attribute_id' => $attribute->id,
            'channel' => $attribute->value_per_channel ? $channel->code : null,
            ...($code === 'price' ? ['float_value' => 10] : ['boolean_value' => true]),
        ]);
    }
    $product->inventories()->create([
        'qty' => $quantity, 'inventory_source_id' => $channel->inventory_sources->first()->id,
    ]);
    DB::table('product_channels')->insert(['channel_id' => $channel->id, 'product_id' => $product->id]);

    return $product;
}

function conflictCart(Product $product, ?string $coupon): Basket
{
    $cart = Basket::factory()->create([
        'sub_total' => 10, 'base_sub_total' => 10, 'items_qty' => 1,
        'is_active' => 1, 'shipping_method' => 'free_free', 'coupon_code' => $coupon,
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
        'sku' => $product->sku, 'name' => 'Test item',
    ] + array_fill_keys(['price', 'price_incl_tax', 'base_price', 'base_price_incl_tax', 'total', 'total_incl_tax', 'base_total', 'base_total_incl_tax'], 10));
    Cart::setCart($cart->fresh());
    Cart::collectTotals();
    $cart->refresh();
    verifyConflict($cart->grand_total == ($coupon ? 9 : 10) && $cart->items->first()->coupon_code === $coupon, 'Incorrect initial quote');

    return $cart;
}

function submitConflictCart(Basket $cart): string
{
    Cart::setCart($cart->fresh());

    return Payment::getRedirectUrl(Cart::getCart());
}

DB::beginTransaction();
try {
    $rule = CartRule::factory()->create([
        'coupon_type' => 1, 'uses_per_coupon' => 1, 'usage_per_customer' => 0, 'discount_amount' => 10,
    ]);
    $code = 'LAST'.$rule->id;
    DB::table('cart_rule_channels')->insert(['channel_id' => core()->getCurrentChannel()->id, 'cart_rule_id' => $rule->id]);
    DB::table('cart_rule_customer_groups')->insert(['customer_group_id' => core()->getGuestCustomerGroup()->id, 'cart_rule_id' => $rule->id]);
    DB::table('cart_rule_coupons')->insert(['code' => $code, 'is_primary' => 1, 'cart_rule_id' => $rule->id, 'usage_limit' => 1]);

    foreach (['inventory-error' => null, 'coupon-error' => $code] as $error => $coupon) {
        // Both buyers see the same quote before the first reserves the last unit or coupon use.
        $product = conflictProduct($coupon ? 2 : 1);
        $winner = conflictCart($product, $coupon);
        $loser = conflictCart($product, $coupon);
        $reference = basename(submitConflictCart($winner));
        $orderId = DB::table('orders')->where('cart_id', $winner->id)->value('id');
        verifyConflict($orderId && DB::table('stapleport_payments')->where('order_id', $orderId)->value('reference') === $reference,
            'First payment missing');

        try {
            submitConflictCart($loser);
            throw new RuntimeException("Unexpected order for $error");
        } catch (HttpResponseException $exception) {
            $response = $exception->getResponse();
            $key = 'stapleport::app.'.$error;
            verifyConflict($response instanceof JsonResponse && $response->getStatusCode() === 409
                && trans($key) !== $key && $response->getData(true) === ['message' => trans($key)], "Missing localized 409 for $error");
        }
        $loser->refresh();
        verifyConflict($loser->is_active && ! DB::table('orders')->where('cart_id', $loser->id)->exists()
            && $product->ordered_inventories()->sum('qty') == 1, "Unexpected order or reservation for $error");

        if ($coupon) {
            $item = $loser->items->first();
            verifyConflict($loser->coupon_code === null && $item->coupon_code === null
                && ! $loser->applied_cart_rule_ids && ! $item->applied_cart_rule_ids
                && $loser->discount_amount == 0 && $item->discount_amount == 0
                && $loser->base_discount_amount == 0 && $item->base_discount_amount == 0 && $item->discount_percent == 0
                && $loser->grand_total == 10 && $loser->base_grand_total == 10, 'Expired discount still applied');
            verifyConflict(submitConflictCart($loser) === route('shop.checkout.cart.index')
                && ! DB::table('orders')->where('cart_id', $loser->id)->exists(), 'Stale checkout charged the new price');
            verifyConflict((bool) Cart::savePaymentMethod(['method' => 'stapleport']), 'Cannot confirm the new price');
            $retry = basename(submitConflictCart($loser));
            verifyConflict(DB::table('stapleport_payments')->where('reference', $retry)->value('amount') == 10
                && DB::table('orders')->where('cart_id', $loser->id)->count() === 1
                && $product->ordered_inventories()->sum('qty') == 2, 'Incorrect full-price retry');
            verifyConflict($rule->fresh()->times_used == 1 && DB::table('cart_rule_coupons')->where('code', $coupon)->value('times_used') == 1,
                'Duplicate discount usage');
        }
        echo "$error passed.\n";
    }
} finally {
    DB::rollBack();
}
