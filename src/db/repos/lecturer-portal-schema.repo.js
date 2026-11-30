// =============================================================================
//  Layer 1 Data Repository: upravitelné schéma lektorského portálu (issue #171).
//  Schéma leží v `kv`; každé pole je napojené na sloupec číselníku `lecturers`
//  nebo `workshops` (varianta A epiku #174 – jediný zdroj pravdy jsou číselníky).
// =============================================================================

import { tx, audit, kvGet, kvSet } from '../../db.js';
import { CatalogError } from '../../domain/catalog-values.js';
import {
  CATALOG_TYPES_BY_FIELD_TYPE, LECTURER_PORTAL_CATALOG_SLUGS, LECTURER_PORTAL_SCHEMA_KV_KEY,
  buildDefaultLecturerPortalSchema, validateLecturerPortalSchema,
} from '../../domain/lecturer-portal-schema.js';
import { createColumn, listColumns, requireCatalog, updateColumn } from './catalogs.repo.js';

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Napojí pole na sloupec číselníku: nové pole (bez klíče) sloupec založí,
 * u existujícího ověří typ a srovná možnosti výběru. Běží uvnitř tx() volajícího.
 */
function bindFieldColumn(field, { actor, changes }) {
  const catalog = requireCatalog(LECTURER_PORTAL_CATALOG_SLUGS[field.entity]);
  const allowedTypes = CATALOG_TYPES_BY_FIELD_TYPE[field.type];
  const optionValues = field.options.map((o) => o.value);
  const columns = listColumns(catalog.id);

  if (!field.key) {
    const knownKeys = new Set(columns.map((c) => c.key));
    createColumn(catalog.id, { label: field.label.cs, type: allowedTypes[0], options: optionValues }, actor);
    const created = listColumns(catalog.id).find((c) => !knownKeys.has(c.key));
    changes.push(`nový sloupec ${catalog.slug}.${created.key}`);
    return { ...field, key: created.key };
  }

  const column = columns.find((c) => c.key === field.key);
  if (!column) throw new CatalogError(`Sloupec „${field.key}“ v číselníku ${catalog.name} neexistuje.`, 400);
  if (!allowedTypes.includes(column.type)) {
    throw new CatalogError(`Pole „${field.label.cs}“ (typ ${field.type}) nelze napojit na sloupec „${column.label}“ typu ${column.type}.`, 400);
  }
  if (column.type === 'select' && !sameList(column.options, optionValues)) {
    updateColumn(catalog.id, column.id, { options: optionValues }, actor);
    changes.push(`možnosti sloupce ${catalog.slug}.${column.key}`);
  }
  return field;
}

/**
 * Vrátí uložené schéma portálu; poškozené nebo chybějící nahradí výchozím.
 * @returns {{ fields: object[] }}
 */
export function findLecturerPortalSchema() {
  const stored = kvGet(LECTURER_PORTAL_SCHEMA_KV_KEY, null);
  const result = stored ? validateLecturerPortalSchema(stored) : null;
  return result?.valid && result.data.fields.every((f) => f.key) ? result.data : buildDefaultLecturerPortalSchema();
}

/**
 * Uloží nové schéma portálu v jedné tx(): založí sloupce novým otázkám,
 * srovná možnosti výběrů v číselnících a zapíše audit (ADR-001).
 * @param {unknown} input `{ fields: [...] }`
 * @param {{ actor?: string }} [options={}]
 * @returns {{ schema: { fields: object[] }, columnChanges: string[] }}
 */
export function updateLecturerPortalSchema(input, { actor = 'Systém' } = {}) {
  return tx(() => {
    const result = validateLecturerPortalSchema(input);
    if (!result.valid) throw new CatalogError(result.errors.slice(0, 3).join(' '), 400);

    const before = findLecturerPortalSchema();
    const changes = [];
    const schema = { fields: result.data.fields.map((field) => bindFieldColumn(field, { actor, changes })) };
    kvSet(LECTURER_PORTAL_SCHEMA_KV_KEY, schema);
    audit({
      actor, action: 'lecturer_portal_schema', field: LECTURER_PORTAL_SCHEMA_KV_KEY,
      oldValue: JSON.stringify(before), newValue: JSON.stringify(schema),
      note: `Úprava schématu lektorského portálu (${schema.fields.length} polí${changes.length ? `; ${changes.join(', ')}` : ''})`,
    });
    return { schema, columnChanges: changes };
  });
}
