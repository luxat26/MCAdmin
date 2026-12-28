// =============================================================================
//  Layer 2 Service: kaskáda přejmenování a Time-Travel pro číselníky (epic #102, PR4).
//  - Přejmenování položky číselníku přepíše registrace v tx() (`catalog_cascade`)
//    a starý název uloží jako alias (vždy jen v rámci daného ročníku `formId`).
//  - Time-Travel: po vrácení auditu se staré názvy přeloží na aktuální per `form_id`.
//  Jednorázový průvodce „Migrace hodnot“ byl odebrán (issue #169).
// =============================================================================

import { tx, audit, getForm, revertAuditAction, rollbackAuditTo } from '../db.js';
import { FIELDS, buildEffectiveField } from '../fields.js';
import { CatalogError } from '../domain/catalog-values.js';
import { findCatalog, requireCatalog, listRows } from '../db/repos/catalogs.repo.js';
import { updateRow } from '../db/repos/catalog-rows.repo.js';
import {
  distinctFieldValues, rewriteFieldValue, appendRowAliases, rewriteRoomBedValues, listRegistrationFormIds,
} from '../db/repos/catalog-migration.repo.js';
import { isCatalogsLive, getCatalogState, getCatalogOccupancy, invalidateCatalogState } from './catalog-options.service.js';
import { resettleSharedPlaces } from './shared-room.service.js';
import { recomputeAfterRestore } from './payments.service.js';
import { broadcastPublicCardUpdate } from './kiosk-events.service.js';

const lower = (v) => String(v ?? '').trim().toLowerCase();

/** Pole registrace napojená na sloupec číselníku (workshop → všechna pole bloků). */
function fieldsForColumn(slug, column) {
  return FIELDS.filter((f) => {
    const src = f.catalogSource;
    if (!src) return false;
    if (slug === 'workshops') return src.catalog === 'workshop_terms' && column === 'name';
    return src.catalog === slug && (src.column || 'name') === column;
  });
}

/**
 * Upraví řádek číselníku a přejmenování propíše do registrací daného formuláře (jedna tx()).
 * Kaskáda běží jen při zapnutém catalogs_live; starý název se vždy uloží jako alias.
 * @returns {object} řádek, případně s `cascade: [{ field, from, to, count }]`
 */
export function updateRowWithCascade(catalogId, rowId, input, actor, { formId } = {}) {
  let targetFormId = null;
  try {
    return tx(() => {
      const catalog = requireCatalog(catalogId, { formId });
      targetFormId = catalog.formId;
      const before = listRows(catalog.id).find((r) => r.id === Number(rowId));
      if (catalog.slug === 'workshop_terms' && before && input && typeof input === 'object') {
        const parseLink = (v) => (v === null || v === '' ? null : (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined));
        const prevBlock = Number(before.data?.block) || null;
        const prevWorkshop = Number(before.data?.workshop) || null;
        const nextBlock = Object.prototype.hasOwnProperty.call(input, 'block') ? parseLink(input.block) : prevBlock;
        const nextWorkshop = Object.prototype.hasOwnProperty.call(input, 'workshop') ? parseLink(input.workshop) : prevWorkshop;
        if (nextBlock !== undefined && nextWorkshop !== undefined && (nextBlock !== prevBlock || nextWorkshop !== prevWorkshop)) {
          const taken = Number(getCatalogOccupancy('workshop_terms', catalog.formId)[before.id]) || 0;
          if (taken > 0) {
            throw new CatalogError(`Termín #${before.id} už má přihlášky (${taken}) – nelze změnit jeho blok ani workshop.`, 409);
          }
        }
      }
      const row = updateRow(catalog.id, rowId, input, actor);
      const live = isCatalogsLive();
      const cascade = [];
      const columns = new Set(FIELDS.filter((f) => f.catalogSource).map((f) => (f.catalogSource.catalog === 'workshop_terms' ? 'name' : f.catalogSource.column || 'name')));
      for (const column of columns) {
        const fields = fieldsForColumn(catalog.slug, column);
        const from = String(before.data?.[column] ?? '').trim();
        const to = String(row.data?.[column] ?? '').trim();
        if (!fields.length || !from || !to || from === to) continue;
        // Hodnota sdílená dalšími řádky (velikost trička) dál platí, nic se nepřepisuje.
        if (listRows(catalog.id).some((r) => r.id !== row.id && lower(r.data?.[column]) === lower(from))) continue;
        appendRowAliases(row.id, column, [from]);
        if (!live) continue;
        for (const f of fields) {
          const ids = rewriteFieldValue(f.key, from, to, { formId: catalog.formId });
          if (ids.length) cascade.push({ field: f.key, from, to, count: ids.length, ids });
        }
      }
      if (catalog.slug === 'rooms_accommodation') {
        const from = String(before?.data?.name ?? '').trim();
        const to = String(row?.data?.name ?? '').trim();
        if (from && to && from !== to) {
          appendRowAliases(row.id, 'name', [from]);
          if (live) {
            const houseId = Number(before?.data?.house ?? row?.data?.house);
            const housesCatalog = findCatalog('houses', { formId: catalog.formId });
            const houseRow = housesCatalog ? listRows(housesCatalog.id).find((h) => h.id === houseId) : null;
            const houseName = String(houseRow?.data?.name ?? '').trim();
            if (houseName) {
              const ids = rewriteRoomBedValues(houseName, from, to, { formId: catalog.formId });
              if (ids.length) cascade.push({ field: 'accommodation_bed', from, to, count: ids.length, ids });
            }
          }
        }
      }
      if (cascade.length) {
        const total = cascade.reduce((n, c) => n + c.count, 0);
        audit({
          actor,
          action: 'catalog_cascade',
          field: `catalog:${catalog.slug}`,
          oldValue: JSON.stringify(cascade),
          newValue: cascade[0].to,
          note: `Číselník „${catalog.name}“: přejmenování „${cascade[0].from}“ → „${cascade[0].to}“ přepsáno u ${total} hodnot v registracích.`,
        });
      }
      const fresh = listRows(catalog.id).find((r) => r.id === row.id) || row;
      return cascade.length ? { ...fresh, cascade: cascade.map(({ ids, ...c }) => c) } : fresh;
    });
  } finally {
    if (targetFormId) invalidateCatalogState(targetFormId);
  }
}

