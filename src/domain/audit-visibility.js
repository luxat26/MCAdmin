// =============================================================================
//  Layer 0 Domain: Audit log visibility by column permissions (ADR-003)
// =============================================================================

import { COLUMN_BY_KEY } from '../fields.js';

const MASK = '•••';
// Vždy viditelné klíče řádku registrace (stejně jako v projectRegistrations).
const ALWAYS_VISIBLE_KEYS = ['id', 'seq_id', 'form_id', 'internal_note'];

const narrowSnapshot = (json, allowed) => {
  let rec;
  try {
    rec = JSON.parse(json);
  } catch {
    return null;
  }
  if (!rec || typeof rec !== 'object') return null;
  return JSON.stringify(Object.fromEntries(Object.entries(rec).filter(([k]) => allowed.has(k))));
};

const maskNote = (note, values) => {
  let out = note;
  for (const v of values) {
    if (out && v) out = out.split(v).join(MASK);
  }
  return out;
};

/**
 * Skryje hodnoty sloupců registrace, které uživatel nesmí vidět (ADR-003).
 * Superadmin dostane řádky beze změny. Pole mimo sloupce registrace
 * (číselníky, kiosk režimy, interní poznámka) zůstávají čitelná.
 * @param {object[]} rows řádky audit_log
 * @param {{ superadmin?: boolean, columns?: string[] }} perms
 * @returns {object[]}
 */
export function maskAuditRows(rows, perms) {
  if (perms?.superadmin) return rows;
  const allowed = new Set([...ALWAYS_VISIBLE_KEYS, ...(perms?.columns || [])]);
  return rows.map((row) => {
    if (row.action === 'delete' && row.registration_id != null && row.old_value) {
      return { ...row, old_value: narrowSnapshot(row.old_value, allowed) };
    }
    if (row.registration_id == null || !row.field) return row;
    if (allowed.has(row.field) || !COLUMN_BY_KEY[row.field]) return row;
    return {
      ...row,
      old_value: row.old_value == null ? null : MASK,
      new_value: row.new_value == null ? null : MASK,
      note: maskNote(row.note, [row.old_value, row.new_value]),
    };
  });
}
