// =============================================================================
//  Layer 1 Data Repository: Custom Registration Fields (vlastní pole formuláře)
// =============================================================================

import { db, tx, bumpSheetsSyncRevision } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { nowLocal } from '../../validate.js';
import { syncRegistrationColumns } from '../migrations.js';

/**
 * Vrátí seznam všech vlastních polí definovaných v databázi.
 * @returns {object[]}
 */
export function listCustomFields() {
  return db.prepare('SELECT * FROM custom_fields ORDER BY id ASC').all().map((r) => {
    let options = [];
    try { options = JSON.parse(r.options || '[]'); } catch {}
    return { ...r, required: !!r.required, sensitive: !!r.sensitive, options };
  });
}

/**
 * Vytvoří nové vlastní pole, přidá sloupec do registrations a aktualizuje práva aktivních adminů.
 * @param {object} [opts={}]
 * @param {string} opts.label
 * @param {string} [opts.key]
 * @param {string} [opts.type='text']
 * @param {boolean} [opts.required=false]
 * @param {string} [opts.group='other']
 * @param {string[]|string} [opts.options=[]]
 * @param {string} [opts.placeholder='']
 * @param {string} [opts.formLabel='']
 * @param {boolean} [opts.sensitive=false]
 * @returns {string} Vygenerovaný nebo normalizovaný klíč sloupce
 */
export function createCustomField({
  label,
  key,
  type = 'text',
  required = false,
  group = 'other',
  options = [],
  placeholder = '',
  formLabel = '',
  sensitive = false
} = {}) {
  const cleanLabel = String(label || '').trim().slice(0, 80);
  if (!cleanLabel) throw new Error('Zadejte název otázky/pole.');

  return tx(() => {
    let baseKey = String(key || cleanLabel)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);

    if (!baseKey || !/^[a-z]/.test(baseKey)) baseKey = 'custom_' + (baseKey || 'pole');
    if (!baseKey.startsWith('custom_') && COLUMN_KEYS.includes(baseKey)) {
      baseKey = 'custom_' + baseKey;
    }
    let finalKey = baseKey;
    let suffix = 2;
    while (COLUMN_KEYS.includes(finalKey)) {
      finalKey = `${baseKey}_${suffix++}`;
    }

    const validTypes = ['text', 'textarea', 'select', 'bool', 'number', 'date', 'email', 'tel'];
    const finalType = validTypes.includes(type) ? type : 'text';
    const validGroups = ['personal', 'address', 'event', 'logistics', 'emergency', 'other'];
    const finalGroup = validGroups.includes(group) ? group : 'other';

    const optsArray = Array.isArray(options)
      ? options.map((o) => String(o).trim()).filter(Boolean)
      : String(options || '').split(',').map((o) => o.trim()).filter(Boolean);

    db.prepare(`
      INSERT INTO custom_fields (key, label, type, required, group_name, options, placeholder, form_label, sensitive, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      finalKey,
      cleanLabel,
      finalType,
      required ? 1 : 0,
      finalGroup,
      JSON.stringify(optsArray),
      String(placeholder || '').trim().slice(0, 120),
      String(formLabel || cleanLabel).trim().slice(0, 140),
      sensitive ? 1 : 0,
      nowLocal()
    );

    syncRegistrationColumns(db);

    // Automaticky přidáme nový sloupec i aktivním adminům, kteří mají povolené úpravy/tvorbu
    try {
      const users = db.prepare("SELECT id, columns FROM users WHERE role = 'admin' AND (can_create = 1 OR can_edit = 1)").all();
      for (const u of users) {
        let cols = [];
        try { cols = JSON.parse(u.columns || '[]'); } catch {}
        if (Array.isArray(cols) && !cols.includes(finalKey)) {
          cols.push(finalKey);
          db.prepare('UPDATE users SET columns = ? WHERE id = ?').run(JSON.stringify(cols), u.id);
        }
      }
    } catch {}

    bumpSheetsSyncRevision();
    return finalKey;
  });
}

/**
 * Smaže vlastní pole podle jeho klíče a synchronizuje paměťovou definici polí.
 * @param {string} key
 * @returns {boolean}
 */
export function deleteCustomField(key) {
  return tx(() => {
    const existing = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
    if (!existing) {
      throw new Error('Toto vlastní pole neexistuje (standardní pole nelze smazat, pouze vypnout ve formuláři).');
    }
    db.prepare('DELETE FROM custom_fields WHERE key = ?').run(key);
    syncRegistrationColumns(db);
    bumpSheetsSyncRevision();
    return true;
  });
}
