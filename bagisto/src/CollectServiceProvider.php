<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\Facades\Event;
use Illuminate\Support\ServiceProvider;

final class CollectServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__.'/../config/collect.php', 'stapleport');
        $this->mergeConfigFrom(__DIR__.'/../config/payment-methods.php', 'payment_methods');
        $this->mergeConfigFrom(__DIR__.'/../config/system.php', 'core');
        $this->app->bind(Gateway::class, static function ($app, array $parameters) {
            $settings = $parameters['settings'] ?? Settings::current();
            $network = $parameters['network'] ?? $settings->network;

            return new Gateway(
                $network,
                $parameters['treasury'] ?? $settings->treasury,
                $settings->rpcFor($network),
            );
        });
    }

    public function boot(): void
    {
        $this->loadMigrationsFrom(__DIR__.'/../database/migrations');
        $this->loadRoutesFrom(__DIR__.'/routes.php');
        $this->loadViewsFrom(__DIR__.'/../resources', 'stapleport');
        $this->loadTranslationsFrom(__DIR__.'/../resources/lang', 'stapleport');
        Settings::boot();
        Event::listen('bagisto.shop.customers.account.orders.view.before', [ResumePayment::class, 'handle']);

        if ($this->app->runningInConsole()) {
            $this->commands([Reconcile::class, SweepCommand::class]);
        }
    }
}
