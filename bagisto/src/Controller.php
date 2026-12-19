<?php

namespace Stapleport\Bagisto;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\Response;
use Throwable;
use Webkul\Sales\Repositories\InvoiceRepository;
use Webkul\Sales\Repositories\OrderRepository;
use Webkul\Sales\Repositories\OrderTransactionRepository;

final class Controller
{
    private const HEADERS = [
        'Cache-Control' => 'no-store, private',
        'Referrer-Policy' => 'no-referrer',
        'Content-Type' => 'text/plain; charset=utf-8',
    ];

    public function checkout(Request $request, string $reference): Response
    {
        if (! $request->isSecure() || $request->method() !== 'GET'
            || config('stapleport.enabled') !== true
            || ! $request->session()->get('stapleport.'.$reference)) {
            return response('Unavailable', 403, self::HEADERS);
        }

        try {
            $gateway = app(Gateway::class);
            $payment = $this->payment($gateway, $reference);
            $this->pendingOrder($payment);
            $result = $gateway->create($reference, $payment->amount, $request->ip());
            DB::transaction(function () use ($gateway, $reference, $result) {
                $payment = $this->payment($gateway, $reference, true);
                $this->pendingOrder($payment, true);
                Gateway::check($payment->trade === null || $payment->trade === $result['trade_no']);
                DB::table('stapleport_payments')->where('reference', $reference)->update(['trade' => $result['trade_no']]);
            });

            return redirect()->away($result['payurl'], 302, self::HEADERS);
        } catch (Throwable) {
            return response('Payment page unavailable. Check your order before retrying this page. Do not place a second order.', 503, self::HEADERS);
        }
    }

    public function receipt(): Response
    {
        return response('Return received. Only a verified gateway notification can confirm a payment. Check your order status with the store. Test orders are never fulfilled.', 200, self::HEADERS);
    }

    public function notify(Request $request): Response
    {
        try {
            Gateway::check($request->isSecure() && $request->method() === 'GET');
            $gateway = app(Gateway::class);
            $fields = $gateway->notification($request->server->get('QUERY_STRING', ''));
            $reference = $fields['out_trade_no'];
            $payment = $this->payment($gateway, $reference);
            Gateway::check($payment->trade === $fields['trade_no'] && $payment->amount === $fields['money']);
            $gateway->confirm($reference, $payment->trade, $payment->amount);
            DB::transaction(function () use ($gateway, $reference, $fields) {
                $payment = $this->payment($gateway, $reference, true);
                Gateway::check($payment->trade === $fields['trade_no'] && $payment->amount === $fields['money']);
                if ($payment->paid_at !== null) {
                    return;
                }

                $order = $this->pendingOrder($payment, true);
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
                    'data' => json_encode(['network' => 'bsc', 'currency' => 'USDT', 'amount' => $payment->amount, 'reference' => $reference]),
                ]);
                DB::table('stapleport_payments')->where('reference', $reference)->update(['paid_at' => now()]);
            });

            return response('success', 200, self::HEADERS);
        } catch (Throwable) {
            return response('fail', 400, self::HEADERS);
        }
    }

    private function payment(Gateway $gateway, string $reference, bool $lock = false): object
    {
        $query = DB::table('stapleport_payments')->where('reference', $reference);
        $payment = ($lock ? $query->lockForUpdate() : $query)->first();
        Gateway::check($payment && $payment->reference === $reference
            && $payment->network === $gateway->network
            && $payment->origin === $gateway->origin
            && $payment->pid === $gateway->pid);

        Gateway::check($payment->order_currency === 'USD'
            ? $payment->amount === $payment->order_amount && $payment->rate === '1' && $payment->rate_date === null
            : $payment->order_currency === 'EUR' && $payment->rate_date !== null
                && $payment->amount === Quote::usd($payment->order_amount, $payment->rate));

        return $payment;
    }

    private function pendingOrder(object $payment, bool $lock = false): object
    {
        $orders = app(OrderRepository::class);
        $order = $lock ? $orders->findForUpdate($payment->order_id) : $orders->findOrFail($payment->order_id);
        Gateway::check($payment->paid_at === null && $order->status === 'pending'
            && $order->payment?->method === 'stapleport'
            && Quote::matches($order, $order->order_currency_code, (array) $payment)
            && $order->canInvoice() && $order->invoices->isEmpty()
            && $order->refunds->isEmpty() && $order->transactions->isEmpty()
            && $order->items->every(fn ($item) => $item->qty_to_invoice == $item->qty_ordered));

        return $order;
    }
}
