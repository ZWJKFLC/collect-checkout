<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /** The first migration owns the table and the original payment records. */
    private const TABLE = 'stapleport_payments';

    /** Integer values are string lengths. */
    private const COLUMNS = [
        'treasury' => 42,
        'hub' => 42,
        'token' => 42,
        'address' => 42,
        'path' => 66,
        'block' => 32,
        'hash' => 66,
        'baseline' => 78,
        'received' => 78,
        'opened_unix' => 'unsignedBigInteger',
        'expires_unix' => 'unsignedBigInteger',
        'test_invoices' => 'boolean',
        'sponsor' => 16,
        'state' => 16,
        'checked_unix' => 'unsignedBigInteger',
    ];

    /** All other direct payment columns are nullable. */
    private const DEFAULTS = [
        'received' => '0',
        'test_invoices' => false,
        'sponsor' => 'off',
        'checked_unix' => 0,
    ];

    /** Unique keys added by this migration. */
    private const UNIQUE_KEYS = [['path'], ['network', 'address']];

    /** Pending payment scan index. */
    private const STATE_INDEX = ['state', 'checked_unix'];

    /**
     * Recover missing columns or indexes after a previous release left an unrecorded schema.
     */
    public function up(): void
    {
        $missing = array_diff(array_keys(self::COLUMNS), Schema::getColumnListing(self::TABLE));

        Schema::table(self::TABLE, function (Blueprint $table) use ($missing) {
            foreach ($missing as $field) {
                $column = match (self::COLUMNS[$field]) {
                    'unsignedBigInteger' => $table->unsignedBigInteger($field),
                    'boolean' => $table->boolean($field),
                    default => $table->string($field, self::COLUMNS[$field]),
                };

                if (isset(self::DEFAULTS[$field])) {
                    $column->default(self::DEFAULTS[$field]);
                } else {
                    $column->nullable();
                }
            }

            foreach (self::UNIQUE_KEYS as $key) {
                if (! Schema::hasIndex(self::TABLE, $key, 'unique')) {
                    $table->unique($key);
                }
            }

            if (! Schema::hasIndex(self::TABLE, self::STATE_INDEX)) {
                $table->index(self::STATE_INDEX);
            }
        });
    }

    /**
     * Keep writers out between checking for payment evidence and removing the columns.
     */
    public function down(): void
    {
        $connection = Schema::getConnection();
        $table = $connection->getQueryGrammar()->wrapTable(self::TABLE);

        if ($connection->getDriverName() === 'pgsql') {
            $connection->transaction(function () use ($connection, $table) {
                $connection->statement("LOCK TABLE {$table} IN ACCESS EXCLUSIVE MODE");
                $this->removeUnusedColumns();
            });

            return;
        }

        if (! in_array($connection->getDriverName(), ['mysql', 'mariadb'], true)) {
            throw new RuntimeException('Direct Collect rollback requires MySQL, MariaDB or PostgreSQL.');
        }

        $connection->statement("LOCK TABLES {$table} WRITE");

        try {
            $this->removeUnusedColumns();
        } finally {
            $connection->statement('UNLOCK TABLES');
        }
    }

    /**
     * Refuse to discard any direct order or non-default settlement evidence.
     */
    private function removeUnusedColumns(): void
    {
        $columns = array_intersect(array_keys(self::COLUMNS), Schema::getColumnListing(self::TABLE));
        $payments = Schema::getConnection()->table(self::TABLE)->useWritePdo()->where('pid', 'direct');

        foreach ($columns as $field) {
            if (isset(self::DEFAULTS[$field])) {
                $payments->orWhere($field, '<>', self::DEFAULTS[$field]);
            } else {
                $payments->orWhereNotNull($field);
            }
        }

        if ($payments->exists()) {
            throw new RuntimeException('Direct Collect payment data exists. Rollback refused to preserve order and settlement history.');
        }

        Schema::table(self::TABLE, function (Blueprint $table) use ($columns) {
            if (Schema::hasIndex(self::TABLE, self::STATE_INDEX)) {
                $table->dropIndex(self::STATE_INDEX);
            }

            foreach (self::UNIQUE_KEYS as $key) {
                if (Schema::hasIndex(self::TABLE, $key, 'unique')) {
                    $table->dropUnique($key);
                }
            }

            if ($columns !== []) {
                $table->dropColumn(array_values($columns));
            }
        });
    }
};
