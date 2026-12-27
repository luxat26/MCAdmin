// =============================================================================
//  Layer 2 Service: Rozvrh workshopů v Číselníkách (issue #317).
//  Čtení: programová data pro mapu „kdy kdo může“ (bloky, workshopy, lektoři,
//  termíny s počty přihlášek) – žádné údaje účastníků (ADR-003).
//  Zápis: koncept rozvrhu v JEDNÉ tx() (ADR-001) – nové, přesunuté a zrušené termíny.
// =============================================================================

import { tx } from '../db.js';
import { CatalogError } from '../domain/catalog-values.js';
import { eventDays } from '../domain/edition-days.js';
import { findCatalog, requireCatalog, listRows } from '../db/repos/catalogs.repo.js';
import { createRow, updateRow, setRowArchived, deleteRow, getRowUsage } from '../db/repos/catalog-rows.repo.js';
import { findFormById } from '../db/repos/forms.repo.js';
import { findLecturerPortalSchema } from '../db/repos/lecturer-portal-schema.repo.js';
import { getCatalogOccupancy, invalidateCatalogState } from './catalog-options.service.js';

const MAX_CHANGES = 500;
const text = (v) => String(v ?? '').trim();
const toId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const rowsOf = (slug, formId) => {
  const catalog = findCatalog(slug, { formId });
  return catalog ? listRows(catalog.id) : [];
};
const active = (rows) => rows.filter((r) => !r.archived);

/** Možnosti preferovaných časů z lektorského portálu ročníku (stejné jako v editoru workshopu). */
function portalSlotOptions(formId) {
  const slots = findLecturerPortalSchema(formId).fields.find((f) => f.entity === 'workshop' && f.key === 'preferred_slots');
  return (slots?.options || []).map((o) => ({ value: o.value, label: o.label?.cs || o.value, labelEn: o.label?.en || '' }));
}

/**
 * Data mapy rozvrhu pro ročník: aktivní bloky a workshopy, lektoři (jméno a pobyt),
 * aktivní termíny s počtem přihlášek, počet místností, možnosti časů a dny akce.
 * @param {number} formId
 */
export function getWorkshopPlanData(formId) {
  const form = findFormById(formId);
  if (!form) throw new CatalogError('Formulář nenalezen.', 404);
  const occupancy = getCatalogOccupancy('workshop_terms', formId);
  return {
    formId,
    blocks: active(rowsOf('blocks', formId)).map((r) => ({ id: r.id, code: text(r.data.code), day: text(r.data.day), part: text(r.data.part), time: text(r.data.time) })),
    workshops: active(rowsOf('workshops', formId)).map((r) => ({
      id: r.id, name: text(r.data.name), lecturers: Array.isArray(r.data.lecturers) ? r.data.lecturers.map(Number) : [], preferredSlots: text(r.data.preferred_slots),
    })),
    lecturers: rowsOf('lecturers', formId).map((r) => ({ id: r.id, name: text(r.data.name), stayType: text(r.data.stay_type), stayDuration: text(r.data.stay_duration) })),
    terms: active(rowsOf('workshop_terms', formId)).map((r) => ({ id: r.id, blockId: toId(r.data.block), workshopId: toId(r.data.workshop), taken: Number(occupancy[r.id]) || 0 })),
    roomCount: active(rowsOf('rooms', formId)).length,
    slotOptions: portalSlotOptions(formId),
    days: eventDays(form.event_start, form.event_end),
  };
}

function readChanges(input) {
  const add = Array.isArray(input?.add) ? input.add : [];
  const remove = Array.isArray(input?.remove) ? input.remove : [];
  if (!add.length && !remove.length) throw new CatalogError('Rozvrh neobsahuje žádné změny.');
  if (add.length + remove.length > MAX_CHANGES) throw new CatalogError('Příliš mnoho změn najednou.');
  const added = new Map(); // stejný workshop ve stejném bloku jen jednou
  for (const a of add) {
    const workshopId = toId(a?.workshopId);
    const blockId = toId(a?.blockId);
    if (!workshopId || !blockId) throw new CatalogError('Neplatný nový termín (workshop / blok).');
    added.set(`${workshopId}:${blockId}`, { workshopId, blockId });
  }
  return {
    add: [...added.values()],
    remove: [...new Set(remove.map((id) => {
      if (!toId(id)) throw new CatalogError('Neplatné ID termínu.');
      return toId(id);
    }))],
  };
}

