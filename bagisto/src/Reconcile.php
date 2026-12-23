<?php

namespace Stapleport\Bagisto;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

final class Reconcile extends Command
{
    protected $signature = 'stapleport:reconcile {reference?} {--limit=25}
        {--history : List outstanding direct orders across all configurations without contacting RPC}
        {--after=0 : Only list orders after this order ID}
        {--inspect : Check the original network and treasury without invoicing}
        {--operator= : Operator ID for the audit log, required for inspection}';

    protected $description = 'Reconcile pending orders or inspect an outstanding payment';

    private function history(int $limit): int
    {
        $rows = DB::table('stapleport_payments')->where('origin', 'local')->where('pid', 'direct')
            ->whereIn('state', ['pending', 'confirming', 'review', 'expired'])
            ->where('order_id', '>', (int) $this->option('after'))
            ->orderBy('order_id')->limit($limit)->get();
        foreach ($rows as $row) {
            $reason = match (true) {
                ! in_array($row->state, ['pending', 'confirming'], true) => 'manual',
                config('stapleport.enabled') !== true => 'disabled',
                $row->network !== config('stapleport.network') => 'network',
                $row->treasury !== config('stapleport.treasury') => 'treasury',
                default => 'scheduled',
            };
            $this->line("order=$row->order_id reference=$row->reference state=$row->state network=$row->network".
                " checked_unix=$row->checked_unix received_base=$row->received reason=$reason");
        }

        return self::SUCCESS;
    }

    private function inspect(string $reference): array
    {
        $saved = DB::table('stapleport_payments')->where('reference', $reference)
            ->where('origin', 'local')->where('pid', 'direct')->first();
        Gateway::check($saved && $saved->reference === $reference && $saved->network && $saved->treasury);
        $gateway = app(Gateway::class, ['network' => $saved->network, 'treasury' => $saved->treasury]);

        return (new Settlement($gateway))->inspect($reference);
    }

    public function handle(): int
    {
        $single = $this->argument('reference');
        $inspect = $this->option('inspect');
        $operator = $this->option('operator');
        $limit = max(1, min(500, (int) $this->option('limit')));
        if (($single !== null && ! preg_match('/^[0-9a-f]{32}$/D', $single))
            || ($inspect && ($single === null || $operator === null))
            || ($operator !== null && ($single === null || ! preg_match('/^[a-zA-Z0-9._-]{1,64}$/D', $operator)))
            || ($this->option('history') && ($single !== null || $inspect))
            || ! preg_match('/^\d{1,18}$/D', $this->option('after'))
            || (! $this->option('history') && (int) $this->option('after') !== 0)) {
            $this->error('Use --history separately. For inspection supply a reference and --operator=ID.');

            return self::INVALID;
        }
        if ($this->option('history')) {
            return $this->history($limit);
        }
        if (! $inspect && config('stapleport.enabled') !== true) {
            $this->error('Collect is disabled. Use --history or inspect one reference with --inspect --operator=ID.');

            return self::FAILURE;
        }
        if ($single === null && DB::table('stapleport_payments')->where('origin', 'local')->where('pid', 'direct')
            ->whereIn('state', ['pending', 'confirming'])->where(fn ($q) => $q
            ->where('network', '!=', config('stapleport.network'))
            ->orWhere('treasury', '!=', config('stapleport.treasury')))->exists()) {
            $this->warn('Other payment settings found on pending orders. Run stapleport:reconcile --history.');
        }
        $references = $single !== null ? [$single] : DB::table('stapleport_payments')
            ->where('origin', 'local')->where('pid', 'direct')
            ->whereIn('state', ['pending', 'confirming'])->where('network', config('stapleport.network'))
            ->where('treasury', config('stapleport.treasury'))
            ->orderBy('checked_unix')->orderBy('order_id')->limit($limit)->pluck('reference');
        $code = self::SUCCESS;
        foreach ($references as $reference) {
            $audit = ['operator' => $operator ?? 'cli', 'operation' => $inspect ? 'inspect' : 'reconcile',
                'reference_digest' => hash('sha256', $reference)];
            try {
                Gateway::check((bool) preg_match('/^[0-9a-f]{32}$/D', $reference));
                if ($inspect) {
                    [$row, $snap] = $this->inspect($reference);
                } else {
                    $row = app(Settlement::class)->refresh($reference);
                }
                $this->line("order=$row->order_id reference=$reference state=$row->state sponsor=$row->sponsor");
                if ($single !== null) {
                    if (! $inspect) {
                        $snap = app(Gateway::class)->snapshot($row->path, $row);
                    }
                    Log::notice('Collect payment checked', $audit + [
                        'order_id' => $row->order_id, 'network' => $row->network,
                        'state' => $row->state, 'received_base' => $snap['received'],
                    ]);
                    $this->line("network=$row->network treasury=$row->treasury expected=$row->amount");
                    $this->line("address=$row->address received_base=".$snap['received'].' unswept_base='.$snap['balance']);
                    if ($inspect) {
                        $this->info('Inspection only. No invoice issued. Match original settings and order before reconciliation.');
                    }
                }
            } catch (Throwable) {
                if ($single === null) {
                    DB::table('stapleport_payments')->where('reference', $reference)->update(['checked_unix' => time()]);
                } else {
                    Log::warning('Collect payment check failed', $audit);
                }
                $this->error('Verification failed. Check payment settings, order and RPC.');
                $code = self::FAILURE;
            }
        }

        return $code;
    }
}
