<?php

use Stapleport\Bagisto\Collect;

$treasury = (string) config('stapleport.treasury');
$rate = (string) config('stapleport.eur_rate');
$date = (string) config('stapleport.eur_date');

return [
    'stapleport' => [
        'code' => 'stapleport',
        'class' => Collect::class,
        'title' => 'Stapleport Collect',
        'description' => '',
        'image' => null,
        'active' => config('stapleport.enabled') === true,
        'network' => config('stapleport.network') === 'bsc' ? 'bsc' : 'sp-testnet',
        'treasury' => preg_match('/^0x[0-9a-f]{40}$/D', $treasury) ? $treasury : '',
        'test_invoices' => config('stapleport.test_invoices') === true,
        'sponsor' => config('stapleport.sponsor') === true,
        'eur_rate' => preg_match('/^[0-9]{1,4}(?:\.[0-9]{1,12})?$/D', $rate) ? $rate : '',
        'eur_date' => preg_match('/^\d{4}-\d{2}-\d{2}$/D', $date) ? $date : '',
        'sort' => 80,
    ],
];
