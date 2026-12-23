<?php

namespace Stapleport\Bagisto;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Throwable;

final class Reconcile extends Command
{
    protected $signature = 'stapleport:reconcile {reference?} {--limit=25}';

    protected $description = 'Check pending orders or inspect a single payment and its unswept balance';

    public function handle(): int
    {
        if (config('stapleport.enabled') !== true) {
            $this->error('Collect is disabled.');

            return self::FAILURE;
        }
        $single = $this->argument('reference');
        $references = $single !== null ? [$single] : DB::table('stapleport_payments')
            ->whereIn('state', ['pending', 'confirming'])->where('network', config('stapleport.network'))
            ->where('treasury', config('stapleport.treasury'))
            ->orderBy('checked_unix')->orderBy('order_id')->limit(max(1, min(500, (int) $this->option('limit'))))->pluck('reference');
        $code = self::SUCCESS;
        foreach ($references as $reference) {
            try {
                Gateway::check((bool) preg_match('/^[0-9a-f]{32}$/D', $reference));
                $row = app(Settlement::class)->refresh($reference);
                $this->line("order=$row->order_id reference=$reference state=$row->state sponsor=$row->sponsor");
                if ($single !== null) {
                    $snap = app(Gateway::class)->snapshot($row->path, $row);
                    $this->line("address=$row->address received_base=".$snap['received'].' unswept_base='.$snap['balance']);
                }
            } catch (Throwable) {
                if ($single === null) {
                    DB::table('stapleport_payments')->where('reference', $reference)->update(['checked_unix' => time()]);
                }
                $this->error('Verification failed. Check payment settings, order and RPC.');
                $code = self::FAILURE;
            }
        }

        return $code;
    }
}
