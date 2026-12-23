<?php

namespace Stapleport\Bagisto;

use Illuminate\Support\ServiceProvider;

final class CollectServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__.'/../config/collect.php', 'stapleport');
        $this->mergeConfigFrom(__DIR__.'/../config/payment-methods.php', 'payment_methods');
        $this->app->bind(Gateway::class, static function ($app, array $parameters) {
            $network = $parameters['network'] ?? config('stapleport.network');

            return new Gateway(
                $network,
                $parameters['treasury'] ?? config('stapleport.treasury'),
                $network === config('stapleport.network') ? config('stapleport.rpc') : '',
            );
        });
    }

    public function boot(): void
    {
        $this->loadMigrationsFrom(__DIR__.'/../database/migrations');
        $this->loadRoutesFrom(__DIR__.'/routes.php');
        $this->loadViewsFrom(__DIR__.'/../resources', 'stapleport');

        if ($this->app->runningInConsole()) {
            $this->commands([Reconcile::class, SweepCommand::class]);
        }
    }
}
