// =============================================================================
//  Layer 1 Data Repository: přepis hodnot registrací pro číselníky (epic #102, PR4).
//  Kaskádové přejmenování a aliasy starých názvů (průvodce migrace odebrán v #169).
//  Funkce zapisují bez vlastní transakce: volající je musí obalit tx().
// =============================================================================

import { db } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { nowLocal } from '../../validate.js';
import { withAliases } from '../../domain/catalog-values.js';
import { cleanRoomName } from '../../domain/catalog-options.js';

function columnOf(fieldKey) {
  if (!COLUMN_KEYS.includes(fieldKey) || !/^[a-z_][a-z0-9_]*$/.test(fieldKey)) throw new Error(`Neznámé pole: ${fieldKey}`);
  return `"${fieldKey}"`;
}

/**
 * Různé neprázdné hodnoty pole v registracích (volitelně omezené na `formId`, ADR-003).
 * @param {string} fieldKey
 * @param {{ formId?: number }} [options={}]
 * @returns {Array<{ value: string, count: number }>}
 */
export function distinctFieldValues(fieldKey, { formId } = {}) {
  const c = columnOf(fieldKey);
  const numFormId = Number(formId);
  if (Number.isInteger(numFormId) && numFormId > 0) {
    return db.prepare(`SELECT ${c} AS v, COUNT(*) AS n FROM registrations WHERE form_id = ? AND ${c} != '' GROUP BY ${c} ORDER BY n DESC`)
      .all(numFormId).map((r) => ({ value: String(r.v), count: Number(r.n) }));
  }
  return db.prepare(`SELECT ${c} AS v, COUNT(*) AS n FROM registrations WHERE ${c} != '' GROUP BY ${c} ORDER BY n DESC`)
    .all().map((r) => ({ value: String(r.v), count: Number(r.n) }));
}

/**
 * Přepíše přesnou hodnotu pole v registracích (volitelně omezené na `formId` a/nebo `onlyIds`).
 * Zpětně kompatibilní: 4. argument může být pole `onlyIds` nebo objekt `{ formId, onlyIds }`.
 * @param {string} fieldKey
 * @param {string} from
 * @param {string} to
 * @param {number[]|{ formId?: number, onlyIds?: number[]|null }|null} [onlyIdsOrOpts=null]
 * @returns {number[]} ID dotčených registrací
 */
export function rewriteFieldValue(fieldKey, from, to, onlyIdsOrOpts = null) {
  const c = columnOf(fieldKey);
  const opts = Array.isArray(onlyIdsOrOpts)
    ? { onlyIds: onlyIdsOrOpts, formId: null }
    : (onlyIdsOrOpts && typeof onlyIdsOrOpts === 'object' ? onlyIdsOrOpts : {});
  const onlyIds = Array.isArray(opts.onlyIds) ? opts.onlyIds : null;
  const numFormId = Number(opts.formId);
  const hasFormId = Number.isInteger(numFormId) && numFormId > 0;

  const matches = `LOWER(TRIM(${c})) = LOWER(TRIM(?))`;
  let ids = hasFormId
    ? db.prepare(`SELECT id FROM registrations WHERE form_id = ? AND ${matches}`).all(numFormId, from).map((r) => Number(r.id))
    : db.prepare(`SELECT id FROM registrations WHERE ${matches}`).all(from).map((r) => Number(r.id));
  if (onlyIds) ids = ids.filter((id) => onlyIds.includes(id));
  const update = db.prepare(`UPDATE registrations SET ${c} = ?, updated_at = ? WHERE id = ?`);
  const now = nowLocal();
  for (const id of ids) update.run(to, now, id);
  return ids;
}

/** Přidá řádku číselníku staré názvy sloupce (aktuální hodnota se mezi aliasy nedostane). */
export function appendRowAliases(rowId, column, oldValues) {
  const r = db.prepare('SELECT data, aliases FROM catalog_rows WHERE id = ?').get(Number(rowId));
  if (!r) return;
  const parse = (t) => { try { return JSON.parse(t); } catch { return {}; } };
  const next = withAliases(parse(r.aliases), column, oldValues, parse(r.data)?.[column]);
  db.prepare('UPDATE catalog_rows SET aliases = ? WHERE id = ?').run(JSON.stringify(next), Number(rowId));
}

/**
 * Kaskádově přepíše `accommodation_bed` při přejmenování pokoje v `rooms_accommodation`.
 * Volat uvnitř tx(). Při zadaném `formId` omezí přepis jen na tento ročník.
 * @returns {number[]} ID dotčených registrací
 */
export function rewriteRoomBedValues(houseName, oldRoomName, newRoomName, { formId, newHouseName = houseName, onlyIds = null } = {}) {
  const house = String(houseName ?? '').trim();
  const newHouse = String(newHouseName ?? '').trim();
  const oldRaw = String(oldRoomName ?? '').trim();
  const oldClean = cleanRoomName(oldRaw);
  const newClean = cleanRoomName(newRoomName);
  if (!house || !oldRaw || !newClean) return [];

  const numFormId = Number(formId);
  const rows = Number.isInteger(numFormId) && numFormId > 0
    ? db.prepare(`
        SELECT id, accommodation_bed
        FROM registrations
        WHERE form_id = ? AND LOWER(accommodation_house) = LOWER(?) AND accommodation_bed != ''
      `).all(numFormId, house)
    : db.prepare(`
        SELECT id, accommodation_bed
        FROM registrations
        WHERE LOWER(accommodation_house) = LOWER(?) AND accommodation_bed != ''
      `).all(house);

  const candidates = [...new Set([oldClean, oldRaw].filter(Boolean))].sort((a, b) => b.length - a.length);
  const update = db.prepare('UPDATE registrations SET accommodation_house = ?, accommodation_bed = ?, updated_at = ? WHERE id = ?');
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
    if (Array.isArray(onlyIds) && !onlyIds.includes(Number(r.id))) continue;
    if (nextBed && (nextBed !== bed || newHouse.toLowerCase() !== house.toLowerCase())) {
      update.run(newHouse || house, nextBed, now, Number(r.id));
      ids.push(Number(r.id));
    }
  }
  return ids;
}

/**
 * Vrátí mapu `{ id, formId }` pro zadaná ID registrací (seskupení podle ročníku).
 * @param {number[]} registrationIds
 * @returns {Array<{ id: number, formId: number }>}
 */
export function listRegistrationFormIds(registrationIds) {
  const ids = [...new Set((registrationIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return [];
  const out = [];
  const chunkSize = 500;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db.prepare(`SELECT id, form_id FROM registrations WHERE id IN (${placeholders})`).all(...chunk);
    for (const r of rows) {
      out.push({ id: Number(r.id), formId: Number(r.form_id) || 1 });
    }
  }
  return out;
}
