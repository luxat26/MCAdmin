// =============================================================================
//  Layer 1 Data Repository: přepis hodnot registrací pro číselníky (epic #102, PR4).
//  Migrace hodnot, kaskádové přejmenování a aliasy starých názvů.
//  Funkce zapisují bez vlastní transakce: volající je musí obalit tx().
// =============================================================================

import { db } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { nowLocal } from '../../validate.js';
import { withAliases } from '../../domain/catalog-migration.js';
import { cleanRoomName } from '../../domain/catalog-options.js';

function columnOf(fieldKey) {
  if (!COLUMN_KEYS.includes(fieldKey) || !/^[a-z_][a-z0-9_]*$/.test(fieldKey)) throw new Error(`Neznámé pole: ${fieldKey}`);
  return `"${fieldKey}"`;
}

/**
 * Různé neprázdné hodnoty pole ve všech registracích (jen počty, ADR-003).
 * @param {string} fieldKey
 * @returns {Array<{ value: string, count: number }>}
 */
export function distinctFieldValues(fieldKey) {
  const c = columnOf(fieldKey);
  return db.prepare(`SELECT ${c} AS v, COUNT(*) AS n FROM registrations WHERE ${c} != '' GROUP BY ${c} ORDER BY n DESC`)
    .all().map((r) => ({ value: String(r.v), count: Number(r.n) }));
}

/**
 * Přepíše přesnou hodnotu pole ve všech registracích (nebo jen v zadaných).
 * @param {number[]} [onlyIds] omezení na tyto registrace
 * @returns {number[]} ID dotčených registrací
 */
export function rewriteFieldValue(fieldKey, from, to, onlyIds = null) {
  const c = columnOf(fieldKey);
  let ids = db.prepare(`SELECT id FROM registrations WHERE ${c} = ?`).all(from).map((r) => Number(r.id));
  if (onlyIds) ids = ids.filter((id) => onlyIds.includes(id));
  const update = db.prepare(`UPDATE registrations SET ${c} = ?, updated_at = ? WHERE id = ?`);
  const now = nowLocal();
  for (const id of ids) update.run(to, now, id);
  return ids;
}

/**
 * Vrátí hodnoty ze snapshotu migrace; registraci upravenou mezitím na jinou hodnotu nechá být.
 * @param {Array<[number, string, string, string]>} changes [id, pole, původní, nová]
 * @returns {number} počet obnovených hodnot
 */
export function restoreFieldValues(changes) {
  let restored = 0;
  const now = nowLocal();
  for (const [id, fieldKey, from, to] of changes || []) {
    const c = columnOf(fieldKey);
    restored += Number(db.prepare(`UPDATE registrations SET ${c} = ?, updated_at = ? WHERE id = ? AND ${c} = ?`).run(from, now, Number(id), to).changes);
  }
  return restored;
}

/** Přidá řádku číselníku staré názvy sloupce (aktuální hodnota se mezi aliasy nedostane). */
export function appendRowAliases(rowId, column, oldValues) {
  const r = db.prepare('SELECT data, aliases FROM catalog_rows WHERE id = ?').get(Number(rowId));
  if (!r) return;
  const parse = (t) => { try { return JSON.parse(t); } catch { return {}; } };
  const next = withAliases(parse(r.aliases), column, oldValues, parse(r.data)?.[column]);
  db.prepare('UPDATE catalog_rows SET aliases = ? WHERE id = ?').run(JSON.stringify(next), Number(rowId));
}

/** Poslední záznam auditu dané akce (ID pro stav migrace). */
export function latestAuditId(action) {
  return Number(db.prepare('SELECT MAX(id) AS id FROM audit_log WHERE action = ?').get(action)?.id || 0);
}

export function getAuditEntry(id) {
  return db.prepare('SELECT * FROM audit_log WHERE id = ?').get(Number(id)) ?? null;
}

export function markAuditReverted(id, actor) {
  db.prepare('UPDATE audit_log SET reverted_at = ?, reverted_by = ? WHERE id = ?').run(nowLocal(), actor, Number(id));
}

/**
 * Šablony e-mailů a Pošty Live, které vkládají hodnotu workshopu ({{ws_block…}}).
 * @returns {Array<{ kind: string, name: string }>}
 */
export function findTemplatesUsingWorkshops() {
  const hits = [];
  const scan = (kind, rows) => {
    for (const row of rows) {
      if (Object.values(row).some((v) => typeof v === 'string' && v.includes('{{ws_block'))) {
        hits.push({ kind, name: String(row.name || row.title || row.key || `#${row.id}`) });
      }
    }
  };
  scan('E-mail', db.prepare('SELECT * FROM email_templates ORDER BY id').all());
  scan('Pošta Live', db.prepare('SELECT * FROM live_mail_templates ORDER BY id').all());
  return hits;
}

/**
 * Různé dvojice (objekt, lůžko) v registracích s počtem výskytů (jen počty, ADR-003).
 * @returns {Array<{ house: string, bed: string, count: number }>}
 */
export function distinctAccommodationBeds() {
  return db.prepare(`
    SELECT accommodation_house AS h, accommodation_bed AS b, COUNT(*) AS n
    FROM registrations
    WHERE accommodation_house != '' AND accommodation_bed != ''
    GROUP BY accommodation_house, accommodation_bed
    ORDER BY n DESC
  `).all().map((r) => ({ house: String(r.h), bed: String(r.b), count: Number(r.n) }));
}

/**
 * Kaskádově přepíše `accommodation_bed` při přejmenování pokoje v `rooms_accommodation`.
 * Volat uvnitř tx().
 * @returns {number[]} ID dotčených registrací
 */
export function rewriteRoomBedValues(houseName, oldRoomName, newRoomName) {
  const house = String(houseName ?? '').trim();
  const oldRaw = String(oldRoomName ?? '').trim();
  const oldClean = cleanRoomName(oldRaw);
  const newClean = cleanRoomName(newRoomName);
  if (!house || !oldRaw || !newClean) return [];

  const rows = db.prepare(`
    SELECT id, accommodation_bed
    FROM registrations
    WHERE LOWER(accommodation_house) = LOWER(?) AND accommodation_bed != ''
  `).all(house);

  const candidates = [...new Set([oldClean, oldRaw].filter(Boolean))].sort((a, b) => b.length - a.length);
  const update = db.prepare('UPDATE registrations SET accommodation_bed = ?, updated_at = ? WHERE id = ?');
  const now = nowLocal();
  const ids = [];

  for (const r of rows) {
    const bed = String(r.accommodation_bed ?? '').trim();
    const bedLower = bed.toLowerCase();
    let nextBed = null;
    for (const prefix of candidates) {
      const pLower = prefix.toLowerCase();
      if (bedLower === pLower) {
        nextBed = newClean;
        break;
      }
      const sep = ' / lůžko ';
      if (bedLower.startsWith(pLower + sep)) {
        const suffix = bed.slice(prefix.length + sep.length);
        nextBed = `${newClean} / Lůžko ${suffix}`;
        break;
      }
    }
    if (nextBed && nextBed !== bed) {
      update.run(nextBed, now, Number(r.id));
      ids.push(Number(r.id));
    }
  }
  return ids;
}
