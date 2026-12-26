<?php

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

require getcwd().'/vendor/autoload.php';

$prefix = 'm8_'.bin2hex(random_bytes(4)).'_';
$_SERVER['DB_PREFIX'] = $_ENV['DB_PREFIX'] = $prefix;
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

/**
 * Fail immediately on a database mismatch or a migration regression.
 */
function checkCollectMigration(bool $condition, string $message): void
{
    if (! $condition) {
        throw new RuntimeException($message);
    }
}

$table = 'stapleport_payments';
$db = DB::connection();
$migrator = app('migrator');
$repository = $migrator->getRepository();
checkCollectMigration(
    $app->environment('testing')
    && str_ends_with($db->getDatabaseName(), '_test')
    && $db->getTablePrefix() === $prefix
    && $db === $migrator->resolveConnection(null)
    && $db === $repository->getConnection()
    && $db === Schema::getConnection()
    && config('database.migrations.table') === 'migrations'
    && ! $repository->repositoryExists()
    && ! Schema::hasTable($table),
    'Use a disposable Bagisto database ending in _test with APP_ENV=testing and uncached configuration.'
);

$first = __DIR__.'/../database/migrations/2026_12_19_000001_create_stapleport_payments.php';
$second = __DIR__.'/../database/migrations/2026_12_21_000002_add_direct_collect.php';
$firstName = basename($first, '.php');
$secondName = basename($second, '.php');
$rows = fn () => $db->table($table)->orderBy('order_id')->get()->toArray();
$schema = fn () => [Schema::getColumnListing($table), Schema::getIndexes($table)];
$rollback = fn () => $migrator->rollback([$second], ['step' => 1]);
$assertProtected = function () use ($rollback, $rows, $schema, $repository, $firstName, $secondName) {
    $before = [$rows(), $schema()];

    try {
        $rollback();
        throw new RuntimeException('Rollback unexpectedly succeeded with direct payment data.');
    } catch (RuntimeException $exception) {
        checkCollectMigration(str_contains($exception->getMessage(), 'Rollback refused'), $exception->getMessage());
    }

    checkCollectMigration([$rows(), $schema()] == $before, 'Protected rollback changed a payment or the schema.');
    checkCollectMigration($repository->getRan() === [$firstName, $secondName], 'Protected rollback lost its migration record.');
};

echo $db->getDriverName().' '.$db->getServerVersion().PHP_EOL;

try {
    $repository->createRepository();
    $migrator->run([$first]);
    $legacy = [
        'order_id' => 700008,
        'reference' => 'legacy-reference',
        'trade' => 'legacy-trade',
        'amount' => '19.75',
        'order_currency' => 'USD',
        'order_amount' => '19.75',
        'base_currency' => 'USD',
        'base_amount' => '19.75',
        'channel_currency' => 'USD',
        'rate' => '1.00',
        'rate_date' => '2026-12-18',
        'network' => 'bsc',
        'pid' => '1',
        'origin' => 'legacy',
        'paid_at' => '2026-12-18 12:00:00',
    ];
    $db->table($table)->insert($legacy);
    $original = [$rows(), $schema()];

    $migrator->run([$second]);
    checkCollectMigration(count(Schema::getColumnListing($table)) === 30, 'Missing direct payment columns.');
    checkCollectMigration(Schema::hasIndex($table, ['path'], 'unique'), 'Missing unique path.');
    checkCollectMigration(Schema::hasIndex($table, ['network', 'address'], 'unique'), 'Missing unique address per network.');
    checkCollectMigration(Schema::hasIndex($table, ['state', 'checked_unix']), 'Missing state index.');
    $upgraded = [$rows(), $schema()];

    $rollback();
    checkCollectMigration([$rows(), $schema()] == $original, 'Rollback did not restore the first schema and payment.');
    checkCollectMigration($repository->getRan() === [$firstName], 'Wrong migration removed.');
    $migrator->run([$second]);
    checkCollectMigration([$rows(), $schema()] == $upgraded, 'Second upgrade differs.');
    echo "PASS legacy payment, upgrade, single rollback and re-upgrade\n";

    $repository->delete((object) ['migration' => $secondName]);
    $migrator->run([$second]);
    checkCollectMigration([$rows(), $schema()] == $upgraded, 'Recovery of an unrecorded schema changed data.');
    checkCollectMigration($repository->getRan() === [$firstName, $secondName], 'Missing recovered migration record.');
    echo "PASS previous release rollback with schema still present\n";

    $rollback();
    Schema::table($table, function (Blueprint $blueprint) {
        $blueprint->string('treasury', 42)->nullable();
        $blueprint->string('path', 66)->nullable()->unique();
    });
    $migrator->run([$second]);
    checkCollectMigration(count(Schema::getColumnListing($table)) === 30, 'Partial upgrade left missing columns.');
    checkCollectMigration(Schema::getIndexes($table) === $upgraded[1][1], 'Partial upgrade left incorrect indexes.');
    echo "PASS interrupted upgrade with existing column and unique key\n";

    $db->table($table)->where('order_id', 700008)->update(['received' => '5']);
    $assertProtected();
    $db->table($table)->where('order_id', 700008)->update(['received' => '0']);
    $db->table($table)->insert(array_replace($legacy, [
        'order_id' => 700009,
        'reference' => 'direct-reference',
        'trade' => 'direct-trade',
        'pid' => 'direct',
        'origin' => 'local',
        'paid_at' => null,
    ]));
    $assertProtected();
    $db->table($table)->where('order_id', 700009)->update([
        'address' => '0x'.str_repeat('a', 40),
        'path' => '0x'.str_repeat('b', 64),
        'state' => 'pending',
    ]);
    $before = $rows();
    $repository->delete((object) ['migration' => $secondName]);
    $migrator->run([$second]);
    checkCollectMigration($rows() == $before, 'Recovery changed a direct payment.');
    $assertProtected();
    echo "PASS evidence-only, direct marker and pending direct order protected\n";
} finally {
    if ($db->getTablePrefix() === $prefix && $db === Schema::getConnection()) {
        Schema::dropIfExists($table);
        Schema::dropIfExists('migrations');
    }
}