/**
 * Přeloží staré názvy (aliasy) v registracích na aktuální hodnoty per `form_id`.
 * Volá se po Time-Travel, aby vrácená hodnota nezůstala sirotkem.
 * @param {string} actor
 * @param {string} reason
 * @param {number[]} registrationIds
 * @returns {number} počet přepsaných hodnot
 */
function canonicalizeAliasedValues(actor, reason, registrationIds) {
  const only = [...new Set((registrationIds || []).map(Number).filter(Boolean))];
  if (!isCatalogsLive() || !only.length) return 0;

  const byForm = new Map();
  for (const { id, formId } of listRegistrationFormIds(only)) {
    if (!byForm.has(formId)) byForm.set(formId, []);
    byForm.get(formId).push(id);
  }

  const cascade = [];
  for (const [formId, formRegIds] of byForm.entries()) {
    const form = getForm(formId);
    const state = getCatalogState(formId, form?.fieldsConfig || null);
    if (!state.live) continue;
    for (const f of FIELDS) {
      const eff = buildEffectiveField(f, form?.fieldsConfig?.[f.key] || null, state);
      if (!eff.optionsFromCatalog || !eff.optionAliases) continue;
      for (const { value } of distinctFieldValues(f.key, { formId })) {
        const target = eff.optionAliases[lower(value)];
        if (!target || eff.options.some((o) => lower(o) === lower(value))) continue;
        const ids = rewriteFieldValue(f.key, value, target, { formId, onlyIds: formRegIds });
        if (ids.length) cascade.push({ field: f.key, from: value, to: target, count: ids.length, ids });
      }
    }
  }
  if (!cascade.length) return 0;
  const total = cascade.reduce((n, c) => n + c.count, 0);
  audit({
    actor,
    action: 'catalog_cascade',
    field: 'catalog_aliases',
    oldValue: JSON.stringify(cascade),
    note: `${reason}: ${total} starých názvů z číselníků přeloženo na aktuální.`,
  });
  return total;
}

/** Time-Travel jedné akce + překlad starých názvů, vše v jedné tx(). */
export function revertAuditWithCatalogs(auditId, actor) {
  let cards = [];
  const reverted = tx(() => {
    const result = revertAuditAction(auditId, actor);
    canonicalizeAliasedValues(actor, `Vrácení auditu #${auditId}`, [result?.id]);
    resettleSharedPlaces([result?.id], actor);
    cards = recomputeAfterRestore(result ? [result] : [], { actor });
    return result;
  });
  broadcastPublicCardUpdate(cards);
  return reverted;
}

/** Hromadný návrat v čase + překlad starých názvů, vše v jedné tx(). */
export function rollbackAuditWithCatalogs(targetAuditId, actor) {
  let cards = [];
  const rolledBack = tx(() => {
    const result = rollbackAuditTo(targetAuditId, actor);
    canonicalizeAliasedValues(actor, `Návrat v čase k auditu #${targetAuditId}`, result.results.map((r) => r.id));
    resettleSharedPlaces(result.results.map((r) => r.id), actor);
    cards = recomputeAfterRestore(result.results, { actor, isRollback: true });
    return result;
  });
  broadcastPublicCardUpdate(cards);
  return rolledBack;
}
