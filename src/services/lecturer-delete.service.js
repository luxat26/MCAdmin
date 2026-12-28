// =============================================================================
//  Layer 2 Service: smazání lektora i s jeho workshopy v Číselníkách (#327).
//  Workshopy, které lektor vede sám, se smažou i s termíny; ze společných se
//  lektor jen odebere. Vlastní workshop s přihláškami smazání blokuje (409).
//  Vše v JEDNÉ tx() (ADR-001), každý řádek jde do auditu (ADR-002), jen počty (ADR-003).
// =============================================================================

import { tx } from '../db.js';
import { CatalogError } from '../domain/catalog-values.js';
import { findCatalog, requireCatalog, listRows } from '../db/repos/catalogs.repo.js';
import { deleteRow, updateRow } from '../db/repos/catalog-rows.repo.js';
import { getCatalogOccupancy, getProgramRowImpact } from './catalog-options.service.js';

const workshopName = (row) => String(row.data?.name ?? '').trim() || `#${row.id}`;

/**
 * Co způsobí smazání lektora: vlastní workshopy (smažou se, `affected` = počet přihlášek)
 * a společné workshopy (lektor se jen odebere).
 * @param {number|string} catalogId tabulka Lektoři
 * @param {number|string} rowId
 * @param {{ formId?: number }} [options={}]
 * @returns {{ formId: number, ownWorkshops: Array<{ id: number, name: string, affected: number }>, sharedWorkshops: Array<{ id: number, name: string }>, blocked: Array<{ id: number, name: string, affected: number }> }}
 */
export function getLecturerDeletePlan(catalogId, rowId, { formId } = {}) {
  const lecturers = requireCatalog(catalogId, { formId });
  if (lecturers.slug !== 'lecturers') throw new CatalogError('Tabulka není Lektoři.', 400);
  const lecturerId = Number(rowId);
  if (!listRows(lecturers.id).some((r) => r.id === lecturerId)) throw new CatalogError('Záznam nebyl nalezen.', 404);
  const workshops = findCatalog('workshops', { formId: lecturers.formId });
  const ownWorkshops = [];
  const sharedWorkshops = [];
  for (const ws of workshops ? listRows(workshops.id) : []) {
    const ids = Array.isArray(ws.data?.lecturers) ? ws.data.lecturers : [];
    if (!ids.includes(lecturerId)) continue;
    if (ids.some((id) => id !== lecturerId)) {
      sharedWorkshops.push({ id: ws.id, name: workshopName(ws) });
    } else {
      const affected = getProgramRowImpact('workshops', ws.id, lecturers.formId).totalAffected;
      ownWorkshops.push({ id: ws.id, name: workshopName(ws), affected });
    }
  }
  return { formId: lecturers.formId, ownWorkshops, sharedWorkshops, blocked: ownWorkshops.filter((w) => w.affected > 0) };
}

/**
 * Smaže řádek číselníku; u tabulky Lektoři i s workshopy, které lektor vede sám.
 * @param {number|string} catalogId
 * @param {number|string} rowId
 * @param {string} actor
 * @param {{ formId?: number }} [options={}]
 * @returns {{ ok: true, formId?: number, deletedWorkshops?: number }}
 */
export function deleteCatalogRowWithLecturerWorkshops(catalogId, rowId, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    if (catalog.slug === 'workshop_terms') {
      const termId = Number(rowId);
      if (listRows(catalog.id).some((r) => r.id === termId)) {
        const taken = Number(getCatalogOccupancy('workshop_terms', catalog.formId)[termId]) || 0;
        if (taken > 0) {
          throw new CatalogError(`Termín #${termId} už má přihlášky (${taken}) – nelze ho trvale smazat. Můžete ho archivovat.`, 409);
        }
      }
    }
    if (catalog.slug !== 'lecturers') return deleteRow(catalog.id, rowId, actor);
    const plan = getLecturerDeletePlan(catalog.id, rowId);
    if (plan.blocked.length) {
      const list = plan.blocked.map((w) => `„${w.name}“ (${w.affected})`).join(', ');
      throw new CatalogError(`Lektora nelze smazat, na jeho workshopy jsou přihlášení účastníci: ${list}. Nejdřív je přesuňte.`, 409);
    }
    const workshops = findCatalog('workshops', { formId: catalog.formId });
    const terms = findCatalog('workshop_terms', { formId: catalog.formId });
    const lecturerId = Number(rowId);
    for (const ws of plan.sharedWorkshops) {
      const row = listRows(workshops.id).find((r) => r.id === ws.id);
      updateRow(workshops.id, ws.id, { lecturers: row.data.lecturers.filter((id) => id !== lecturerId) }, actor);
    }
    for (const ws of plan.ownWorkshops) {
      for (const term of terms ? listRows(terms.id).filter((t) => Number(t.data?.workshop) === ws.id) : []) {
        deleteRow(terms.id, term.id, actor);
      }
      deleteRow(workshops.id, ws.id, actor);
    }
    deleteRow(catalog.id, lecturerId, actor);
    return { ok: true, formId: catalog.formId, deletedWorkshops: plan.ownWorkshops.length };
  });
}
