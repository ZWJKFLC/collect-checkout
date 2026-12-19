<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('stapleport_payments', function (Blueprint $table) {
            $table->unsignedBigInteger('order_id')->primary();
            $table->string('reference', 32)->unique();
            $table->string('trade', 32)->nullable()->unique();
            $table->string('amount', 15);
            $table->string('order_currency', 3);
            $table->string('order_amount', 15);
            $table->string('base_currency', 3);
            $table->string('base_amount', 15);
            $table->string('channel_currency', 3);
            $table->string('rate', 17);
            $table->date('rate_date')->nullable();
            $table->string('network', 12);
            $table->string('pid', 12);
            $table->string('origin');
            $table->timestamp('paid_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('stapleport_payments');
    }
};
