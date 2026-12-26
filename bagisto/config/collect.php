<?php

return [
    'enabled' => env('STAPLEPORT_ENABLED', false),
    'network' => env('STAPLEPORT_NETWORK', 'sp-testnet'),
    'treasury' => env('STAPLEPORT_TREASURY', ''),
    'rpc' => env('STAPLEPORT_RPC', ''),
    'bsc_rpc' => env('STAPLEPORT_BSC_RPC', ''),
    'testnet_rpc' => env('STAPLEPORT_TESTNET_RPC', ''),
    'test_invoices' => env('STAPLEPORT_TEST_INVOICES', false),
    'sponsor' => env('STAPLEPORT_SPONSOR', false),
    'eur_rate' => env('STAPLEPORT_EUR_RATE', ''),
    'eur_date' => env('STAPLEPORT_EUR_DATE', ''),
];
