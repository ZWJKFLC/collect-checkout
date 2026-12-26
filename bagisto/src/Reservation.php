<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\DB;
use Webkul\Sales\Models\Order;
use Webkul\Sales\Repositories\OrderRepository;

final class Reservation
{
    /**
     * Bind the order to the usage rows recorded by checkout.order.save.after in this transaction.
     */
    public static function capture(object $order): void
    {
        Gateway::check(DB::transactionLevel() > 0);
        $payment = $order->payment()->lockForUpdate()->firstOrFail();
        $counters = self::counters($order);
        if ($counters !== null) {
            $payment->additional = array_merge($payment->additional ?? [], [
                'stapleport_reservation' => self::fingerprint($order->fresh(), $counters),
            ]);
            $payment->saveOrFail();
        }
    }

    /**
     * Lock one usage row. Refuse missing, ambiguous or exhausted counters.
     */
    private static function counter(string $table, array $where): ?object
    {
        $rows = DB::table($table)->where($where)->lockForUpdate()->limit(2)->get();

        return $rows->count() === 1 && $rows->first()->times_used > 0 ? $rows->first() : null;
    }

    /**
     * Match Bagisto's CartRule order listener, including free shipping and per-customer usage.
     */
    private static function counters(object $order): ?array
    {
        $ids = array_unique(array_filter(explode(',', (string) $order->applied_cart_rule_ids)));
        $counters = [];
        $freeShipping = false;
        foreach ($ids as $id) {
            $rule = self::counter('cart_rules', ['id' => $id]);
            if (! $rule) {
                return null;
            }
            $freeShipping = $freeShipping || $rule->free_shipping;
            $counters['cart_rules'][] = $rule;
            if ($order->customer_id) {
                $counters['cart_rule_customers'][] = self::counter('cart_rule_customers', [
                    'cart_rule_id' => $id, 'customer_id' => $order->customer_id,
                ]);
            }
        }
        if ($order->coupon_code) {
            $coupon = self::counter('cart_rule_coupons', ['code' => $order->coupon_code]);
            if (! $coupon || ! in_array((string) $coupon->cart_rule_id, $ids, true)) {
                return null;
            }
            $counters['cart_rule_coupons'][] = $coupon;
            if ($order->customer_id) {
                $counters['cart_rule_coupon_usage'][] = self::counter('cart_rule_coupon_usage', [
                    'cart_rule_coupon_id' => $coupon->id, 'customer_id' => $order->customer_id,
                ]);
            }
        }
        foreach ($counters as $rows) {
            if (in_array(null, $rows, true) || (! $order->discount_amount && ! $freeShipping)) {
                return null;
            }
        }

        return $counters;
    }

    /**
     * Exclude shared usage totals, which other valid orders may change.
     */
    private static function fingerprint(object $order, array $counters): string
    {
        $identity = $order->only([
            'id', 'cart_id', 'channel_id', 'customer_id', 'coupon_code', 'applied_cart_rule_ids',
            'discount_amount', 'base_discount_amount', 'shipping_method', 'shipping_amount',
            'grand_total', 'base_grand_total', 'grand_total_invoiced', 'grand_total_refunded',
        ]);
        $items = $order->all_items()->orderBy('id')->lockForUpdate()->get()->map(
            fn ($item) => $item->only([
                'id', 'parent_id', 'product_id', 'product_type', 'type', 'sku', 'price', 'total',
                'qty_ordered', 'qty_invoiced', 'qty_shipped', 'qty_refunded', 'qty_canceled',
            ])
        );
        $usage = array_map(fn ($rows) => array_column($rows, 'id'), $counters);

        return hash('sha256', json_encode([$identity, $items, $usage], JSON_THROW_ON_ERROR));
    }

    /**
     * Called only under the payment and order locks. Any partial write rolls back with the payment.
     */
    public static function release(object $order): bool
    {
        Gateway::check(DB::transactionLevel() > 0);
        $saved = $order->payment()->lockForUpdate()->first()?->additional['stapleport_reservation'] ?? null;
        if (
            ! $saved
            || ! $order->canCancel()
            || $order->shipments()->exists()
            || ! $order->items->every(fn ($item) => $item->canCancel() && $item->qty_to_cancel == $item->qty_ordered)
        ) {
            return false;
        }
        self::lockOrderedInventory($order);
        $counters = self::counters($order);
        if ($counters === null || $saved !== self::fingerprint($order, $counters)) {
            return false;
        }

        Gateway::check(app(OrderRepository::class)->cancel($order) && $order->fresh()->status === Order::STATUS_CANCELED);
        foreach ($counters as $table => $rows) {
            foreach ($rows as $row) {
                Gateway::check(DB::table($table)->where('id', $row->id)
                    ->where('times_used', $row->times_used)->decrement('times_used') === 1);
            }
        }

        return true;
    }

    /**
     * Match checkout by locking stock reservations before cart rule and coupon counters.
     */
    private static function lockOrderedInventory(object $order): void
    {
        DB::table('product_ordered_inventories')->where('channel_id', $order->channel_id)
            ->whereIn('product_id', $order->all_items()->pluck('product_id'))
            ->orderBy('product_id')->lockForUpdate()->get(['id']);
    }
}
