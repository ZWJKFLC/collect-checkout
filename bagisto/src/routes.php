<?php

use Illuminate\Support\Facades\Route;
use Stapleport\Bagisto\Controller;

Route::middleware(['web', 'shop'])->prefix('stapleport')->name('stapleport.')->controller(Controller::class)->group(function (): void {
    Route::get('checkout/{reference}', 'checkout')->where('reference', '[a-f0-9]{32}')->name('checkout');
    Route::get('status/{reference}', 'status')->where('reference', '[a-f0-9]{32}')->middleware('throttle:30,1')->name('status');
});
