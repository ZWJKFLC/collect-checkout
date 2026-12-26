<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use UnexpectedValueException;
use Webkul\Sales\Repositories\InvoiceRepository;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Sales\Repositories\OrderTransactionRepository;

final class Settlement
{
    public const ACTIVE = ['pending', 'confirming', 'expiring'];

    /**
     * Use the order channel's gateway.
     */
    public function __construct(private Gateway $gateway) {}

    /**
     * Validate the original payment binding and totals.
     */
    public function payment(string $reference, bool $lock = false): object
    {
        $gateway = $this->gateway;
        $query = DB::table('stapleport_payments')->where('reference', $reference);
        $payment = ($lock ? $query->lockForUpdate() : $query)->first();
        Gateway::check($payment && $payment->reference === $reference
            && $payment->network === $gateway->network
            && $payment->origin === 'local' && $payment->baseline === '0'
            && $payment->treasury === $gateway->treasury
            && $payment->hub === $gateway->hub && $payment->token === $gateway->token
            && $payment->pid === 'direct');

        Gateway::check($payment->order_currency === 'USD'
            ? $payment->amount === $payment->order_amount && $payment->rate === '1' && $payment->rate_date === null
            : $payment->order_currency === 'EUR' && $payment->rate_date !== null
                && $payment->amount === Quote::usd($payment->order_amount, $payment->rate));

        return $payment;
    }

    /**
     * Automatic settlement or cancellation requires an untouched pending order.
     */
    public function eligible(object $payment, object $order, bool $lock = true): bool
    {
        try {
            return $payment->paid_at === null && $order->status === 'pending'
                && ($lock ? $order->payment()->lockForUpdate()->first() : $order->payment)?->method === 'stapleport'
                && Quote::matches($order, $order->order_currency_code, (array) $payment)
                && $order->canInvoice() && $order->invoices->isEmpty()
                && $order->refunds->isEmpty() && $order->transactions->isEmpty()
                && $order->items->every(fn ($item) => $item->qty_to_invoice == $item->qty_ordered);
        } catch (UnexpectedValueException) {
            return false;
        }
    }

    /**
     * Post a fully verified on-time receipt.
     */
    private function invoice(object $payment, object $order): void
    {
        $invoice = app(InvoiceRepository::class)->create([
            'order_id' => $order->id,
            'invoice' => ['items' => $order->items->pluck('qty_to_invoice', 'id')->all()],
        ])->refresh();
        Gateway::check($invoice->state === 'paid'
            && Gateway::amount((string) $invoice->grand_total) === $payment->order_amount
            && Gateway::amount((string) $invoice->base_grand_total) === $payment->base_amount);
        app(OrderTransactionRepository::class)->create([
            'transaction_id' => $payment->trade,
            'status' => 'paid',
            'type' => 'stapleport',
            'payment_method' => 'stapleport',
            'order_id' => $order->id,
            'invoice_id' => $invoice->id,
            'amount' => $payment->base_amount,
            'data' => json_encode(['network' => $payment->network, 'currency' => strtoupper($this->gateway->asset), 'test' => $payment->network === 'sp-testnet', 'amount' => $payment->amount, 'reference' => $payment->reference]),
        ]);
    }

    /**
     * Keep receipt suspicion even if subsequent verification or invoicing fails.
     */
    private function hold(string $reference, bool $uncertain = false): void
    {
        DB::table('stapleport_payments')->where('reference', $reference)
            ->whereIn('state', $uncertain ? ['pending', 'expiring', 'expired'] : ['pending', 'expiring'])
            ->where('received', '0')
            ->update(['state' => DB::raw("CASE WHEN state = 'pending' THEN 'confirming' ELSE 'review' END")]);
    }

    /**
     * Keep verified late receipts on the closed payment without touching the order.
     */
    private function recordLate(object $row, array $snapshot): object
    {
        $overdue = in_array($row->state, self::ACTIVE, true)
            && $snapshot['received'] !== '0' && max(time(), $snapshot['time']) >= $row->expires_unix;
        if (! $overdue && ! in_array($row->state, ['expired', 'review'], true)) {
            return $row;
        }
        $increase = bccomp($snapshot['received'], $row->received, 0) > 0;
        DB::table('stapleport_payments')->where('reference', $row->reference)->update([
            'state' => $overdue || $increase ? 'review' : $row->state,
            'received' => $increase ? $snapshot['received'] : $row->received,
            'checked_unix' => time(),
        ]);
        if ($increase) {
            Log::warning('Collect receipt on closed payment', [
                'order_id' => $row->order_id, 'network' => $row->network,
                'received_base' => $snapshot['received'], 'block' => $snapshot['block'],
                'block_hash' => $snapshot['hash'], 'block_time' => $snapshot['time'],
            ]);
        }

        return $this->payment($row->reference);
    }

