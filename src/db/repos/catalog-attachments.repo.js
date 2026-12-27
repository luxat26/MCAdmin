// =============================================================================
//  Layer 1 Data Repository: Číselníky – uvolnění příloh, které řádek přestal používat (#354).
//  Obsah souborů je přímo v `catalog_attachments` (žádné soubory na disku), smazání proto
//  běží ve stejné tx() jako změna řádku a při rollbacku se vrátí s ní (ADR-001).
// =============================================================================

import { db, tx, audit } from '../../db.js';

/** Sloupec řádku se seznamem ID jeho příloh. */
const LIST_COLUMN = { lecturers: 'photo_attachment_id', workshops: 'attachment_ids' };

/**
 * ID příloh uvedených v datech řádku číselníku (jedno číslo nebo „1,2,3“).
 * @param {string} slug @param {Record<string, unknown>} [data] @returns {Set<number>}
 */
export function listedAttachmentIds(slug, data) {
  const raw = data?.[LIST_COLUMN[slug]];
  return new Set(String(raw ?? '').split(',').map((p) => Number(p.trim())).filter((n) => Number.isInteger(n) && n > 0));
}

/** Kdo přílohy uvádí: `slug:attachmentId` → ID řádku, napříč ročníky a včetně archivovaných. */
function listAttachmentUsers() {
  const users = new Map();
  const rows = db.prepare("SELECT r.id, r.data, c.slug FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE c.slug IN ('lecturers', 'workshops') ORDER BY r.id").all();
  for (const r of rows) {
    for (const id of listedAttachmentIds(r.slug, JSON.parse(r.data || '{}'))) {
      const key = `${r.slug}:${id}`;
      if (!users.has(key)) users.set(key, r.id);
    }
  }
  return users;
}

/**
 * Smaže přílohy řádků, které je přestaly používat. Volat až po změně řádku: přílohu, kterou
 * uvádí jiný řádek, nesmaže a převede ji na něj. Smazané soubory jdou jedním záznamem do auditu.
 * @param {{ ownerRowIds: number[], attachmentIds?: Iterable<number>|null, actor?: string }} options `attachmentIds` = jen tyto přílohy; bez nich všechny
 * @returns {number} počet smazaných příloh
 */
export function releaseCatalogAttachments({ ownerRowIds, attachmentIds = null, actor = 'Systém' }) {
  const only = attachmentIds === null ? null : new Set(attachmentIds);
  if (!ownerRowIds.length || only?.size === 0) return 0;
  return tx(() => {
    const owned = db.prepare('SELECT id, owner_slug, owner_row_id, filename, size_bytes FROM catalog_attachments WHERE owner_row_id = ? ORDER BY id');
    const released = ownerRowIds.flatMap((id) => owned.all(Number(id))).filter((a) => !only || only.has(a.id));
    if (!released.length) return 0;
    const users = listAttachmentUsers();
    const removed = [];
    for (const a of released) {
      const userRowId = users.get(`${a.owner_slug}:${a.id}`);
      if (userRowId) {
        db.prepare('UPDATE catalog_attachments SET owner_row_id = ? WHERE id = ?').run(userRowId, a.id);
      } else {
        db.prepare('DELETE FROM catalog_attachments WHERE id = ?').run(a.id);
        removed.push({ attachmentId: a.id, ownerSlug: a.owner_slug, ownerRowId: a.owner_row_id, filename: a.filename, sizeBytes: a.size_bytes });
      }
    }
    if (removed.length) {
      audit({
        actor, action: 'catalog_attachment_delete', field: 'catalog_attachments',
        oldValue: JSON.stringify(removed),
        note: `Smazané přílohy: ${removed.map((a) => `„${a.filename}“`).join(', ')}`,
      });
    }
    return removed.length;
  });
}
