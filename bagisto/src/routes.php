<?php

use Illuminate\Support\Facades\Route;
use Stapleport\Bagisto\Controller;

Route::prefix('stapleport')->name('stapleport.')->controller(Controller::class)->group(function () {
    Route::get('checkout/{reference}', 'checkout')->middleware('web')->where('reference', '[a-f0-9]{32}')->name('checkout');
    Route::get('notify', 'notify')->name('notify');
    Route::get('return', 'receipt')->name('return');
});
