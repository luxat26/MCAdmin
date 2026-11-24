// =============================================================================
//  Layer 2 Service: migrace hodnot na číselníky, kaskáda a Time-Travel (epic #102, PR4).
//  - Krok B migrace: náhled → provedení (záloha, jedna tx(), snapshot v auditu,
//    zapnutí catalogs_live) → vrácení (obnova ze snapshotu, vypnutí catalogs_live).
//  - Přejmenování položky číselníku přepíše registrace v tx() (`catalog_cascade`)
//    a starý název uloží jako alias.
//  - Time-Travel: po vrácení auditu se staré názvy přeloží na aktuální.
// =============================================================================

import { tx, audit, kvGet, kvSet, revertAuditAction, rollbackAuditTo } from '../db.js';
import { FIELDS, STATIC_OPTIONS } from '../fields.js';
import { nowLocal } from '../validate.js';
import { createBackup } from '../backup.js';
import { CatalogError } from '../domain/catalog-values.js';
import { proposeValueMapping, buildReverseMapping, MIGRATION_STATUSES, inspectAccommodationBeds } from '../domain/catalog-migration.js';
import { findCatalog, requireCatalog, listRows } from '../db/repos/catalogs.repo.js';
import { updateRow } from '../db/repos/catalog-rows.repo.js';
import {
  distinctFieldValues, rewriteFieldValue, restoreFieldValues, appendRowAliases,
  latestAuditId, getAuditEntry, markAuditReverted, findTemplatesUsingWorkshops,
  distinctAccommodationBeds, rewriteRoomBedValues,
} from '../db/repos/catalog-migration.repo.js';
import {
  isCatalogsLive, setCatalogsLive, refreshCatalogOptions, getOptionItems, getCatalogAccommodationHouses,
} from './catalog-options.service.js';

const STATE_KEY = 'catalog_migration';
const lower = (v) => String(v ?? '').trim().toLowerCase();

/** @returns {{ status: 'applied'|'reverted', appliedAt: string, appliedBy: string, auditId: number, backup: string, changed: number, revertedAt?: string, revertedBy?: string } | null} */
export function getMigrationState() {
  return kvGet(STATE_KEY, null);
}

function catalogFields() {
  return FIELDS.filter((f) => f.catalogSource && getOptionItems(f.key));
}

/**
 * Náhled migrace: pro každé napojené pole různé hodnoty v registracích (a v ručním
 * seznamu kvůli otevřeným formulářům) s návrhem cíle. Jen počty, žádná jména (ADR-003).
 */
export function previewMigration() {
  const fields = catalogFields().map((f) => {
    const items = getOptionItems(f.key);
    const counts = new Map(distinctFieldValues(f.key).map((r) => [r.value, r.count]));
    for (const v of STATIC_OPTIONS[f.key] || []) {
      if (![...counts.keys()].some((k) => lower(k) === lower(v))) counts.set(v, 0);
    }
    const workshop = f.catalogSource.catalog === 'workshop_terms';
    const values = [...counts].map(([value, count]) => ({ value, count, ...proposeValueMapping(value, items, { workshop }) }))
      .sort((a, b) => MIGRATION_STATUSES.indexOf(b.status) - MIGRATION_STATUSES.indexOf(a.status) || b.count - a.count);
    return { key: f.key, label: f.label, options: items.map((i) => i.value), values };
  });
  const summary = Object.fromEntries(MIGRATION_STATUSES.map((s) => [s, 0]));
  for (const f of fields) for (const v of f.values) summary[v.status] += v.count;
  return {
    state: getMigrationState(),
    live: isCatalogsLive(),
    fields,
    summary,
    beds: inspectAccommodationBeds(distinctAccommodationBeds(), getCatalogAccommodationHouses()),
    templates: findTemplatesUsingWorkshops(),
  };
}

/**
 * Výsledné mapování: volba admina, jinak automatický návrh. Návrh (suggest)
 * a sirotek se přepíšou jen s výslovnou volbou; prázdná volba = ponechat.
 * @returns {Record<string, Record<string, string>>} pole → { původní: cíl }
 */
