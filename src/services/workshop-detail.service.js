// =============================================================================
//  Layer 2 Service: uložení detailu workshopu z Číselníků (ticket #21, issue #205).
//  Jeden požadavek upraví workshop, jeho lektory, místnost i termín v JEDNÉ tx()
//  (ADR-001). Přejmenování propisuje do registrací stejná kaskáda jako běžná úprava.
// =============================================================================

import { tx } from '../db.js';
import { CatalogError, buildRowData } from '../domain/catalog-values.js';
import { requireCatalog, listColumns, listRows } from '../db/repos/catalogs.repo.js';
import { createRow } from '../db/repos/catalog-rows.repo.js';
import { updateRowWithCascade } from './catalog-migration.service.js';
import { invalidateCatalogState } from './catalog-options.service.js';
import { setWorkshopAttachmentsShared } from '../db/repos/lecturer-portal.repo.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

/**
 * Vloží nebo upraví řádek; úprava beze změny hodnot se do DB ani auditu nezapisuje.
 * @returns {{ id: number, cascade: object[] }}
 */
function upsertRow(catalog, id, data, actor) {
  if (!id) return { id: createRow(catalog.id, data, actor).id, cascade: [] };
  const before = listRows(catalog.id).find((r) => r.id === id);
  if (!before) throw new CatalogError(`Záznam #${id} v tabulce „${catalog.name}“ nebyl nalezen.`, 404);
  const { data: next, errors } = buildRowData(listColumns(catalog.id), data, before.data);
  if (!errors.length && JSON.stringify(next) === JSON.stringify(before.data)) return { id, cascade: [] };
  const row = updateRowWithCascade(catalog.id, id, data, actor);
  return { id: row.id, cascade: row.cascade || [] };
}

/** Řádek odkazovaný z detailu: `{ id }` = beze změny, `{ id, data }` = úprava, `{ data }` = nový. */
function saveLinkedRow(catalog, entry, actor) {
  if (!isPlainObject(entry)) throw new CatalogError(`Neplatný záznam pro tabulku „${catalog.name}“.`);
  const id = toId(entry.id);
  if (!id && !isPlainObject(entry.data)) throw new CatalogError(`Nový záznam v tabulce „${catalog.name}“ nemá data.`);
  if (id && !isPlainObject(entry.data)) {
    if (!listRows(catalog.id).some((r) => r.id === id)) throw new CatalogError(`Záznam #${id} v tabulce „${catalog.name}“ nebyl nalezen.`, 404);
    return { id, cascade: [] };
  }
  return upsertRow(catalog, id, entry.data, actor);
}

/**
 * Uloží detail workshopu (workshop + lektoři + místnost + termín) v jedné transakci.
 * @param {number} formId
 * @param {{
 *   workshop: { id?: number, data: object },
 *   lecturers?: Array<{ id?: number, data?: object }>,
 *   room?: { id?: number, data?: object } | null,
 *   term?: { id?: number, block?: number|null, capacity?: unknown } | null,
 *   sharedAttachmentIds?: number[]
 * }} input `sharedAttachmentIds` = přílohy workshopu sdílené s účastníky v Kiosku (#322); bez pole beze změny
 * @param {string} actor
 * @returns {{ formId: number, workshopId: number, termId: number|null, cascade: object[] }}
 */
export function saveWorkshopDetail(formId, input, actor) {
  if (!isPlainObject(input) || !isPlainObject(input.workshop) || !isPlainObject(input.workshop.data)) {
    throw new CatalogError('Chybí údaje workshopu.');
  }
  try {
    return tx(() => {
      const catalogs = Object.fromEntries(['workshops', 'workshop_terms', 'lecturers', 'rooms']
        .map((slug) => [slug, requireCatalog(slug, { formId })]));
      const cascade = [];
      const collect = (r) => { cascade.push(...r.cascade); return r.id; };

      const lecturerIds = (Array.isArray(input.lecturers) ? input.lecturers : [])
        .map((entry) => collect(saveLinkedRow(catalogs.lecturers, entry, actor)));
      const workshopId = collect(upsertRow(catalogs.workshops, toId(input.workshop.id),
        { ...input.workshop.data, lecturers: [...new Set(lecturerIds)] }, actor));
      if (Array.isArray(input.sharedAttachmentIds)) {
        setWorkshopAttachmentsShared({ workshopRowIds: [workshopId], sharedIds: input.sharedAttachmentIds, actor });
      }
      const term = isPlainObject(input.term) ? input.term : {};
      const termId = toId(term.id);
      const blockId = toId(term.block);
      if (!blockId) {
        if (termId) throw new CatalogError('Termín musí mít blok. Termín zrušíte tlačítkem Smazat.');
        if (input.room) throw new CatalogError('Místnost patří k termínu – vyberte nejdřív blok.');
        return { formId, workshopId, termId: null, cascade };
      }
      if (termId) {
        const current = listRows(catalogs.workshop_terms.id).find((r) => r.id === termId);
        if (current && Number(current.data?.workshop) !== workshopId) throw new CatalogError('Termín patří jinému workshopu.', 409);
      }
      const roomId = input.room ? collect(saveLinkedRow(catalogs.rooms, input.room, actor)) : null;
      const savedTermId = collect(upsertRow(catalogs.workshop_terms, termId,
        { block: blockId, workshop: workshopId, room: roomId, capacity: term.capacity ?? null }, actor));
      return { formId, workshopId, termId: savedTermId, cascade };
    });
  } finally {
    invalidateCatalogState(formId);
  }
}
