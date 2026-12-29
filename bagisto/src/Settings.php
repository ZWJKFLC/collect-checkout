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
    private const SECTION = 'sales.payment_methods.stapleport';

    private const FIELDS = ['active', 'network', 'treasury', 'test_invoices', 'sponsor', 'eur_rate', 'eur_date', 'sort'];

    private const ADMIN_FIELDS = [...self::FIELDS, 'title', 'description', 'image'];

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

    public static function boot(): void
    {
        app()->resolving(ConfigurationForm::class, static function (ConfigurationForm $form): void {
            if (request()->has(self::SECTION)) {
                self::validateForm($form);
            }
        });
    }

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

    public static function forChannelId(int $channelId): self
    {
        $channel = app(ChannelRepository::class)->skipCache()->find($channelId);
        Gateway::check($channel !== null);

        return self::current($channel->code);
    }

    public function rpcFor(string $network): string
    {
        Gateway::check(in_array($network, ['bsc', 'sp-testnet'], true));
        $providers = config($network === 'bsc' ? 'stapleport.bsc_rpc' : 'stapleport.testnet_rpc', '');
        if ($providers === '' && $network === config('stapleport.network')) {
            $providers = config('stapleport.rpc', '');
        }
        Gateway::check(is_string($providers));

        return $providers;
    }

    public function gateway(): Gateway
    {
        return app(Gateway::class, [
            'settings' => $this,
            'network' => $this->network,
            'treasury' => $this->treasury,
        ]);
    }

    private static function validateForm(ConfigurationForm $form): void
    {
        $section = self::SECTION;
        request()->validate([
            'channel' => 'sometimes|required|string|exists:channels,code',
            $section => 'required|array:'.implode(',', self::ADMIN_FIELDS),
            $section.'.active' => 'required|in:0,1',
            $section.'.title' => 'sometimes|required|string|max:180',
            $section.'.description' => 'nullable|string|max:1000',
            $section.'.image.delete' => 'sometimes|required|in:1',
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
