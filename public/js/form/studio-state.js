// ==========================================================================
//  Form Studio: Sdílený stav Form Studia, oprávnění a efektivní pole aktivního formuláře
// ==========================================================================

import { resolveStudioFieldOptions } from './catalog-source.js';

export const studio = {
  availableForms: [],
  allSystemFields: [],
  allGroups: {},
  staticOptions: {},
  currentForm: null,
  currentFormFieldsByKey: {},
  currentUser: null,
};

const CATEGORY_ORDER = {
  personal: 10,
  address: 11,
  casd: 12,
  event: 13,
  accommodation: 20,
  logistics: 21,
  catering: 30,
  workshops: 40,
  groups: 41,
  finance: 50,
  discounts: 51,
  merch: 52,
  volunteer: 53,
  emergency: 60,
  other: 61,
};

export function getEffectiveFieldsForCurrentForm() {
  const cfg = studio.currentForm?.fieldsConfig || {};
  const perForm = studio.currentFormFieldsByKey || {};
  const fields = studio.allSystemFields.map((baseField) => {
    const pf = perForm[baseField.key];
    const f = pf
      ? {
          ...baseField,
          options: Array.isArray(pf.options) ? pf.options : baseField.options,
          optionsFromCatalog: pf.optionsFromCatalog !== undefined ? Boolean(pf.optionsFromCatalog) : baseField.optionsFromCatalog,
        }
      : baseField;
    const ov = cfg[f.key] || {};
    const deleted = !!ov.deleted;
    const enabled = deleted ? false : (ov.enabled !== undefined ? !!ov.enabled : f.defaultEnabled !== false);
    const required = ov.required !== undefined ? !!ov.required : !!f.required;
    const label = ov.label && String(ov.label).trim() ? String(ov.label).trim() : f.label;
    const formLabel = ov.formLabel && String(ov.formLabel).trim()
      ? String(ov.formLabel).trim()
      : (ov.label && String(ov.label).trim() ? String(ov.label).trim() : (f.formLabel || f.label));
    const placeholder = ov.placeholder !== undefined ? String(ov.placeholder) : (f.placeholder || '');
    const group = ov.group && String(ov.group).trim() ? String(ov.group).trim() : f.group;
    const type = ov.type && String(ov.type).trim() ? String(ov.type).trim() : f.type;
    const catalogSource = ov.catalogSource !== undefined ? ov.catalogSource : f.catalogSource;
    const options = resolveStudioFieldOptions(f, ov, studio.staticOptions);
    return {
      ...f,
      label,
      formLabel,
      placeholder,
      group,
      type,
      catalogSource,
      options,
      required,
      enabled,
      deleted,
    };
  });

  fields.sort((a, b) => {
    const orderA = CATEGORY_ORDER[a.group] ?? 99;
    const orderB = CATEGORY_ORDER[b.group] ?? 99;
    if (orderA !== orderB) return orderA - orderB;
    return (a.order ?? 99) - (b.order ?? 99);
  });

  return fields;
}
export function hasStudioAccessPerm() {
  const p = studio.currentUser?.permissions || {};
  return Boolean(p.superadmin || (p.accessStudio !== undefined ? p.accessStudio : true));
}

export function hasStudioManagePerm() {
  const p = studio.currentUser?.permissions || {};
  return Boolean(p.superadmin || (p.canManageStudio !== undefined ? p.canManageStudio : (p.canCreate || p.canEdit)));
}

