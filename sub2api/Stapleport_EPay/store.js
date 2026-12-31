import { DatabaseSync } from 'node:sqlite'

export function openStore(cfg) {
  const db = new DatabaseSync(cfg.database)
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS merchant (id INTEGER PRIMARY KEY, identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (
      out_trade_no TEXT PRIMARY KEY, trade_no TEXT UNIQUE NOT NULL, page_id TEXT UNIQUE NOT NULL,
      order_data TEXT NOT NULL, invoice TEXT, state TEXT NOT NULL,
      created INTEGER NOT NULL, paid_at INTEGER, check_at INTEGER,
      notify_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, notified INTEGER NOT NULL DEFAULT 0,
      collect_mode TEXT NOT NULL DEFAULT 'managed',
      collection TEXT NOT NULL DEFAULT 'legacy',
      config_version TEXT NOT NULL DEFAULT 'legacy',
      order_path TEXT, network TEXT, chain_id INTEGER, token TEXT, symbol TEXT,
      decimals INTEGER, treasury TEXT, channel TEXT, baseline TEXT, amount TEXT,
      due TEXT, expires_at INTEGER, verification TEXT NOT NULL DEFAULT 'managed'
    );
    CREATE UNIQUE INDEX IF NOT EXISTS collect_id ON orders(json_extract(invoice, '$.id'));
    CREATE UNIQUE INDEX IF NOT EXISTS wallet ON orders(lower(json_extract(invoice, '$.address')));
    CREATE INDEX IF NOT EXISTS due_check ON orders(check_at);
    CREATE INDEX IF NOT EXISTS due_deadline ON orders(min(json_extract(invoice, '$.expiresAt'), coalesce(json_extract(order_data, '$.collect_until')*1000, 9007199254740991))) WHERE check_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS due_notify ON orders(notify_at);
    CREATE TABLE IF NOT EXISTS channel_seq (id INTEGER PRIMARY KEY CHECK (id = 1), next INTEGER NOT NULL);
    INSERT OR IGNORE INTO channel_seq (id, next) VALUES (1, 1);
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(orders)').all().map(column => column.name))
  for (const [name, definition] of [
    ['retry_guard', 'INTEGER NOT NULL DEFAULT 0'],
    ['collect_mode', "TEXT NOT NULL DEFAULT 'managed'"],
    ['collection', "TEXT NOT NULL DEFAULT 'legacy'"],
    ['config_version', "TEXT NOT NULL DEFAULT 'legacy'"],
    ['order_path', 'TEXT'], ['network', 'TEXT'], ['chain_id', 'INTEGER'], ['token', 'TEXT'],
    ['symbol', 'TEXT'], ['decimals', 'INTEGER'], ['treasury', 'TEXT'], ['channel', 'TEXT'],
    ['baseline', 'TEXT'], ['amount', 'TEXT'], ['due', 'TEXT'], ['expires_at', 'INTEGER'],
    ['verification', "TEXT NOT NULL DEFAULT 'managed'"], ['notified', 'INTEGER NOT NULL DEFAULT 0']
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${definition}`)
  }
  db.exec("UPDATE orders SET notified=1 WHERE state='paid' AND notify_at IS NULL AND attempts>0 AND notified=0")
  for (const [column, field] of [
    ['order_path', '$.path'], ['network', '$.network'], ['chain_id', '$.chainId'], ['token', '$.token'],
    ['symbol', '$.symbol'], ['decimals', '$.decimals'], ['treasury', '$.treasury'],
    ['channel', '$.channel'], ['baseline', '$.baseline'], ['amount', '$.amount'],
    ['due', '$.due'], ['expires_at', '$.expiresAt']
  ]) {
    db.exec(`UPDATE orders SET ${column}=json_extract(invoice, '${field}')
      WHERE ${column} IS NULL AND invoice IS NOT NULL AND json_extract(invoice, '${field}') IS NOT NULL`)
  }
  db.exec(`UPDATE orders SET collect_mode=json_extract(invoice, '$.mode')
    WHERE collect_mode='managed' AND invoice IS NOT NULL AND json_extract(invoice, '$.mode') IN ('managed','direct','gateway')`)
  db.exec(`UPDATE orders SET verification=json_extract(invoice, '$.verification')
    WHERE verification='managed' AND invoice IS NOT NULL AND json_extract(invoice, '$.verification') IN ('direct-rpc','gateway-rpc')`)
  const identityParts = [cfg.network, cfg.pid, cfg.treasury.toLowerCase(), cfg.origin, cfg.notify, cfg.back]
  if (cfg.live && !(cfg.network === 'bsc' && cfg.type === 'usdt')) {
    identityParts.push(cfg.market.chainId, cfg.market.hub, cfg.market.token, cfg.market.decimals, cfg.type)
  }
  if (cfg.mode !== 'epay') identityParts.push(cfg.mode, cfg.price, cfg.quota)
  const identity = JSON.stringify(identityParts)
  db.prepare('INSERT OR IGNORE INTO merchant VALUES (1, ?)').run(identity)
  if (db.prepare('SELECT identity FROM merchant WHERE id=1').get().identity !== identity) {
    db.close()
    throw new Error('Database belongs to a different merchant or environment')
  }
  if (cfg.mode === 'one-api') db.exec('CREATE TABLE IF NOT EXISTS codes(code TEXT PRIMARY KEY, trade TEXT UNIQUE)')
  if (cfg.checkout) db.prepare('INSERT OR IGNORE INTO merchant VALUES (2, ?)').run(cfg.checkout)
  if (db.prepare('SELECT identity FROM merchant WHERE id=2').get()?.identity !== cfg.checkout) {
    db.close()
    throw new Error('Database checkout endpoint mismatch')
  }
  return db
}
