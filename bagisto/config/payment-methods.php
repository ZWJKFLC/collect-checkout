<?php

use Stapleport\Bagisto\Collect;

return [
    'stapleport' => [
        'code' => 'stapleport',
        'class' => Collect::class,
        'title' => 'Stapleport Collect',
        'active' => config('stapleport.enabled') === true,
        'sort' => 80,
    ],
];
