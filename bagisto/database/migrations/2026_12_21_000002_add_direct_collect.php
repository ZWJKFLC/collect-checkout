<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('stapleport_payments', function (Blueprint $table) {
            foreach (['treasury', 'hub', 'token', 'address'] as $field) {
                $table->string($field, 42)->nullable();
            }
            $table->string('path', 66)->nullable()->unique();
            $table->unique(['network', 'address']);
            $table->string('block', 32)->nullable();
            $table->string('hash', 66)->nullable();
            $table->string('baseline', 78)->nullable();
            $table->string('received', 78)->default('0');
            $table->unsignedBigInteger('opened_unix')->nullable();
            $table->unsignedBigInteger('expires_unix')->nullable();
            $table->boolean('test_invoices')->default(false);
            $table->string('sponsor', 16)->default('off');
            $table->string('state', 16)->nullable();
            $table->unsignedBigInteger('checked_unix')->default(0);
            $table->index(['state', 'checked_unix']);
        });
    }
};
