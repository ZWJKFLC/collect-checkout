<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\ServiceProvider;

final class CollectServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__.'/../config/collect.php', 'stapleport');
        $this->mergeConfigFrom(__DIR__.'/../config/payment-methods.php', 'payment_methods');
        $this->app->bind(Gateway::class, static function () {
            $store = rtrim(config('app.url'), '/');

            return new Gateway(
                config('stapleport.network'),
                config('stapleport.pid'),
                config('stapleport.key'),
                config('stapleport.origin'),
                $store.'/stapleport/notify',
                $store.'/stapleport/return',
                static function (string $url, array $fields): array {
                    $response = Http::asForm()->withoutRedirecting()->connectTimeout(3)
                        ->timeout(str_ends_with($url, '/api.php') ? 5 : 30)
                        ->post($url, $fields);
                    Gateway::check($response->ok());

                    return $response->json();
                },
            );
        });
    }

    public function boot(): void
    {
        $this->loadMigrationsFrom(__DIR__.'/../database/migrations');
        $this->loadRoutesFrom(__DIR__.'/routes.php');
    }
}
