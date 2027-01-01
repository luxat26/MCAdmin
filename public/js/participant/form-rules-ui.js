// ==========================================================================
//  Participant form – podmíněná logika v prohlížeči (issue #121, PR2)
//  Vyhodnocení dělá sdílené jádro /js/shared/form-rules.js (stejné jako server);
//  tady je jen napojení na DOM: skrytí polí/sekcí, vyplnění a zámek.
// ==========================================================================

import { resolveRules, buildFieldGroups, withBuiltInRules, matchOption, dependsOnField, dependsOnItself, INTERNAL_FIELD_KEYS } from '../shared/form-rules.js';
import { getLiquidControlError, parseFlexibleDateToIso, syncLiquidControls } from './liquid-controls.js';

const RULE_HIDDEN = 'lg-rule-hidden';
const RULE_LOCKED = 'lg-rule-locked';
const MAX_PREFILL_PASSES = 5;
const PLACE_KEYS = ['accommodation_house', 'accommodation_bed'];
const ruleStateByForm = new WeakMap();

/**
 * Vrátí aktivní slevy z pravidel naposledy vyhodnocených pro daný formulář.
 * @param {HTMLFormElement|null} [form]
 * @returns {Array<{ label: string, amount?: number, percent?: number }>}
 */
export function getActiveRuleDiscounts(form = typeof document !== 'undefined' ? document.getElementById('participantForm') : null) {
  return (form && ruleStateByForm.get(form)?.discounts) || [];
}

/** Hodnota pole, jak ji uloží server: starý název položky číselníku přeloží na aktuální. */
function toStoredValue(field, value) {
  return field.type === 'select' ? matchOption(field.options || [], value, field.optionAliases) ?? value : value;
}

/**
 * Hodnota, kterou pravidlo poli vnucuje (server ji použije místo hodnoty ze stránky). Pole vypnuté v ročníku žádnou nemá.
 * @param {HTMLFormElement} form
 * @param {string} key
 * @returns {string|undefined}
 */
export function getLockedRuleValue(form, key) {
  return ruleStateByForm.get(form)?.locked[key];
}

/**
 * House and bed the visitor must choose because a rule locks them; what is free is missing (#385).
 * A lock that itself depends on the chosen place leaves the choice free, otherwise it could not be taken back.
 * @param {HTMLFormElement|null} form
 * @returns {{ accommodation_house?: string, accommodation_bed?: string }}
 */
export function getLockedPlace(form) {
  return ruleStateByForm.get(form)?.place || {};
}

/** Does the chosen place decide what the rules set or hide? The interest in accommodation is set by the choice as well. */
const isPlaceDeciding = (rules) => rules.some((r) => r.enabled !== false && (dependsOnField(r, 'accommodation')
  || (PLACE_KEYS.some((k) => dependsOnField(r, k)) && r.then.some((a) => a.action !== 'discount'))));

/**
 * Zjistí, zda dané pole figuruje v podmínce zapnutého pravidla se slevou (vč. skupin all/any).
 * @param {Array<object>|null|undefined} rules
 * @param {string} fieldKey
 * @returns {boolean}
 */
export function isFieldInDiscountRule(rules, fieldKey) {
  if (!fieldKey || !Array.isArray(rules)) return false;
  return rules.some((r) => (
    r && r.enabled !== false
    && Array.isArray(r.then)
    && r.then.some((a) => a?.action === 'discount')
    && dependsOnField(r, fieldKey)
  ));
}

function controlValue(el, field) {
  return field.type === 'bool' ? (el.checked ? 'Ano' : 'Ne') : String(el.value ?? '').trim();
}

/** Answer the visitor sees, '' for a hidden or missing question. */
export function readVisibleControlValue(form, key) {
  const el = form.elements?.[key];
  if (!el || el.closest?.('.lg-rule-hidden')) return '';
  if (el.type === 'checkbox') return el.checked ? 'Ano' : ''; // otázka přepnutá ve Studiu na zaškrtávátko
  return String(el.value ?? '').trim();
}

/** Like readVisibleControlValue() for a yes/no question. */
export function readVisibleCheckbox(form, key) {
  const el = form.elements?.[key];
  if (!el || el.closest?.('.lg-rule-hidden')) return '';
  if (el.type && el.type !== 'checkbox') return String(el.value ?? '').trim();
  return el.checked ? 'Ano' : '';
}

/**
 * Odpovědi účastníka vč. skrytých polí; u pole zamčeného pravidlem ta, kterou měl před zamčením.
 * Nad nimi stránka vyhodnocuje pravidla a tytéž odesílá, server z nich dojde ke stejnému výsledku (normalizeFormInput()).
 */
export function readFormValues(form, fields) {
  const values = {};
  for (const f of fields || []) {
    if (INTERNAL_FIELD_KEYS.has(f.key) || f.enabled === false || f.deleted) continue;
    const el = form.elements[f.key] || {}; // otázka, kterou stránka nezobrazuje, je nevyplněná
    values[f.key] = el.dataset?.ruleOwnValue ?? controlValue(el, f);
  }
  return values;
}

/** Pravidla vč. vestavěných podmínek, odpovědi účastníka a skupiny polí, nad kterými se vyhodnocují. */
function readRuleInput(form, formMeta) {
  const fields = formMeta?.fields || [];
  const values = readFormValues(form, fields);
  const availableKeys = fields.filter((f) => !INTERNAL_FIELD_KEYS.has(f.key) && f.enabled !== false && !f.deleted).map((f) => f.key);
  return [withBuiltInRules(formMeta?.rules, values, availableKeys), values, buildFieldGroups(fields.filter((f) => f.key in values))];
}

