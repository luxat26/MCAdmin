// =============================================================================
//  Layer 1 Data Repository: upravitelné schéma lektorského portálu (issue #171).
//  Schéma leží v `kv`; každé pole je napojené na sloupec číselníku `lecturers`
//  nebo `workshops` (varianta A epiku #174 – jediný zdroj pravdy jsou číselníky).
// =============================================================================

import { tx, audit, kvGet, kvSet } from '../../db.js';
import { CatalogError } from '../../domain/catalog-values.js';
import {
  CATALOG_TYPES_BY_FIELD_TYPE, LECTURER_PORTAL_CATALOG_SLUGS,
  buildDefaultLecturerPortalSchema, validateLecturerPortalSchema,
} from '../../domain/lecturer-portal-schema.js';
import { createColumn, listColumns, requireCatalog, updateColumn } from './catalogs.repo.js';

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Vrátí kv klíč schématu lektorského portálu pro daný ročník.
 * @param {number} formId
 * @returns {string}
 */
export function schemaKeyForForm(formId) {
  const numFormId = Number(formId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new Error('Vyžaduje platné formId.');
  }
  return `lecturer_portal_schema:${numFormId}`;
}

/**
 * Napojí pole na sloupec číselníku: nové pole (bez klíče) sloupec založí,
 * u existujícího ověří typ a srovná možnosti výběru. Běží uvnitř tx() volajícího.
 */
function bindFieldColumn(field, { actor, changes, formId }) {
  const catalog = requireCatalog(LECTURER_PORTAL_CATALOG_SLUGS[field.entity], { formId });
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
    updateColumn(catalog.id, column.id, { options: optionValues }, actor, { fromPortalSchema: true });
    changes.push(`možnosti sloupce ${catalog.slug}.${column.key}`);
  }
  return field;
}

/**
 * Vrátí uložené schéma portálu daného ročníku; poškozené nebo chybějící nahradí výchozím.
 * @param {number} formId
 * @returns {{ fields: object[], isOpen: boolean }}
 */
export function findLecturerPortalSchema(formId) {
  const stored = kvGet(schemaKeyForForm(formId), null);
  const result = stored ? validateLecturerPortalSchema(stored) : null;
  return result?.valid && result.data.fields.every((f) => f.key) ? result.data : buildDefaultLecturerPortalSchema();
}

/**
 * Uloží nové schéma portálu daného ročníku v jedné tx(): založí sloupce novým otázkám,
 * srovná možnosti výběrů v číselnících a zapíše audit (ADR-001).
 * Bez platného `isOpen` (boolean) ve vstupu zůstane stav portálu beze změny.
 * @param {unknown} input `{ fields: [...], isOpen?: boolean }`
 * @param {{ actor?: string, formId: number }} [options={}]
 * @returns {{ schema: { fields: object[], isOpen: boolean }, columnChanges: string[] }}
 */
export function updateLecturerPortalSchema(input, { actor = 'Systém', formId } = {}) {
  const key = schemaKeyForForm(formId);
  return tx(() => {
    const before = findLecturerPortalSchema(formId);
    const isOpen = typeof input?.isOpen === 'boolean' ? input.isOpen : before.isOpen;
    const fields = Array.isArray(input) ? input : input?.fields;
    const result = validateLecturerPortalSchema({ fields, isOpen });
    if (!result.valid) throw new CatalogError(result.errors.slice(0, 3).join(' '), 400);

    const changes = [];
    const schema = {
      fields: result.data.fields.map((field) => bindFieldColumn(field, { actor, changes, formId })),
      isOpen: result.data.isOpen,
    };
    kvSet(key, schema);
    audit({
      actor, action: 'lecturer_portal_schema', field: key,
      oldValue: JSON.stringify(before), newValue: JSON.stringify(schema),
      note: `Úprava schématu lektorského portálu (${schema.fields.length} polí${changes.length ? `; ${changes.join(', ')}` : ''})`,
    });
    return { schema, columnChanges: changes };
  });
}

/**
 * Otevře / uzavře lektorský portál daného ročníku pro lektory (issue #173). Pole schématu nemění.
 * @param {boolean} isOpen
 * @param {{ actor?: string, formId: number }} [options={}]
 * @returns {{ fields: object[], isOpen: boolean }}
 */
export function setLecturerPortalOpen(isOpen, { actor = 'Systém', formId } = {}) {
  const key = schemaKeyForForm(formId);
  return tx(() => {
    const before = findLecturerPortalSchema(formId);
    const schema = { ...before, isOpen: Boolean(isOpen) };
    kvSet(key, schema);
    audit({
      actor, action: 'lecturer_portal_schema', field: 'isOpen',
      oldValue: String(before.isOpen), newValue: String(schema.isOpen),
      note: schema.isOpen ? 'Lektorský portál otevřen' : 'Lektorský portál uzavřen',
    });
    return schema;
  });
}
