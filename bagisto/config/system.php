<?php

return [
    [
        'key' => 'sales.payment_methods.stapleport',
        'name' => 'stapleport::app.settings-title',
        'info' => 'stapleport::app.settings-info',
        'sort' => 80,
        'fields' => [
            [
                'name' => 'active',
                'title' => 'stapleport::app.settings-active',
                'type' => 'boolean',
                'channel_based' => true,
            ], [
                'name' => 'network',
                'title' => 'stapleport::app.settings-network',
                'type' => 'select',
                'options' => [
                    ['value' => 'sp-testnet', 'title' => 'stapleport::app.settings-testnet'],
                    ['value' => 'bsc', 'title' => 'stapleport::app.settings-bsc'],
                ],
                'validation' => 'required',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'treasury',
                'title' => 'stapleport::app.settings-treasury',
                'info' => 'stapleport::app.settings-address',
                'type' => 'text',
                'validation' => 'required|max:42',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'test_invoices',
                'title' => 'stapleport::app.settings-test-invoices',
                'type' => 'boolean',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'sponsor',
                'title' => 'stapleport::app.settings-sponsor',
                'info' => 'stapleport::app.settings-sponsor-info',
                'type' => 'boolean',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'eur_rate',
                'title' => 'stapleport::app.settings-rate',
                'info' => 'stapleport::app.settings-fx',
                'type' => 'text',
                'validation' => 'nullable|max:17',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'eur_date',
                'title' => 'stapleport::app.settings-date',
                'type' => 'text',
                'validation' => 'nullable|max:10',
                'depends' => 'active:1',
                'channel_based' => true,
            ], [
                'name' => 'sort',
                'title' => 'admin::app.configuration.index.sales.payment-methods.sort-order',
                'type' => 'number',
                'validation' => 'required|integer|min:1',
                'depends' => 'active:1',
                'channel_based' => true,
            ],
        ],
    ],
];
