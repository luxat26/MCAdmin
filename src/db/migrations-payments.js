// =============================================================================
//  Layer 1 Data: migrace 017_payments – import bankovních výpisů a párování plateb
// =============================================================================

const OLD_STATUS = 'Částečně uhrazeno';
const NEW_STATUS = 'Nedoplatek';

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

/** Nahradí starou volbu stavu platby v per-formulářových přepisech (fields_config.payment_status.options). */
function renameStatusInFormOverrides(db) {
  const rows = db.prepare('SELECT id, fields_config FROM forms').all();
  const update = db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?');
  for (const row of rows) {
    let cfg;
    try { cfg = JSON.parse(row.fields_config || '{}'); } catch { continue; }
    const options = cfg?.payment_status?.options;
    if (!Array.isArray(options) || !options.includes(OLD_STATUS)) continue;
    const mapped = options.map((o) => (o === OLD_STATUS ? NEW_STATUS : o));
    cfg.payment_status.options = mapped.filter((o, i) => mapped.indexOf(o) === i);
    update.run(JSON.stringify(cfg), row.id);
  }
}

/**
 * Vytvoří tabulky plateb, příznak payment_status_auto, právo can_payments a přejmenuje stav.
 * Běží uvnitř tx() z runMigrations(); opakované volání je bezpečné.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migratePayments(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT NOT NULL DEFAULT '', doc_number TEXT NOT NULL DEFAULT '',
      statement_date TEXT NOT NULL DEFAULT '', row_count INTEGER NOT NULL DEFAULT 0, form_id INTEGER,
      created_at TEXT NOT NULL, actor TEXT NOT NULL DEFAULT '', reverted_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, import_id INTEGER NOT NULL, row_number INTEGER NOT NULL DEFAULT 0,
      booking_date TEXT NOT NULL DEFAULT '', doc_number TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
      payer_key TEXT NOT NULL DEFAULT '', amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'CZK',
      fingerprint TEXT NOT NULL UNIQUE, state TEXT NOT NULL DEFAULT 'unmatched',
      method TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payments_payer_key ON payments(payer_key);
    CREATE INDEX IF NOT EXISTS idx_payments_import ON payments(import_id);
    CREATE TABLE IF NOT EXISTS payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, payment_id INTEGER NOT NULL, registration_id INTEGER NOT NULL, amount REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payment_alloc_reg ON payment_allocations(registration_id);
    CREATE INDEX IF NOT EXISTS idx_payment_alloc_payment ON payment_allocations(payment_id);
  `);

  if (!hasColumn(db, 'registrations', 'payment_status_auto')) {
    db.exec('ALTER TABLE registrations ADD COLUMN payment_status_auto INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'users', 'can_payments')) {
    db.exec('ALTER TABLE users ADD COLUMN can_payments INTEGER NOT NULL DEFAULT 0');
  }

  db.prepare('UPDATE registrations SET payment_status = ? WHERE payment_status = ?').run(NEW_STATUS, OLD_STATUS);
  renameStatusInFormOverrides(db);

  const rev = db.prepare("SELECT value FROM kv WHERE key = 'sheets_sync_rev'").get();
  const next = (Number(rev ? JSON.parse(rev.value) : 1) || 1) + 1;
  db.prepare("INSERT INTO kv (key, value) VALUES ('sheets_sync_rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
}