/**
 * Odpovědi k odeslání a hodnoty, které z nich server uloží (skrytá pole prázdná, zamčená podle pravidla).
 * @param {HTMLFormElement} form
 * @param {object|null} formMeta
 */
export function readSubmission(form, formMeta) {
  const input = readRuleInput(form, formMeta);
  const { values } = resolveRules(...input);
  return { answers: input[1], stored: Object.fromEntries((formMeta?.fields || []).map((f) => [f.key, toStoredValue(f, values[f.key])])) };
}

function setControlValue(el, field, value) {
  if (field.type === 'bool') el.checked = String(value).toLowerCase() === 'ano';
  else if (field.type === 'select' && el.options) {
    // Neznámá hodnota nechá výběr prázdný, nic jiného se nevybere.
    el.value = matchOption([...el.options].map((o) => o.value).filter(Boolean), value, field.optionAliases) ?? '';
  } else el.value = (field.type === 'date' && parseFlexibleDateToIso(value)) || value; // a rule may hold a Czech date
}

function applyRules(form, formMeta, depth = 0) {
  const fields = formMeta?.fields || [];
  // Pole, které zamyká pravidlo závislé na něm samotném, se dál řídí vyplněnou hodnotou, jinak by se už neodemklo.
  const [rules, , fieldGroups] = readRuleInput(form, formMeta);
  for (const { key } of fields) {
    const { dataset } = form.elements[key] || {};
    if (dataset?.ruleOwnValue !== undefined && dependsOnItself(rules, key, fieldGroups)) delete dataset.ruleOwnValue;
  }
  const input = readRuleInput(form, formMeta);
  const { hiddenFields, sets, discounts, houseLockedAlone } = resolveRules(...input);
  const locked = Object.fromEntries(fields.filter((f) => sets[f.key]?.lock).map((f) => [f.key, toStoredValue(f, sets[f.key].value)]));
  const place = isPlaceDeciding(input[0]) ? {} : Object.fromEntries(PLACE_KEYS.filter((k) => k in locked).map((k) => [k, locked[k]]));
  ruleStateByForm.set(form, { locked, discounts, place });
  if (typeof form.querySelectorAll !== 'function') return;

  form.querySelectorAll('[data-field-key]').forEach((item) => {
    item.classList.toggle(RULE_HIDDEN, hiddenFields.has(item.dataset.fieldKey));
  });

  const accHidden = hiddenFields.has('accommodation_house') || hiddenFields.has('accommodation_bed') || houseLockedAlone
    || place.accommodation_house === ''; // locked to no house: there is nothing to choose (#385)
  document.getElementById('accommodationPickerRoot')?.closest?.('.field-item')?.classList.toggle(RULE_HIDDEN, accHidden);

  let didPrefill = false;
  for (const field of fields) {
    const el = form.elements[field.key];
    const item = form.querySelector(`[data-field-key="${field.key}"]`);
    if (!el || !item) continue;
    const set = sets[field.key];
    const locked = !!set?.lock;
    const ownValue = el.dataset.ruleOwnValue;
    if (locked) {
      if (ownValue === undefined) el.dataset.ruleOwnValue = controlValue(el, field);
      setControlValue(el, field, set.value);
    } else if (ownValue !== undefined) {
      setControlValue(el, field, ownValue);
      delete el.dataset.ruleOwnValue;
    }
    if (set && !locked && !el.dataset.rulePrefilled && !String(el.value ?? '').trim() && !getLiquidControlError(el)) {
      setControlValue(el, field, set.value);
      el.dataset.rulePrefilled = '1';
      didPrefill = true;
    }
    if (!set) delete el.dataset.rulePrefilled;
    item.classList.toggle(RULE_LOCKED, locked);
    el.disabled = locked;
  }

  // Sekce, ve které je všechno skryté, dostane krátkou poznámku místo prázdné stránky.
  form.querySelectorAll('section[data-step-section]').forEach((section) => {
    const items = [...section.querySelectorAll('[data-field-key], #accommodationPickerRoot')]
      .map((el) => el.closest('.field-item') || el);
    const allHidden = items.length > 0 && items.every((el) => el.classList.contains(RULE_HIDDEN));
    let note = section.querySelector('.lg-rule-section-note');
    if (allHidden && !note) {
      note = document.createElement('p');
      note.className = 'lg-rule-section-note';
      note.textContent = 'Tuto část pro vás není potřeba vyplňovat – pokračujte dál.';
      section.querySelector('.section-title')?.after(note);
    } else if (!allHidden && note) note.remove();
  });
  syncLiquidControls(form);
  if (didPrefill && depth < MAX_PREFILL_PASSES) applyRules(form, formMeta, depth + 1);
}

/**
 * Přepočítá viditelnost a vyplnění polí (vestavěné podmínky + pravidla formuláře).
 * Volá se po vykreslení a po každé změně ve formuláři.
 * @param {object|null} formMeta odpověď GET /api/forms/:slug (fields, rules)
 */
export function updateConditionalFields(formMeta) {
  const form = document.getElementById('participantForm');
  if (!form) return;
  applyRules(form, formMeta);
}
