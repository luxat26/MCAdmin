// =============================================================================
//  Layer 1 Data: Registr a spouštěč databázových migrací
// =============================================================================

import { nowLocal } from '../validate.js';
import { MIGRATIONS_V1, syncRegistrationColumns } from './migrations-v1.js';
import { migrateCatalogs, migrateCatalogAliases, migrateCatalogsPerForm, migrateLockDefaultCatalogColumns, migratePricingCatalog, migrateSharedRoomColumn } from './migrations-catalogs.js';
import { migrateLecturerEquipmentOptions, migrateLecturerPortal, migrateLecturerStayPlan, migrateLecturerTokensAndStayCols, seedLecturerPortalSchema, seedLecturerReminderTemplates, seedLecturerAutoEmailTemplates, stripLecturerPortalHelp } from './migrations-lecturer.js';
import { migratePayments, seedPaymentTemplates } from './migrations-payments.js';
import { WEEKDAYS } from '../domain/edition-days.js';

export { syncRegistrationColumns };

export const MIGRATIONS = [
  ...MIGRATIONS_V1,
  {
    name: '011_catalogs',
    up: migrateCatalogs
  },
  {
    name: '012_catalog_aliases',
    up: migrateCatalogAliases
  },
  {
    // Podmíněná logika formuláře (issue #121): JSON pole pravidel, viz src/domain/form-rules.js
    name: '013_form_rules',
    up(db) {
      const formCols = new Set(db.prepare('PRAGMA table_info(forms)').all().map((c) => c.name));
      if (!formCols.has('rules')) {
        db.exec("ALTER TABLE forms ADD COLUMN rules TEXT NOT NULL DEFAULT '[]'");
      }
    }
  },
  {
    // Napojení vlastních polí na vlastní číselníky (issue #148)
    name: '014_custom_field_catalog_source',
    up(db) {
      const cols = new Set(db.prepare('PRAGMA table_info(custom_fields)').all().map((c) => c.name));
      if (!cols.has('catalog_source')) {
        db.exec("ALTER TABLE custom_fields ADD COLUMN catalog_source TEXT NOT NULL DEFAULT ''");
      }
    }
  },
  {
    // Lektorský portál: účty lektorů, přílohy a systémové sloupce (issue #141)
    name: '015_lecturer_portal',
    up: migrateLecturerPortal
  },
  {
    // Upravitelné schéma lektorského portálu v kv (issue #171)
    name: '016_lecturer_portal_schema',
    up: seedLecturerPortalSchema
  },
  {
    // Import bankovních výpisů a párování plateb (issue #189)
    name: '017_payments',
    up: migratePayments
  },
  {
    // Systémové šablony plateb (issue #191)
    name: '018_payment_templates',
    up: seedPaymentTemplates
  },
  {
    // Číselníky, účty lektorů a schéma portálu vázané na konkrétní ročník (forms.id, ADR-010)
    name: '019_catalogs_per_form',
    foreignKeysOff: true,
    up: migrateCatalogsPerForm
  },
  {
    // Data akce u ročníku a všech 7 dnů ve sloupci Den Časových bloků (issue #198)
    name: '020_edition_dates',
    up(db) {
      const formCols = new Set(db.prepare('PRAGMA table_info(forms)').all().map((c) => c.name));
      if (!formCols.has('event_start')) db.exec("ALTER TABLE forms ADD COLUMN event_start TEXT NOT NULL DEFAULT ''");
      if (!formCols.has('event_end')) db.exec("ALTER TABLE forms ADD COLUMN event_end TEXT NOT NULL DEFAULT ''");
      const dayColumns = db.prepare(`
        SELECT cc.id, cc.options FROM catalog_columns cc JOIN catalogs c ON c.id = cc.catalog_id
        WHERE c.slug = 'blocks' AND cc.key = 'day' AND cc.type = 'select'
      `).all();
      for (const col of dayColumns) {
        let current = [];
        try { current = JSON.parse(col.options || '[]'); } catch {}
        const extra = (Array.isArray(current) ? current : []).filter((o) => !WEEKDAYS.includes(o));
        db.prepare('UPDATE catalog_columns SET options = ? WHERE id = ?').run(JSON.stringify([...WEEKDAYS, ...extra]), col.id);
      }
    }
  },
  {
    // Výdej jídla na kiosku po dni a jídle S/O/V (issue #224)
    name: '021_kiosk_meal_logs',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS kiosk_meal_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
          meal_day TEXT NOT NULL,
          meal_type TEXT NOT NULL CHECK (meal_type IN ('S', 'O', 'V')),
          scanned_at TEXT NOT NULL,
          scanned_by TEXT NOT NULL DEFAULT '',
          override_note TEXT NOT NULL DEFAULT '',
          UNIQUE(registration_id, meal_day, meal_type)
        );
        CREATE INDEX IF NOT EXISTS idx_kiosk_meal_logs_meal ON kiosk_meal_logs(meal_day, meal_type);
      `);
    }
  },
  {
    // Vlastní Google tabulka pro každý ročník (issue #230); '' = ročník se nesyncuje (kromě #1 → GOOGLE_SHEET_ID)
    name: '022_form_spreadsheet',
    up(db) {
      const formCols = new Set(db.prepare('PRAGMA table_info(forms)').all().map((c) => c.name));
      if (!formCols.has('sheet_spreadsheet_id')) db.exec("ALTER TABLE forms ADD COLUMN sheet_spreadsheet_id TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    // Ticket #26: vysvětlující nápovědy lektorského portálu pryč, organizátoři si je doplní ve Studiu.
    name: '023_lecturer_portal_no_help',
    up: stripLecturerPortalHelp
  },
  {
    // Ceník podle ročníku a příplatek speciální stravy (issue #243)
    name: '024_pricing_catalog',
    up: migratePricingCatalog
  },
  {
    // Lektor: celý MC / na otočku, ubytování a výběr jídel (issue #277)
    name: '025_lecturer_stay_plan',
    up: migrateLecturerStayPlan
  },
  {
    // Šablony upomínky k registraci pro lektory „Celý MC“ (issue #280)
    name: '026_lecturer_register_reminder',
    up: seedLecturerReminderTemplates
  },
  {
    // Upravitelné automatické e-maily lektorům (issue #297)
    name: '027_lecturer_auto_email_templates',
    up: seedLecturerAutoEmailTemplates
  },
  {
    // Lookup tokeny lektorského portálu bez rotace a oprava sloupců pobytu/jídel (#316)
    name: '028_lecturer_portal_tokens_and_stay_cols',
    up: migrateLecturerTokensAndStayCols
  },
  {
    // Výchozí zaškrtávací možnost „Projektor“ u pole Technika & vybavení (#325)
    name: '029_lecturer_equipment_options',
    up: migrateLecturerEquipmentOptions
  },
  {
    // Materiály lektorů pro účastníky v Kiosku: sdílení po jednotlivých souborech, výchozí = nesdílet (#322)
    name: '030_attachment_participant_share',
    up(db) {
      const cols = new Set(db.prepare('PRAGMA table_info(catalog_attachments)').all().map((c) => c.name));
      if (!cols.has('shared_with_participants')) {
        db.exec('ALTER TABLE catalog_attachments ADD COLUMN shared_with_participants INTEGER NOT NULL DEFAULT 0');
      }
    }
  },
  {
    // Číselníky: všechny výchozí sloupce systémových tabulek zamčené (#327)
    name: '031_lock_default_catalog_columns',
    up: migrateLockDefaultCatalogColumns
  },
  {
    // Tiskárna (#335): samostatné právo Tisk, po nasazení ho nemá nikdo kromě superadmina
    name: '032_user_can_print',
    up(db) {
      const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      if (!cols.has('can_print')) db.exec('ALTER TABLE users ADD COLUMN can_print INTEGER NOT NULL DEFAULT 0');
    }
  },
  {
    // Pokoje: společná místnost s kapacitou bez výběru lůžka (#477)
    name: '033_shared_room_column',
    up: migrateSharedRoomColumn
  }
];

/**
 * UNIQUE (form_id, seq_id) pro registrace (#266). Vytvoří se jen nad čistými daty – existující
 * duplicity se automaticky nepřečíslovávají (seq_id je součástí variabilního symbolu), jen se vrátí.
 * Idempotentní, volá se při každém startu.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ created: boolean, duplicates: Array<{ form_id: number, seq_id: number, n: number }> }}
 */
export function ensureUniqueSeqIndex(db) {
  const duplicates = db.prepare(`
    SELECT form_id, seq_id, COUNT(*) AS n FROM registrations
    WHERE seq_id > 0 GROUP BY form_id, seq_id HAVING COUNT(*) > 1 ORDER BY form_id, seq_id
  `).all().map((r) => ({ ...r }));
  if (duplicates.length) return { created: false, duplicates };
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_registrations_form_seq ON registrations (form_id, seq_id) WHERE seq_id > 0');
  return { created: true, duplicates };
}

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL
    );
  `);
}

