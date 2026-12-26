<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Throwable;

final class SweepCommand extends Command
{
    protected $signature = 'stapleport:sweep {reference}';

    protected $description = 'Prepare a private wallet page for one manual sweep without signing or broadcasting';

    public function handle(): int
    {
        try {
            $reference = $this->argument('reference');
            Gateway::check(is_string($reference) && preg_match('/^[0-9a-f]{32}$/D', $reference));
            $payment = DB::table('stapleport_payments')->where('reference', $reference)->first();
            Gateway::check($payment && $payment->reference === $reference);
            $channelId = DB::table('orders')->where('id', $payment->order_id)->value('channel_id');
            $html = Sweep::page(Settings::forChannelId((int) $channelId)->gateway(), $payment);
            $dir = storage_path('app/private/stapleport-sweeps');
            Gateway::check(is_dir($dir) || mkdir($dir, 0700, true) || is_dir($dir));
            $file = $dir.'/'.$reference.'-'.bin2hex(random_bytes(8)).'.html';
            $mask = umask(0077);
            try {
                $stream = fopen($file, 'xb');
            } finally {
                umask($mask);
            }
            Gateway::check($stream !== false);
            try {
                Gateway::check(fwrite($stream, $html) === strlen($html) && fflush($stream));
            } finally {
                fclose($stream);
            }
        } catch (Throwable) {
            $this->error('No sweep prepared. Check the reference, network, treasury, finalized channel balance, RPC and private storage.');

            return self::FAILURE;
        }
        $this->line($file);
        $this->info('Use this new collectLean page. Older pages may deduct protocol fees. Copy it privately and open locally with a wallet extension or serve just this file on localhost. The signer pays gas. No transaction sent.');

        return self::SUCCESS;
    }
}
