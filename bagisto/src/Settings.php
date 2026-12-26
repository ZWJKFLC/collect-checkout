<?php

declare(strict_types=1);

namespace Stapleport\Bagisto;

use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Validation\ValidationException;
use UnexpectedValueException;
use Webkul\Admin\Http\Requests\ConfigurationForm;
use Webkul\Core\Repositories\ChannelRepository;
use Webkul\Core\Repositories\CoreConfigRepository;

final readonly class Settings
{
    /**
     * Bagisto stores these fields under the channel code.
     */
    private const SECTION = 'sales.payment_methods.stapleport';

    /**
     * Only public settings belong in the admin form and core_config.
     */
    private const FIELDS = ['active', 'network', 'treasury', 'test_invoices', 'sponsor', 'eur_rate', 'eur_date', 'sort'];

    /**
     * Keep each channel's settings together for one checkout or reconciliation.
     */
    private function __construct(
        public string $channel,
        public bool $enabled,
        public string $network,
        public string $treasury,
        public bool $test_invoices,
        public bool $sponsor,
        public string $eur_rate,
        public string $eur_date,
    ) {}

    /**
     * Extend the native admin form before it validates and saves any payment method.
     */
    public static function boot(): void
    {
        app()->resolving(ConfigurationForm::class, static function (ConfigurationForm $form): void {
            if (request()->has(self::SECTION)) {
                self::validateForm($form);
            }
        });
    }

    /**
     * Read one channel in one query, preserving explicit zeroes and cleared values over legacy defaults.
     */
    public static function current(?string $channelCode = null): self
    {
        $channelCode ??= core()->getCurrentChannelCode();
        Gateway::check(is_string($channelCode) && $channelCode !== '');

        $codes = array_map(static fn (string $field) => self::SECTION.'.'.$field, self::FIELDS);
        $values = app(CoreConfigRepository::class)->skipCache()->findWhere([
            'channel_code' => $channelCode,
            ['code', 'in', $codes],
        ], ['code', 'value'])->pluck('value', 'code');

        $get = static fn (string $field) => (string) $values->get(self::SECTION.'.'.$field, config('stapleport.'.$field));
        $flag = static fn (string $field) => $values->has(self::SECTION.'.'.$field)
            ? $get($field) === '1'
            : config('stapleport.'.($field === 'active' ? 'enabled' : $field)) === true;

        return new self(
            $channelCode,
            $flag('active'),
            $get('network'),
            $get('treasury'),
            $flag('test_invoices'),
            $flag('sponsor'),
            $get('eur_rate'),
            $get('eur_date'),
        );
    }

    /**
     * Resolve the channel recorded on a cart or order, including in console jobs.
     */
    public static function forChannelId(int $channelId): self
    {
        $channel = app(ChannelRepository::class)->skipCache()->find($channelId);
        Gateway::check($channel !== null);

        return self::current($channel->code);
    }

    /**
     * Use a dedicated server-side provider list first. Legacy RPCs belong only to their original network.
     */
    public function rpcFor(string $network): string
    {
        Gateway::check(in_array($network, ['bsc', 'sp-testnet'], true));
        $providers = config($network === 'bsc' ? 'stapleport.bsc_rpc' : 'stapleport.testnet_rpc', '');
        if ($providers === '' && $network === config('stapleport.network')) {
            $providers = config('stapleport.rpc', '');
        }
        // A malformed provider setting must never silently enable public discovery.
        Gateway::check(is_string($providers));

        return $providers;
    }

    /**
     * Resolve through the application's gateway binding even for a different channel.
     */
    public function gateway(): Gateway
    {
        return app(Gateway::class, [
            'settings' => $this,
            'network' => $this->network,
            'treasury' => $this->treasury,
        ]);
    }

    /**
     * Check cross-field constraints with the same address and quote rules used at checkout.
     */
    private static function validateForm(ConfigurationForm $form): void
    {
        $section = self::SECTION;
        request()->validate([
            'channel' => 'sometimes|required|string|exists:channels,code',
            $section => 'required|array:'.implode(',', self::FIELDS),
            $section.'.active' => 'required|in:0,1',
            $section.'.network' => 'sometimes|required|string|in:sp-testnet,bsc',
            $section.'.treasury' => 'nullable|string|max:42',
            $section.'.test_invoices' => 'sometimes|required|in:0,1',
            $section.'.sponsor' => 'sometimes|required|in:0,1',
            $section.'.eur_rate' => 'nullable|string|max:17',
            $section.'.eur_date' => 'nullable|string|max:10',
            $section.'.sort' => 'sometimes|required|integer|min:1',
        ], [], $form->attributes());

        $data = request()->input($section);
        if (! $data['active']) {
            return;
        }

        try {
            $gateway = new Gateway($data['network'] ?? '', $data['treasury'] ?? '');
            Gateway::check(empty($data['test_invoices']) || $gateway->network === 'sp-testnet');
        } catch (UnexpectedValueException) {
            throw ValidationException::withMessages([
                $section.'.treasury' => trans('stapleport::app.settings-invalid'),
            ]);
        }

        $rate = $data['eur_rate'] ?? '';
        $date = $data['eur_date'] ?? '';
        if ($rate === '' && $date === '') {
            return;
        }

        try {
            Quote::convert('1.00', [
                'currency' => 'EUR', 'usd' => $rate, 'date' => $date,
            ], new DateTimeImmutable('today', new DateTimeZone('UTC')));
        } catch (UnexpectedValueException) {
            throw ValidationException::withMessages([
                $section.'.eur_rate' => trans('stapleport::app.settings-fx'),
            ]);
        }
    }
}