/**
 * Vrátí seznam již aplikovaných migrací seřazených podle ID.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object[]}
 */
export function getAppliedMigrations(db) {
  ensureMigrationsTable(db);
  return db.prepare('SELECT id, name, applied_at FROM schema_migrations ORDER BY id ASC').all();
}

/**
 * Spustí všechny dosud neaplikované migrace atomicky uvnitř transakčního helperu tx()
 * (migrace s `foreignKeysOff: true` běží přes `txFkOff`, ADR-010).
 * Opakované volání je plně idempotentní (bezpečný no-op pro již aplikované migrace).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(fn: () => any) => any} tx
 * @param {Array<{ name: string, foreignKeysOff?: boolean, up: (db: import('node:sqlite').DatabaseSync) => void }>} [migrations=MIGRATIONS]
 * @param {((fn: () => any, targetDb?: import('node:sqlite').DatabaseSync) => any) | null} [txFkOff=null]
 * @returns {Array<{ name: string, applied_at: string }>}
 */
export function runMigrations(db, tx, migrations = MIGRATIONS, txFkOff = null) {
  if (typeof tx !== 'function') {
    throw new Error('runMigrations vyžaduje platný transakční helper tx(fn).');
  }

  const newlyApplied = [];
  tx(() => {
    ensureMigrationsTable(db);
  });
  const appliedSet = new Set(
    db.prepare('SELECT name FROM schema_migrations ORDER BY id ASC').all().map((r) => r.name)
  );

  for (const migration of migrations) {
    if (appliedSet.has(migration.name)) continue;
    if (migration.foreignKeysOff && typeof txFkOff === 'function') {
      txFkOff(() => {
        migration.up(db);
        const appliedAt = nowLocal();
        db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(migration.name, appliedAt);
        newlyApplied.push({ name: migration.name, applied_at: appliedAt });
      }, db);
    } else if (migration.foreignKeysOff) {
      const prevFk = db.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1;
      if (prevFk) db.exec('PRAGMA foreign_keys = OFF');
      try {
        tx(() => {
          migration.up(db);
          const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
          if (fkErrors.length) {
            throw new Error(`Porušení cizích klíčů po migraci: ${JSON.stringify(fkErrors.slice(0, 3))}`);
          }
          const appliedAt = nowLocal();
          db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(migration.name, appliedAt);
          newlyApplied.push({ name: migration.name, applied_at: appliedAt });
        });
      } finally {
        if (prevFk) {
          try { db.exec('PRAGMA foreign_keys = ON'); } catch {}
        }
      }
    } else {
      tx(() => {
        migration.up(db);
        const appliedAt = nowLocal();
        db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(migration.name, appliedAt);
        newlyApplied.push({ name: migration.name, applied_at: appliedAt });
      });
    }
    appliedSet.add(migration.name);
  }

  return newlyApplied;
}
