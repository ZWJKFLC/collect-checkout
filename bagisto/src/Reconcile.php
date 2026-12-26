<?php

namespace Stapleport\Bagisto;

use Illuminate\Console\Command;
use Illuminate\Database\Query\Builder;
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

    /**
     * Retain historical payments even if their Bagisto channel is no longer available.
     */
    private function payments(): Builder
    {
        return DB::table('stapleport_payments as p')
            ->leftJoin('orders as o', 'o.id', '=', 'p.order_id')
            ->select('p.*', 'o.channel_id')
            ->where('p.origin', 'local')->where('p.pid', 'direct');
    }

    /**
     * Classify against the order's channel, independent of the command's default store.
     */
    private function reason(object $row, ?Settings $settings): string
    {
        return match (true) {
            ! $settings => 'channel',
            ! $settings->enabled => 'disabled',
            $row->network !== $settings->network => 'network',
            $row->treasury !== $settings->treasury => 'treasury',
            in_array($row->state, Settlement::ACTIVE, true) => 'scheduled',
            $row->state === 'expired' && $row->expires_unix >= time() - 86400 => 'late-check',
            default => 'manual',
        };
    }

    /**
     * List historical amounts without RPC calls or order changes.
     */
    private function history(int $limit, array $channels): int
    {
        $rows = $this->payments()->whereIn('p.state', [...Settlement::ACTIVE, 'review', 'expired'])
            ->where('p.order_id', '>', (int) $this->option('after'))
            ->orderBy('p.order_id')->limit($limit)->get();
        foreach ($rows as $row) {
            $reason = $this->reason($row, $channels[$row->channel_id] ?? null);
            $this->line("order=$row->order_id reference=$row->reference state=$row->state network=$row->network".
                " checked_unix=$row->checked_unix received_base=$row->received reason=$reason");
        }

        return self::SUCCESS;
    }

    /**
     * Prioritize live orders without an age cutoff. Use spare capacity to recheck recently expired ones.
     */
    private function scheduled(int $limit, array $channels): iterable
    {
        $matches = static function (Builder $query) use ($channels) {
            $query->whereRaw('1 = 0');
            foreach ($channels as $id => $settings) {
                if ($settings->enabled) {
                    $query->orWhere(fn ($q) => $q->where([
                        'o.channel_id' => $id, 'p.network' => $settings->network, 'p.treasury' => $settings->treasury,
                    ]));
                }
            }
        };
        $pending = $this->payments()->whereIn('p.state', Settlement::ACTIVE);
        if ((clone $pending)->where(fn ($q) => $q->whereNull('o.channel_id')->orWhereNot($matches))->exists()) {
            $this->warn('Other payment settings found on pending orders. Run stapleport:reconcile --history.');
        }
        $rows = $pending->where($matches)->orderBy('p.checked_unix')->orderBy('p.order_id')->limit($limit)->get();
        if ($rows->count() === $limit) {
            return $rows;
        }

        return $rows->concat($this->payments()->where($matches)->where('p.state', 'expired')
            ->where('p.expires_unix', '>=', time() - 86400)->where('p.checked_unix', '<=', time() - 900)
            ->orderBy('p.checked_unix')->orderBy('p.order_id')->limit($limit - $rows->count())->get());
    }

    /**
     * Inspection and late checks can record evidence, but never invoke invoice or cancellation paths.
     */
    private function checkPayment(object $saved, ?Settings $settings, bool $inspect, bool $single): array
    {
        Gateway::check((bool) preg_match('/^[0-9a-f]{32}$/D', $saved->reference));
        if ($inspect) {
            Gateway::check($saved->network && $saved->treasury);
            $gateway = app(Gateway::class, [
                'network' => $saved->network, 'treasury' => $saved->treasury, 'settings' => $settings,
            ]);

            return (new Settlement($gateway))->inspect($saved->reference);
        }

        Gateway::check($settings?->enabled && $saved->network === $settings->network && $saved->treasury === $settings->treasury);
        $settlement = new Settlement($settings->gateway());
        $row = $settlement->refresh($saved->reference, $snapshot);
        if (! $snapshot && ($single || $saved->state === 'expired')) {
            return $settlement->inspect($saved->reference);
        }

        return [$row, $snapshot];
    }

    /**
     * Reconcile an original reference or process a bounded schedule batch.
     */
    public function handle(): int
    {
        $single = $this->argument('reference');
        $inspect = $this->option('inspect');
        $operator = $this->option('operator');
        $limit = max(1, min(500, (int) $this->option('limit')));
        if (
            ($single !== null && ! preg_match('/^[0-9a-f]{32}$/D', $single))
            || ($inspect && ($single === null || $operator === null))
            || ($operator !== null && ($single === null || ! preg_match('/^[a-zA-Z0-9._-]{1,64}$/D', $operator)))
            || ($this->option('history') && ($single !== null || $inspect))
            || ! preg_match('/^\d{1,18}$/D', $this->option('after'))
            || (! $this->option('history') && (int) $this->option('after') !== 0)
        ) {
            $this->error('Use --history separately. For inspection supply a reference and --operator=ID.');

            return self::INVALID;
        }
        $channels = [];
        foreach (DB::table('channels')->pluck('code', 'id') as $id => $code) {
            $channels[$id] = Settings::current($code);
        }
        if ($this->option('history')) {
            return $this->history($limit, $channels);
        }
        if ($single !== null) {
            $saved = $this->payments()->where('p.reference', $single)->first();
            if (! $saved || $saved->reference !== $single) {
                $this->error('Unknown direct payment.');

                return self::FAILURE;
            }
            $rows = [$saved];
        } else {
            $rows = $this->scheduled($limit, $channels);
        }
        $code = self::SUCCESS;
        foreach ($rows as $saved) {
            $reference = $saved->reference;
            $audit = ['operator' => $operator ?? 'cli', 'operation' => $inspect ? 'inspect' : 'reconcile',
                'reference_digest' => hash('sha256', $reference)];
            try {
                [$row, $snap] = $this->checkPayment($saved, $channels[$saved->channel_id] ?? null, $inspect, $single !== null);
                $this->line("order=$row->order_id reference=$reference state=$row->state sponsor=$row->sponsor");
                if ($single !== null) {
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