function buildPlan(preview, choices) {
  const plan = {};
  for (const field of preview.fields) {
    const chosen = choices?.[field.key] || {};
    const map = {};
    for (const v of field.values) {
      if (v.status === 'ok') continue;
      const target = Object.hasOwn(chosen, v.value) ? String(chosen[v.value] ?? '').trim() : (v.status === 'auto' ? v.target : '');
      if (!target) continue;
      const canonical = field.options.find((o) => lower(o) === lower(target));
      if (!canonical) throw new CatalogError(`„${target}“ není v číselníku pro pole „${field.label}“.`);
      if (canonical !== v.value) map[v.value] = canonical;
    }
    if (Object.keys(map).length) plan[field.key] = map;
  }
  return plan;
}

/** Staré hodnoty se uloží jako aliasy cílových řádků (otevřené formuláře, Time-Travel). */
function addPlanAliases(plan) {
  for (const [key, map] of Object.entries(plan)) {
    const items = getOptionItems(key) || [];
    for (const [from, to] of Object.entries(map)) {
      const item = items.find((i) => i.value === to);
      for (const t of item?.aliasTargets || []) appendRowAliases(t.rowId, t.column, [from]);
    }
  }
}

/**
 * Provede migraci hodnot (superadmin). Nejdřív záloha DB, pak vše v jedné tx().
 * @param {Record<string, Record<string, string>>} choices volby admina pro návrhy a sirotky
 * @param {string} actor
 */
export function applyMigration(choices, actor) {
  if (getMigrationState()?.status === 'applied') throw new CatalogError('Migrace hodnot už proběhla. Pro nové spuštění ji nejdřív vraťte.', 409);
  const plan = buildPlan(previewMigration(), choices);
  const backup = createBackup('catalogs');
  const result = tx(() => {
    const changes = [];
    for (const [key, map] of Object.entries(plan)) {
      for (const [from, to] of Object.entries(map)) {
        for (const id of rewriteFieldValue(key, from, to)) changes.push([id, key, from, to]);
      }
    }
    addPlanAliases(plan);
    const people = new Set(changes.map((c) => c[0])).size;
    audit({
      actor,
      action: 'catalog_migration',
      field: STATE_KEY,
      oldValue: JSON.stringify(changes),
      newValue: JSON.stringify(plan),
      note: `Migrace hodnot na číselníky: přepsáno ${changes.length} hodnot u ${people} registrací (záloha ${backup}).`,
    });
    const state = { status: 'applied', appliedAt: nowLocal(), appliedBy: actor, auditId: latestAuditId('catalog_migration'), backup, changed: changes.length };
    kvSet(STATE_KEY, state);
    setCatalogsLive(true, actor);
    return { state, changed: changes.length, registrations: people };
  });
  refreshCatalogOptions();
  return result;
}

/**
 * Vrátí migraci: hodnoty ze snapshotu, registrace přidané mezitím podle zpětného
 * mapování, vypne catalogs_live. Bez obnovy DB a bez ztráty nových registrací.
 * @param {string} actor
 */
