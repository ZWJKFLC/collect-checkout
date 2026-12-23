<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\DB;
use UnexpectedValueException;
use Webkul\Sales\Repositories\InvoiceRepository;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Sales\Repositories\OrderTransactionRepository;

final class Settlement
{
    public function __construct(private Gateway $gateway) {}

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

    private function eligible(object $payment, object $order): bool
    {
        try {
            return $payment->paid_at === null && $order->status === 'pending'
            && $order->payment()->lockForUpdate()->first()?->method === 'stapleport'
            && Quote::matches($order, $order->order_currency_code, (array) $payment)
            && $order->canInvoice() && $order->invoices->isEmpty()
            && $order->refunds->isEmpty() && $order->transactions->isEmpty()
            && $order->items->every(fn ($item) => $item->qty_to_invoice == $item->qty_ordered);
        } catch (UnexpectedValueException) {
            return false;
        }
    }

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

    private function hold(string $reference): void
    {
        DB::table('stapleport_payments')->where('reference', $reference)
            ->where('state', 'pending')->where('received', '0')->update(['state' => 'confirming']);
    }

    public function inspect(string $reference): array
    {
        $saved = $this->payment($reference);
        $snapshot = $this->observe($saved);
        Gateway::check(bccomp($snapshot['received'], $saved->received, 0) >= 0);

        return [$this->payment($reference), $snapshot];
    }

    private function observe(object $saved): array
    {
        try {
            $snap = $this->gateway->snapshot($saved->path, $saved);
        } catch (UnverifiedReceipt $error) {
            $this->hold($saved->reference);
            throw $error;
        }
        if ($snap['received'] !== '0') {
            $this->hold($saved->reference);
        }

        return $snap;
    }

    public function refresh(string $reference): object
    {
        $saved = $this->payment($reference);
        if (! in_array($saved->state, ['pending', 'confirming'], true)) {
            return $saved;
        }
        $snap = $this->observe($saved);

        return DB::transaction(function () use ($reference, $saved, $snap) {
            $row = $this->payment($reference, true);
            if (! in_array($row->state, ['pending', 'confirming'], true)) {
                return $row;
            }
            foreach (['order_id', 'path', 'hash', 'block', 'address', 'amount', 'trade', 'opened_unix', 'expires_unix'] as $key) {
                Gateway::check($row->$key === $saved->$key);
            }
            $received = bcsub($snap['received'], $row->baseline, 0);
            Gateway::check(bccomp($received, $row->received, 0) >= 0);
            $comparison = bccomp($received, bcmul($row->amount, '1000000000000000000', 0), 0);
            $order = app(OrderRepository::class)->findForUpdate($row->order_id);
            $state = $row->state === 'confirming' && $received === '0' ? 'confirming' : 'pending';
            if (! $order || ! $this->eligible($row, $order) || $comparison > 0) {
                $state = 'review';
            } elseif (max(time(), $snap['time']) >= $row->expires_unix) {
                $state = $received === '0' && $state === 'pending' ? 'expired' : 'review';
            } elseif ($comparison === 0) {
                Gateway::check(hexdec($snap['block']) > hexdec($row->block) && $snap['time'] >= $row->opened_unix);
                if ($row->network === 'sp-testnet' && (! $row->test_invoices || config('stapleport.test_invoices') !== true)) {
                    $state = 'test_received';
                } else {
                    $this->invoice($row, $order);
                    $state = 'paid';
                }
            }
            DB::table('stapleport_payments')->where('reference', $reference)->update([
                'state' => $state, 'received' => $received, 'checked_unix' => time(),
                'paid_at' => $state === 'paid' ? now() : null,
            ]);

            return $this->payment($reference);
        });
    }
}