/**
 * Uloží koncept rozvrhu v jedné transakci. Odebrání + přidání téhož workshopu = přesun termínu
 * (kapacita zůstane, místnost jen když je v novém bloku volná) a nahradí archivovaný termín téhož workshopu
 * v cílovém bloku. Bez přesunu, nebo když na archivovaný termín odkazuje jiná tabulka (smazat nejde), se archivovaný
 * termín obnoví se svou kapacitou; místnost si ponechá, jen když je volná.
 * Termín s přihláškami nejde měnit (409).
 * @param {number} formId
 * @param {{ add?: Array<{ workshopId: number, blockId: number }>, remove?: number[] }} input
 * @param {string} actor
 * @returns {{ formId: number, added: number, moved: number, removed: number }}
 */
export function saveWorkshopPlan(formId, input, actor) {
  const changes = readChanges(input);
  const saved = tx(() => {
    const terms = requireCatalog('workshop_terms', { formId });
    const activeIds = (slug) => new Set(active(listRows(requireCatalog(slug, { formId }).id)).map((r) => r.id));
    const workshops = activeIds('workshops');
    const blocks = activeIds('blocks');
    const termRows = listRows(terms.id);
    const occupancy = getCatalogOccupancy('workshop_terms', formId);

    const freed = changes.remove.map((id) => {
      const row = termRows.find((r) => r.id === id && !r.archived);
      if (!row) throw new CatalogError(`Termín #${id} nebyl nalezen.`, 404);
      const taken = Number(occupancy[id]) || 0;
      if (taken > 0) throw new CatalogError(`Termín #${id} už má přihlášky (${taken}) – nejde ho přesunout ani zrušit.`, 409);
      return row;
    });
    // Termíny, které tento koncept ruší (zbývají ve `freed`), místnost v cílovém bloku nedrží.
    const roomTaken = (row, blockId) => Boolean(row.data.room) && listRows(terms.id).some((r) => !r.archived && r.id !== row.id
      && !freed.some((f) => f.id === r.id) && Number(r.data.block) === blockId && Number(r.data.room) === Number(row.data.room));
    const archivedTerm = ({ workshopId, blockId }) => termRows.find((r) => r.archived && Number(r.data.workshop) === workshopId && Number(r.data.block) === blockId);
    const result = { formId, added: 0, moved: 0, removed: 0 };
    // Bloky s archivovaným termínem až nakonec: rušený termín se přednostně přesune tam, kde žádný není.
    const additions = changes.add.map((a) => ({ ...a, archived: archivedTerm(a) })).sort((a, b) => Boolean(a.archived) - Boolean(b.archived));
    for (const { workshopId, blockId, archived } of additions) {
      if (!workshops.has(workshopId)) throw new CatalogError(`Workshop #${workshopId} nebyl nalezen.`, 404);
      if (!blocks.has(blockId)) throw new CatalogError(`Časový blok #${blockId} nebyl nalezen.`, 404);
      const isLinked = archived && getRowUsage(terms.id, archived.id).length > 0;
      const reuse = isLinked ? -1 : freed.findIndex((r) => Number(r.data.workshop) === workshopId);
      if (reuse >= 0) {
        const [row] = freed.splice(reuse, 1);
        if (archived) deleteRow(terms.id, archived.id, actor); // workshop smí mít v bloku jen jeden řádek
        updateRow(terms.id, row.id, { block: blockId, ...(roomTaken(row, blockId) ? { room: null } : {}) }, actor);
        result.moved++;
      } else if (archived) {
        if (roomTaken(archived, blockId)) updateRow(terms.id, archived.id, { room: null }, actor);
        setRowArchived(terms.id, archived.id, false, actor, { ignoreRoomConflictIds: freed.map((f) => f.id) });
        result.added++;
      } else {
        createRow(terms.id, { block: blockId, workshop: workshopId, room: null, capacity: null }, actor);
        result.added++;
      }
    }
    for (const row of freed) {
      deleteRow(terms.id, row.id, actor);
      result.removed++;
    }
    return result;
  });
  invalidateCatalogState(formId);
  return saved;
}
