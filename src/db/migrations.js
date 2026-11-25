import { FIELDS, syncCustomFields } from '../fields.js';
import { nowLocal } from '../validate.js';
import { migrateCatalogs, migrateCatalogAliases } from './migrations-catalogs.js';

/**
 * Synchronizuje vlastní pole z tabulky custom_fields do paměti (FIELDS)
 * a zajistí existenci všech sloupců v tabulce registrations.
 */
export function syncRegistrationColumns(db) {
  const customRows = db.prepare('SELECT * FROM custom_fields ORDER BY id ASC').all();
  syncCustomFields(customRows);
  const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
  for (const f of FIELDS) {
    if (!/^[a-z_][a-z0-9_]*$/.test(f.key)) throw new Error(`Neplatný klíč pole: ${f.key}`);
    if (!regCols.has(f.key)) {
      db.exec(`ALTER TABLE registrations ADD COLUMN "${f.key}" TEXT NOT NULL DEFAULT ''`);
    }
  }
}

export const MIGRATIONS = [
  {
    name: '001_initial_schema',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS registrations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          gdpr_consent TEXT NOT NULL DEFAULT 'Ano'
        );
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL DEFAULT '',
          picture TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL DEFAULT 'admin',          -- admin | superadmin
          status TEXT NOT NULL DEFAULT 'pending',      -- pending | active | disabled
          columns TEXT NOT NULL DEFAULT '[]',          -- JSON pole klíčů sloupců
          can_export INTEGER NOT NULL DEFAULT 0,
          can_edit INTEGER NOT NULL DEFAULT 0,
          can_delete INTEGER NOT NULL DEFAULT 0,
          can_stats INTEGER NOT NULL DEFAULT 0,
          can_email INTEGER NOT NULL DEFAULT 0,
          is_test INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS saved_views (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          config TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          registration_id INTEGER,
          field TEXT,
          old_value TEXT,
          new_value TEXT,
          note TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_audit_reg ON audit_log(registration_id);
        CREATE TABLE IF NOT EXISTS forms (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          sheet_tab TEXT NOT NULL DEFAULT 'Registrace',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_snapshot (
          registration_id INTEGER PRIMARY KEY,
          data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS deleted_registrations (
          id INTEGER PRIMARY KEY,
          deleted_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_issues (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          kind TEXT NOT NULL,
          sheet_row INTEGER,
          registration_id INTEGER,
          field TEXT,
          value TEXT,
          reason TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          resolved INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY,
          value TEXT
        );
        CREATE TABLE IF NOT EXISTS email_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          subject TEXT NOT NULL,
          body TEXT NOT NULL,
          is_system INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS custom_fields (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          label TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'text',
          required INTEGER NOT NULL DEFAULT 0,
          group_name TEXT NOT NULL DEFAULT 'other',
          options TEXT NOT NULL DEFAULT '[]',
          placeholder TEXT NOT NULL DEFAULT '',
          form_label TEXT NOT NULL DEFAULT '',
          sensitive INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);

      // Načtení vlastních polí a migrace sloupců v registrations
      syncRegistrationColumns(db);

      const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
      if (!regCols.has('form_id')) {
        try { db.exec('ALTER TABLE registrations ADD COLUMN form_id INTEGER NOT NULL DEFAULT 1'); } catch {}
      }
      if (!regCols.has('seq_id')) {
        try { db.exec('ALTER TABLE registrations ADD COLUMN seq_id INTEGER NOT NULL DEFAULT 0'); } catch {}
      }

      // Dopočítání seq_id (pořadové číslo v rámci konkrétního formuláře od 1)
      db.exec('UPDATE registrations SET seq_id = id WHERE form_id = 1 AND (seq_id IS NULL OR seq_id <= 0)');
      const otherForms = db.prepare('SELECT DISTINCT form_id FROM registrations WHERE form_id > 1').all();
      for (const { form_id } of otherForms) {
        const rows = db.prepare('SELECT id, seq_id FROM registrations WHERE form_id = ? ORDER BY id ASC').all(form_id);
        const needsRenumber = rows.some((r, idx) => !r.seq_id || r.seq_id <= 0 || (idx === 0 && r.seq_id > 1 && r.seq_id === r.id));
        if (needsRenumber) {
          const up = db.prepare('UPDATE registrations SET seq_id = ? WHERE id = ?');
          rows.forEach((r, idx) => up.run(idx + 1, r.id));
        }
      }

      // Migrace sloupců ve forms (layout_mode, fields_config)
      const formCols = new Set(db.prepare('PRAGMA table_info(forms)').all().map((r) => r.name));
      if (!formCols.has('layout_mode')) {
        try { db.exec("ALTER TABLE forms ADD COLUMN layout_mode TEXT NOT NULL DEFAULT 'single'"); } catch {}
      }
      if (!formCols.has('fields_config')) {
        try { db.exec("ALTER TABLE forms ADD COLUMN fields_config TEXT NOT NULL DEFAULT '{}'"); } catch {}
      }

      // Users oprávnění
      const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
      if (!userCols.has('can_create')) try { db.exec('ALTER TABLE users ADD COLUMN can_create INTEGER NOT NULL DEFAULT 0'); } catch {}
      if (!userCols.has('can_sync')) try { db.exec('ALTER TABLE users ADD COLUMN can_sync INTEGER NOT NULL DEFAULT 0'); } catch {}
      if (!userCols.has('can_backups')) try { db.exec('ALTER TABLE users ADD COLUMN can_backups INTEGER NOT NULL DEFAULT 0'); } catch {}
      if (!userCols.has('can_audit')) try { db.exec('ALTER TABLE users ADD COLUMN can_audit INTEGER NOT NULL DEFAULT 0'); } catch {}
      if (!userCols.has('can_stats')) try { db.exec('ALTER TABLE users ADD COLUMN can_stats INTEGER NOT NULL DEFAULT 0'); } catch {}
      if (!userCols.has('can_email')) try { db.exec('ALTER TABLE users ADD COLUMN can_email INTEGER NOT NULL DEFAULT 0'); } catch {}

      // Audit log - podpora návratu v čase (reverted_at, reverted_by)
      const auditCols = new Set(db.prepare('PRAGMA table_info(audit_log)').all().map((r) => r.name));
      if (!auditCols.has('reverted_at')) try { db.exec('ALTER TABLE audit_log ADD COLUMN reverted_at TEXT'); } catch {}
      if (!auditCols.has('reverted_by')) try { db.exec('ALTER TABLE audit_log ADD COLUMN reverted_by TEXT'); } catch {}

      // Výchozí formulář
      const defForm = db.prepare('SELECT id FROM forms WHERE id = 1').get();
      if (!defForm) {
        db.prepare(`
          INSERT INTO forms (id, slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
          VALUES (1, 'hlavni-2026', 'Mission Camp 2026', 'Oficiální registrace účastníků na akci MC-2026', 'Registrace', 1, 'steps', '{}', ?)
        `).run(nowLocal());
      }

      // Výchozí šablony e-mailů
      const emailTplCount = db.prepare('SELECT count(*) as cnt FROM email_templates').get()?.cnt || 0;
      if (emailTplCount === 0) {
        const now = nowLocal();
        const insTpl = db.prepare(`
          INSERT INTO email_templates (key, name, subject, body, is_system, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `);

        insTpl.run(
          'registration_confirm',
          'Potvrzení registrace + QR platba',
          'Potvrzení registrace na akci MC 2026 – {{first_name}} {{last_name}}',
          `Ahoj {{first_name}},\n\nděkujeme za registraci na akci MC 2026!\nTvá přihláška byla úspěšně přijata a zaevidována pod číslem #{{seq_id}}.\n\nRekapitulace registrace:\n- Jméno a příjmení: {{first_name}} {{last_name}}\n- E-mail: {{email}}\n- Město: {{city}}\n- Typ vstupenky: {{ticket_type}}\n\nPlatební instrukce:\n- Částka k úhradě: {{amount}} Kč\n- Číslo účtu: {{account_number}}\n- Variabilní symbol: {{variable_symbol}}\n- Zpráva pro příjemce: {{first_name}} {{last_name}} - MC2026\n\nPro rychlou platbu v mobilním bankovnictví načtěte přiložený bankovní QR kód:\n{{qr_code}}\n\nTěšíme se na tebe!\nTým organizátorů MC 2026`,
          now, now
        );

        insTpl.run(
          'payment_reminder',
          'Upomínka k platbě přihlášky',
          'Připomenutí platby registrace – {{first_name}} {{last_name}}',
          `Ahoj {{first_name}},\n\nrádi bychom ti připomněli dokončení úhrady registrace na akci MC 2026 (#{{seq_id}}).\n\nPlatební údaje:\n- Částka k úhradě: {{amount}} Kč\n- Číslo účtu: {{account_number}}\n- Variabilní symbol: {{variable_symbol}}\n\nBankovní QR kód pro okamžitou platbu:\n{{qr_code}}\n\nPokud jsi platbu již odeslal/a v posledních 24 hodinách, považuj prosím tuto zprávu za bezpředmětnou.\n\nS pozdravem,\nTým organizátorů MC 2026`,
          now, now
        );

        insTpl.run(
          'custom',
          'Obecná zpráva / Organizační info',
          'Důležité organizační informace k akci MC 2026',
          `Ahoj {{first_name}},\n\nzasíláme ti důležité organizační informace k nadcházející akci MC 2026.\n\n[Zde doplňte text zprávy pro účastníky...]\n\nV případě dotazů se na nás neváhej obrátit.\n\nTěšíme se na tebe!\nTým organizátorů MC 2026`,
          now, now
        );
      }
    }
  },
  {
    name: '002_nfc_kiosk',
    up(db) {
      const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
      if (!regCols.has('nfc_uid')) {
        db.exec("ALTER TABLE registrations ADD COLUMN nfc_uid TEXT NOT NULL DEFAULT ''");
      }
      if (!regCols.has('checked_in_at')) {
        db.exec("ALTER TABLE registrations ADD COLUMN checked_in_at TEXT NOT NULL DEFAULT ''");
      }
      if (!regCols.has('kiosk_message')) {
        db.exec("ALTER TABLE registrations ADD COLUMN kiosk_message TEXT NOT NULL DEFAULT ''");
      }
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_registrations_nfc_uid ON registrations(nfc_uid) WHERE nfc_uid != ''");
    }
  },
  {
    name: '003_service_error_logs',
    up(db) {
      const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
      if (!userCols.has('can_service')) {
        db.exec('ALTER TABLE users ADD COLUMN can_service INTEGER NOT NULL DEFAULT 0');
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS service_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          level TEXT NOT NULL DEFAULT 'error',
          source TEXT NOT NULL DEFAULT 'server',
          method TEXT NOT NULL DEFAULT '',
          path TEXT NOT NULL DEFAULT '',
          status_code INTEGER,
          actor TEXT NOT NULL DEFAULT '',
          message TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_service_logs_ts ON service_logs(ts);
        CREATE INDEX IF NOT EXISTS idx_service_logs_level_source ON service_logs(level, source);
      `);
    }
  },
  {
    name: '004_modular_permissions',
    up(db) {
      const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
      const columns = [
        ['access_admin', 'INTEGER NOT NULL DEFAULT 1'],
        ['access_databases', 'INTEGER NOT NULL DEFAULT 1'],
        ['access_studio', 'INTEGER NOT NULL DEFAULT 1'],
        ['access_kiosk', 'INTEGER NOT NULL DEFAULT 1'],
        ['can_manage_databases', 'INTEGER NOT NULL DEFAULT 0'],
        ['can_manage_studio', 'INTEGER NOT NULL DEFAULT 0'],
        ['can_edit_kiosk', 'INTEGER NOT NULL DEFAULT 0'],
      ];
      for (const [col, def] of columns) {
        if (!userCols.has(col)) {
          db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
        }
      }
    }
  },
  {
    name: '005_kiosk_modes',
    up(db) {
      const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
      if (!regCols.has('tshirt_picked_up_at')) {
        db.exec("ALTER TABLE registrations ADD COLUMN tshirt_picked_up_at TEXT NOT NULL DEFAULT ''");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS kiosk_modes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slug TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          icon TEXT NOT NULL DEFAULT '📌',
          require_paid INTEGER NOT NULL DEFAULT 0,
          check_field TEXT NOT NULL DEFAULT '',
          check_expected TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS kiosk_mode_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mode_id INTEGER NOT NULL REFERENCES kiosk_modes(id) ON DELETE CASCADE,
          registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
          scanned_at TEXT NOT NULL,
          scanned_by TEXT NOT NULL DEFAULT '',
          override_note TEXT NOT NULL DEFAULT '',
          UNIQUE(mode_id, registration_id)
        );
        CREATE INDEX IF NOT EXISTS idx_kiosk_mode_logs_mode ON kiosk_mode_logs(mode_id);
        CREATE INDEX IF NOT EXISTS idx_kiosk_mode_logs_reg ON kiosk_mode_logs(registration_id);
      `);
    }
  },
  {
    name: '006_internal_notes',
    up(db) {
      const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
      if (!regCols.has('internal_note')) {
        db.exec("ALTER TABLE registrations ADD COLUMN internal_note TEXT NOT NULL DEFAULT ''");
      }
    }
  },
  {
    name: '007_email_history',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS email_campaigns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL DEFAULT 'bulk',
          template_key TEXT NOT NULL DEFAULT '',
          template_name TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          actor TEXT NOT NULL DEFAULT '',
          recipient_count INTEGER NOT NULL DEFAULT 0,
          sent_count INTEGER NOT NULL DEFAULT 0,
          failed_count INTEGER NOT NULL DEFAULT 0,
          simulated INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS email_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
          registration_id INTEGER,
          recipient_email TEXT NOT NULL DEFAULT '',
          recipient_name TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          template_key TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'sent',
          error TEXT NOT NULL DEFAULT '',
          simulated INTEGER NOT NULL DEFAULT 0,
          sent_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_email_logs_campaign ON email_logs(campaign_id);
        CREATE INDEX IF NOT EXISTS idx_email_logs_reg ON email_logs(registration_id);
        CREATE INDEX IF NOT EXISTS idx_email_logs_tpl ON email_logs(template_key);
      `);
    }
  },
  {
    name: '008_live_mail',
    up(db) {
      const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
      if (!userCols.has('can_live_mail')) {
        db.exec('ALTER TABLE users ADD COLUMN can_live_mail INTEGER NOT NULL DEFAULT 0');
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS live_mail_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          subject TEXT NOT NULL,
          body TEXT NOT NULL,
          is_system INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS live_mail_campaigns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL DEFAULT 'bulk',
          template_key TEXT NOT NULL DEFAULT '',
          template_name TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          actor TEXT NOT NULL DEFAULT '',
          recipient_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS live_mail_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          campaign_id INTEGER NOT NULL REFERENCES live_mail_campaigns(id) ON DELETE CASCADE,
          registration_id INTEGER,
          recipient_name TEXT NOT NULL DEFAULT '',
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          template_key TEXT NOT NULL DEFAULT '',
          sent_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_live_mail_messages_campaign ON live_mail_messages(campaign_id);
        CREATE INDEX IF NOT EXISTS idx_live_mail_messages_reg ON live_mail_messages(registration_id);
        CREATE INDEX IF NOT EXISTS idx_live_mail_messages_tpl ON live_mail_messages(template_key);
      `);

      const now = nowLocal();
      const tplCount = db.prepare('SELECT COUNT(*) AS cnt FROM live_mail_templates').get()?.cnt || 0;
      if (tplCount === 0) {
        const insTpl = db.prepare(`
          INSERT INTO live_mail_templates (key, name, subject, body, is_system, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)
        `);
        insTpl.run(
          'general_info',
          'Obecná zpráva / Info',
          'Informace od organizátorů MC 2026',
          'Ahoj {{first_name}},\n\nmáme pro tebe důležitou zprávu z akce MC 2026.\n\n[Doplňte text zprávy...]\n\nTým organizátorů MC 2026',
          now,
          now
        );
        insTpl.run(
          'program_change',
          'Změna programu / Workshop',
          'Aktuální změna programu',
          'Ahoj {{first_name}},\n\nupozorňujeme na změnu v programu (tvoje skupina workshopů: {{workshop_group}}).\n\n[Doplňte podrobnosti o čase a místě...]',
          now,
          now
        );
        insTpl.run(
          'accommodation_info',
          'Info k ubytování / Pokoj',
          'Informace k tvému ubytování',
          'Ahoj {{first_name}},\n\ntvé aktuální ubytování je:\n- Objekt: {{accommodation_house}}\n- Pokoj / lůžko: {{accommodation_bed}}\n\nV případě dotazů se zastav na recepci.',
          now,
          now
        );
      }

      const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
      if (regCols.has('kiosk_message')) {
        const legacyRows = db.prepare(`
          SELECT id, seq_id, first_name, last_name, kiosk_message, updated_at
          FROM registrations
          WHERE trim(kiosk_message) != ''
            AND id NOT IN (
              SELECT DISTINCT registration_id FROM live_mail_messages WHERE registration_id IS NOT NULL
            )
          ORDER BY id ASC
        `).all();

        const insCamp = db.prepare(`
          INSERT INTO live_mail_campaigns (kind, template_key, template_name, subject, body, actor, recipient_count, created_at)
          VALUES ('kiosk_single', '', '', ?, ?, 'Migrace', 1, ?)
        `);
        const insMsg = db.prepare(`
          INSERT INTO live_mail_messages (campaign_id, registration_id, recipient_name, subject, body, template_key, sent_at)
          VALUES (?, ?, ?, ?, ?, '', ?)
        `);

        for (const r of legacyRows) {
          const bodyText = String(r.kiosk_message || '').trim();
          if (!bodyText) continue;
          const subjText = 'Osobní vzkaz od organizátorů';
          const sentAt = r.updated_at || now;
          const recName = `${r.first_name || ''} ${r.last_name || ''}`.trim() || `#${r.seq_id || r.id}`;
          const campRes = insCamp.run(subjText, bodyText, sentAt);
          insMsg.run(Number(campRes.lastInsertRowid), r.id, recName, subjText, bodyText, sentAt);
        }
      }
    }
  },
  {
    name: '009_feedback_tickets',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS feedback_tickets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER,
          author_email TEXT NOT NULL DEFAULT '',
          author_name TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'idea',
          subject TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          context_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'new',
          admin_note TEXT NOT NULL DEFAULT '',
          resolved_by TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_feedback_tickets_status_created ON feedback_tickets(status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_feedback_tickets_author_email ON feedback_tickets(author_email, created_at DESC);
      `);
    }
  },
  {
    name: '010_live_mail_read_receipts',
    up(db) {
      const msgCols = new Set(db.prepare('PRAGMA table_info(live_mail_messages)').all().map((c) => c.name));
      if (!msgCols.has('read_at')) {
        db.exec("ALTER TABLE live_mail_messages ADD COLUMN read_at TEXT NOT NULL DEFAULT ''");
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_live_mail_messages_reg_read ON live_mail_messages(registration_id, read_at)');
    }
  },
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
  }
];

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
 */
export function getAppliedMigrations(db) {
  ensureMigrationsTable(db);
  return db.prepare('SELECT id, name, applied_at FROM schema_migrations ORDER BY id ASC').all();
}

/**
 * Spustí všechny dosud neaplikované migrace atomicky uvnitř transakčního helperu tx().
 * Opakované volání je plně idempotentní (bezpečný no-op pro již aplikované migrace).
 */
export function runMigrations(db, tx, migrations = MIGRATIONS) {
  if (typeof tx !== 'function') {
    throw new Error('runMigrations vyžaduje platný transakční helper tx(fn).');
  }

  const newlyApplied = [];
  tx(() => {
    ensureMigrationsTable(db);
    const appliedSet = new Set(
      db.prepare('SELECT name FROM schema_migrations ORDER BY id ASC').all().map((r) => r.name)
    );
    const insertStmt = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');

    for (const migration of migrations) {
      if (appliedSet.has(migration.name)) continue;
      tx(() => {
        migration.up(db);
        const appliedAt = nowLocal();
        insertStmt.run(migration.name, appliedAt);
        newlyApplied.push({ name: migration.name, applied_at: appliedAt });
      });
    }
  });

  return newlyApplied;
}