export function revertMigration(actor) {
  const state = getMigrationState();
  if (state?.status !== 'applied') throw new CatalogError('Migrace hodnot neproběhla, není co vracet.', 409);
  const result = tx(() => {
    const entry = getAuditEntry(state.auditId);
    if (!entry) throw new CatalogError('Snapshot migrace v audit logu chybí. Použijte obnovu ze zálohy.', 409);
    const changes = JSON.parse(entry.old_value || '[]');
    const plan = JSON.parse(entry.new_value || '{}');
    // Cíl přejmenovaný po migraci (kaskáda): nejdřív vrátit aktuální název na cíl ze snapshotu.
    for (const [key, map] of Object.entries(plan)) {
      const items = getOptionItems(key) || [];
      for (const to of new Set(Object.values(map))) {
        if (items.some((i) => i.value === to)) continue;
        const renamed = items.find((i) => (i.aliases || []).some((a) => lower(a) === lower(to)));
        if (renamed) rewriteFieldValue(key, renamed.value, to);
      }
    }
    let restored = restoreFieldValues(changes);
    for (const [key, map] of Object.entries(plan)) {
      const staticOptions = STATIC_OPTIONS[key] || [];
      const reverse = buildReverseMapping(map, staticOptions);
      for (const to of new Set(Object.values(map))) {
        // Cíl platný i v ručním seznamu (např. „Bez omezení“) zůstává: nové registrace ho mají právem.
        if (staticOptions.some((o) => lower(o) === lower(to))) continue;
        const from = reverse[lower(to)];
        if (from) restored += rewriteFieldValue(key, to, from).length;
      }
    }
    markAuditReverted(entry.id, actor);
    audit({ actor, action: 'catalog_migration_revert', field: STATE_KEY, note: `Vrácena migrace hodnot (audit #${entry.id}): obnoveno ${restored} hodnot.` });
    const next = { ...state, status: 'reverted', revertedAt: nowLocal(), revertedBy: actor };
    kvSet(STATE_KEY, next);
    setCatalogsLive(false, actor);
    return { state: next, restored };
  });
  refreshCatalogOptions();
  return result;
}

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
 * Upraví řádek číselníku a přejmenování propíše do registrací (jedna tx()).
 * Kaskáda běží jen při zapnutém catalogs_live; starý název se vždy uloží jako alias.
 * @returns {object} řádek, případně s `cascade: [{ field, from, to, count }]`
 */
export function updateRowWithCascade(catalogId, rowId, input, actor) {
  return tx(() => {
    const catalog = requireCatalog(catalogId);
    const before = listRows(catalog.id).find((r) => r.id === Number(rowId));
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
        const ids = rewriteFieldValue(f.key, from, to);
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
          const housesCatalog = findCatalog('houses');
          const houseRow = housesCatalog ? listRows(housesCatalog.id).find((h) => h.id === houseId) : null;
          const houseName = String(houseRow?.data?.name ?? '').trim();
          if (houseName) {
            const ids = rewriteRoomBedValues(houseName, from, to);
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
}

/**
 * Přeloží staré názvy (aliasy) v registracích na aktuální hodnoty. Volá se po
 * Time-Travel, aby vrácená hodnota nezůstala sirotkem. Běží jen s catalogs_live
 * a jen pro registrace, kterých se vrácení týkalo.
 * @param {string} actor
 * @param {string} reason
 * @param {number[]} registrationIds
 * @returns {number} počet přepsaných hodnot
 */
export function canonicalizeAliasedValues(actor, reason, registrationIds) {
  const only = [...new Set((registrationIds || []).map(Number).filter(Boolean))];
  if (!isCatalogsLive() || !only.length) return 0;
  const cascade = [];
  for (const f of FIELDS) {
    if (!f.optionsFromCatalog || !f.optionAliases) continue;
    for (const { value } of distinctFieldValues(f.key)) {
      const target = f.optionAliases[lower(value)];
      if (!target || f.options.some((o) => lower(o) === lower(value))) continue;
      const ids = rewriteFieldValue(f.key, value, target, only);
      if (ids.length) cascade.push({ field: f.key, from: value, to: target, count: ids.length, ids });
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
  return tx(() => {
    const result = revertAuditAction(auditId, actor);
    canonicalizeAliasedValues(actor, `Vrácení auditu #${auditId}`, [result?.id]);
    return result;
  });
}

/** Hromadný návrat v čase + překlad starých názvů, vše v jedné tx(). */
export function rollbackAuditWithCatalogs(targetAuditId, actor) {
  return tx(() => {
    const result = rollbackAuditTo(targetAuditId, actor);
    canonicalizeAliasedValues(actor, `Návrat v čase k auditu #${targetAuditId}`, result.results.map((r) => r.id));
    return result;
  });
}
