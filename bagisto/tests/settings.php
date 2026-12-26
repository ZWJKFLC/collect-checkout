<?php

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Validation\ValidationException;
use Stapleport\Bagisto\ChainList;
use Stapleport\Bagisto\Collect;
use Stapleport\Bagisto\Settings;
use Webkul\Admin\Http\Controllers\ConfigurationController;
use Webkul\Admin\Http\Requests\ConfigurationForm;
use Webkul\Core\Repositories\ChannelRepository;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function verifySettings(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

verifySettings(app()->environment('testing') && str_ends_with(DB::connection()->getDatabaseName(), '_test')
    && config('app.url') === 'https://store.example.org', 'Use an isolated test store.');

Mail::fake();
Queue::fake();
Http::preventStrayRequests();
session()->start();
DB::beginTransaction();

try {
    $channel = core()->getCurrentChannel();
    $makeChannel = static function () use ($channel) {
        $code = 'collect'.bin2hex(random_bytes(5));
        $id = DB::table('channels')->insertGetId([
            'code' => $code, 'hostname' => $code.'.example.test',
            'default_locale_id' => $channel->default_locale_id,
            'base_currency_id' => $channel->base_currency_id,
        ]);

        return app(ChannelRepository::class)->find($id);
    };
    $first = $makeChannel();
    $second = $makeChannel();
    core()->setCurrentChannel($first);

    config(['stapleport.enabled' => '1', 'stapleport.sponsor' => '1', 'stapleport.test_invoices' => '1']);
    $initial = Settings::current();
    verifySettings(! $initial->enabled && ! $initial->sponsor && ! $initial->test_invoices, 'Legacy flags require explicit opt-in');

    $legacy = '0x'.str_repeat('1', 40);
    $rpc = 'https://rpc.example.org/test-only-path';
    config([
        'stapleport.enabled' => true,
        'stapleport.network' => 'bsc',
        'stapleport.treasury' => $legacy,
        'stapleport.rpc' => $rpc,
        'stapleport.bsc_rpc' => '',
        'stapleport.testnet_rpc' => '',
        'stapleport.sponsor' => false,
        'stapleport.test_invoices' => false,
        'stapleport.eur_rate' => '1.2',
        'stapleport.eur_date' => gmdate('Y-m-d'),
    ]);
    $defaults = config('stapleport');
    $settings = Settings::current();
    verifySettings($settings->gateway()->rpc === $rpc && $settings->rpcFor('sp-testnet') === '', 'Lost or misrouted legacy RPC');
    $bsc = 'https://main.example.org/private-bsc,https://backup.example.org/private-bsc';
    $testnet = 'https://test.example.org/private-testnet';
    config(['stapleport.bsc_rpc' => $bsc, 'stapleport.testnet_rpc' => $testnet]);
    verifySettings($settings->rpcFor('bsc') === $bsc && $settings->rpcFor('sp-testnet') === $testnet, 'Mixed provider lists');
    $public = require dirname(__DIR__).'/config/payment-methods.php';
    verifySettings($public['stapleport']['active'] && $public['stapleport']['treasury'] === $legacy
        && ! str_contains(json_encode($public), 'example.org'), 'Unsafe or missing admin defaults');
    config(['stapleport.bsc_rpc' => '']);
    verifySettings($settings->rpcFor('bsc') === $rpc && $settings->rpcFor('sp-testnet') === $testnet, 'Legacy provider shadowed dedicated testnet RPC');
    config(['stapleport.testnet_rpc' => '', 'stapleport.network' => 'sp-testnet']);
    verifySettings($settings->rpcFor('sp-testnet') === $rpc && $settings->rpcFor('bsc') === '', 'Testnet RPC leaked to BSC');
    config(['stapleport' => $defaults]);

    foreach (['stapleport.bsc_rpc', 'stapleport.rpc'] as $field) {
        foreach ([false, null, []] as $malformed) {
            config([$field => $malformed]);
            try {
                $settings->rpcFor('bsc');
                throw new RuntimeException('Invalid provider setting enabled public discovery');
            } catch (UnexpectedValueException) {
                config(['stapleport' => $defaults]);
            }
        }
    }

    $originalCache = Cache::getFacadeRoot();
    try {
        Cache::swap(new \Illuminate\Cache\Repository(new \Illuminate\Cache\ArrayStore));
        $key = 'stapleport:chainlist:v1';
        Cache::add($key.':fetch', true, 300);
        verifySettings(ChainList::candidates(56) === [], 'Another refresh must not block the embedded pool');
        $sp = 'https://rpc-test.stapleport.com';
        Cache::put($key, [
            56 => [
                'https://bsc-dataseed.bnbchain.org', 'https://bsc-dataseed3.bnbchain.org',
                'https://bsc-dataseed2.defibit.io', 'https://bsc-rpc.publicnode.com',
                'https://untrusted.example.org', $sp,
            ],
            78756 => [$sp, 'https://bsc-dataseed.ninicoin.io'],
        ], 60);
        $selected = ChainList::candidates(56);
        $families = array_map(static fn ($url) => explode('.', $url, 2)[1], $selected);
        sort($families);
        verifySettings($families === ['bnbchain.org', 'defibit.io', 'publicnode.com']
            && ChainList::candidates(78756) === [$sp], 'Cached providers were mixed or duplicated');
    } finally {
        Cache::swap($originalCache);
    }

    $form = static function (string $code, ?array $values): ConfigurationForm {
        $methods = ['cashondelivery' => ['active' => '1', 'title' => 'Cash', 'sort' => '7']];
        if ($values !== null) {
            $methods['stapleport'] = $values;
        }

        $request = Request::create('https://store.example.org/admin/configuration/sales/payment_methods', 'POST', [
            'channel' => $code, 'locale' => 'en', 'sales' => ['payment_methods' => $methods],
        ]);
        $request->setLaravelSession(session()->driver());
        app()->instance('request', $request);

        return app(ConfigurationForm::class);
    };
    $save = static function (string $code, ?array $values) use ($form): void {
        app(ConfigurationController::class)->store($form($code, $values));
    };
    $valid = [
        'active' => '1', 'network' => 'sp-testnet', 'treasury' => '0x'.str_repeat('2', 40),
        'sponsor' => '1', 'test_invoices' => '1', 'sort' => '12',
        'eur_rate' => '1.145', 'eur_date' => gmdate('Y-m-d'),
    ];

    $save($first->code, null);
    verifySettings(Settings::current()->enabled && Settings::current()->treasury === $legacy, 'Unrelated save changed defaults');
    DB::table('core_config')->insert([
        'code' => 'sales.payment_methods.stapleport.active', 'value' => '0', 'channel_code' => $first->code,
    ]);
    verifySettings(! Settings::current()->enabled, 'Stale configuration remained cached');
    $save($first->code, $valid);
    $selected = Settings::current();
    verifySettings($selected->gateway()->chainId === 78756 && $selected->gateway()->rpc !== $rpc
        && $selected->treasury === $valid['treasury'] && $selected->sponsor && $selected->test_invoices
        && $selected->eur_rate === $valid['eur_rate'], 'Admin values were not applied');
    $cart = (object) [
        'is_active' => true, 'channel_id' => $first->id,
        'grand_total' => '10.00', 'base_grand_total' => '10.00',
        'cart_currency_code' => 'EUR', 'base_currency_code' => 'EUR', 'channel_currency_code' => 'EUR',
    ];
    $payment = new Collect;
    (new ReflectionProperty($payment, 'cart'))->setValue($payment, $cart);
    verifySettings($payment->isAvailable() && str_contains($payment->getDescription(), '11.45'), 'EUR checkout missed channel quote');

    $invalid = [
        ['network' => 'invalid'], ['treasury' => '0x'.str_repeat('0', 40)],
        ['treasury' => $selected->gateway()->hub], ['treasury' => '0x'.str_repeat('a', 64)],
        ['treasury' => []], ['rpc' => 'https://rpc.example.org'], ['sponsor' => '2'],
        ['network' => 'bsc'], ['eur_rate' => '0'], ['eur_rate' => '1e5'], ['eur_date' => null],
        ['eur_date' => gmdate('Y-m-d', time() - 5 * 86400)], ['eur_date' => gmdate('Y-m-d', time() + 86400)],
        ['sort' => '0'],
    ];
    foreach ($invalid as $override) {
        try {
            $form($first->code, $override + $valid);
            throw new RuntimeException('Invalid configuration accepted for '.array_key_first($override));
        } catch (ValidationException $exception) {
            verifySettings(str_starts_with(array_key_first($exception->errors()), 'sales.payment_methods.stapleport'), 'Wrong validation field');
        }
    }

    $save($second->code, ['active' => '0']);
    verifySettings(! Settings::forChannelId($second->id)->enabled && Settings::current()->enabled
        && $payment->isAvailable(), 'Request channel took precedence over the storefront');
    $cart->channel_id = $second->id;
    verifySettings(! $payment->isAvailable(), 'Disabled channel can pay');
    $cart->channel_id = $first->id;
    $save($first->code, ['active' => '0']);
    verifySettings(! $payment->isAvailable() && Settings::current()->treasury === $valid['treasury'], 'Disabled payment lost settings or remained available');
    $save($first->code, ['eur_rate' => null, 'eur_date' => null, 'sponsor' => '0'] + $valid);
    verifySettings(! $payment->isAvailable() && Settings::current()->eur_rate === ''
        && ! Settings::current()->sponsor, 'Cleared fields reverted to defaults');
    $cart->cart_currency_code = $cart->base_currency_code = $cart->channel_currency_code = 'USD';
    verifySettings($payment->isAvailable(), 'Re-enabled payment is unavailable');
    core()->setCurrentChannel($second);
    verifySettings(! Settings::current()->enabled && ! $payment->isAvailable()
        && Settings::forChannelId($first->id)->gateway()->treasury === $valid['treasury']
        && config('stapleport') === $defaults, 'Historical order changed channel or global defaults');

    echo "Admin settings, validation, channel isolation, activation and legacy defaults passed.\n";
} finally {
    DB::rollBack();
}