    /**
     * Inspect a receipt without invoicing or releasing stock.
     */
    public function inspect(string $reference): array
    {
        $saved = $this->payment($reference);
        $snapshot = $this->observe($saved);

        return DB::transaction(function () use ($saved, $snapshot) {
            $row = $this->lockSnapshot($saved, $snapshot);

            return [$this->recordLate($row, $snapshot), $snapshot];
        });
    }

    /**
     * Check the finalized snapshot against the original block and address.
     */
    private function observe(object $saved): array
    {
        try {
            $snap = $this->gateway->snapshot($saved->path, $saved);
        } catch (UnverifiedReceipt $error) {
            $this->hold($saved->reference, true);
            throw $error;
        }
        if ($snap['received'] !== '0') {
            $this->hold($saved->reference);
        }

        return $snap;
    }

    /**
     * A concurrent refresh can advance state, but must never change the observed channel.
     */
    private function lockSnapshot(object $saved, array $snapshot): object
    {
        $row = $this->payment($saved->reference, true);
        foreach (['order_id', 'path', 'hash', 'block', 'address', 'amount', 'trade', 'opened_unix', 'expires_unix'] as $key) {
            Gateway::check($row->$key === $saved->$key);
        }
        Gateway::check(bccomp($snapshot['received'], $row->received, 0) >= 0);

        return $row;
    }

    /**
     * Stop payment at the first deadline signal. Release only after both clocks agree.
     */
    private function expire(object $row, object $order, array $snapshot): string
    {
        if (
            $row->state === 'confirming' || $row->received !== '0' || $snapshot['received'] !== '0'
            || ! $row->opened_unix || $row->expires_unix !== $row->opened_unix + 1800
        ) {
            return 'review';
        }
        if (
            time() < $row->expires_unix || $snapshot['time'] < $row->expires_unix
            || hexdec($snapshot['block']) <= hexdec($row->block)
        ) {
            return 'expiring';
        }

        return Reservation::release($order) ? 'expired' : 'review';
    }

    /**
     * Apply one observation under the payment and order locks.
     */
    public function refresh(string $reference, ?array &$snapshot = null): object
    {
        $saved = $this->payment($reference);
        $snapshot = null;
        if (! in_array($saved->state, self::ACTIVE, true)) {
            return $saved;
        }
        $snapshot = $snap = $this->observe($saved);

        return DB::transaction(function () use ($reference, $saved, $snap) {
            $row = $this->lockSnapshot($saved, $snap);
            if (! in_array($row->state, self::ACTIVE, true)) {
                return $this->recordLate($row, $snap);
            }
            $received = bcsub($snap['received'], $row->baseline, 0);
            $comparison = bccomp($received, bcmul($row->amount, '1000000000000000000', 0), 0);
            $order = app(OrderRepository::class)->findForUpdate($row->order_id);
            Gateway::check($order !== null);
            $settings = Settings::forChannelId((int) $order->channel_id);
            Gateway::check($settings->enabled && $settings->network === $row->network && $settings->treasury === $row->treasury);
            $state = $row->state === 'confirming' && $received === '0' ? 'confirming' : 'pending';
            if (! $this->eligible($row, $order) || $comparison > 0) {
                $state = 'review';
            } elseif ($row->state === 'expiring' || max(time(), $snap['time']) >= $row->expires_unix) {
                $state = $this->expire($row, $order, $snap);
            } elseif ($comparison === 0) {
                Gateway::check(hexdec($snap['block']) > hexdec($row->block) && $snap['time'] >= $row->opened_unix);
                if ($row->network === 'sp-testnet' && (! $row->test_invoices || ! $settings->test_invoices)) {
                    $state = 'test_received';
                } else {
                    $this->invoice($row, $order);
                    $state = 'paid';
                }
            }
            DB::table('stapleport_payments')->where('reference', $reference)->update([
                'state' => $state, 'received' => $received, 'checked_unix' => time(),
                'paid_at' => $state === 'paid' ? now() : $row->paid_at,
            ]);

            return $this->payment($reference);
        });
    }
}
