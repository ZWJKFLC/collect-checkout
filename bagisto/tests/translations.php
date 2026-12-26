<?php

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

if (! $app->environment('testing') || ! str_ends_with(config('database.connections.'.config('database.default').'.database'), '_test')) {
    throw new RuntimeException('Use an isolated Bagisto test store.');
}

$locales = array_map('basename', glob(base_path('packages/Webkul/Shop/src/Resources/lang/*'), GLOB_ONLYDIR));
$english = require __DIR__.'/../resources/lang/en/app.php';
$tokens = static function (string $text): array {
    preg_match_all('/:[a-z_]+|0x|[0-9]+|BNB|USDT|USDSP|EUR|USD|RPC|UTC|BSC/', $text, $matches);
    sort($matches[0]);

    return $matches[0];
};

if (! in_array('en', $locales, true) || count($locales) < 23) {
    throw new RuntimeException('Expected the Bagisto 2.5.3 storefront language directories.');
}

foreach ($locales as $locale) {
    $translations = require __DIR__.'/../resources/lang/'.$locale.'/app.php';
    if (array_keys($translations) !== array_keys($english)) {
        throw new RuntimeException("Check the keys in $locale");
    }

    $app->setLocale($locale);
    foreach ($english as $key => $source) {
        $text = $translations[$key];
        if (! is_string($text) || trim($text) === '' || ! preg_match('//u', $text)
            || $tokens($text) !== $tokens($source) || trans('stapleport::app.'.$key) !== $text) {
            throw new RuntimeException("Check $locale / $key");
        }
    }
}

$app->setLocale('unknown');
if (trans('stapleport::app.network-error') !== $english['network-error']) {
    throw new RuntimeException('This store must have English fallback enabled for this test.');
}
echo count($locales).' locales × '.count($english)." strings, placeholders and English fallback passed.\n";
