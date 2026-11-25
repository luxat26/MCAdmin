// ==========================================================================
//  Participant form – podmíněná logika v prohlížeči (issue #121, PR2)
//  Vyhodnocení dělá sdílené jádro /js/shared/form-rules.js (stejné jako server);
//  tady je jen napojení na DOM: skrytí polí/sekcí, vyplnění a zámek.
// ==========================================================================

import { resolveRules, buildFieldGroups } from '../shared/form-rules.js';
import { syncLiquidControls } from './liquid-controls.js';

const RULE_HIDDEN = 'lg-rule-hidden';
const RULE_LOCKED = 'lg-rule-locked';

/** Aktuální hodnoty formuláře ve tvaru, v jakém je posílá submit. */
export function readFormValues(form, fields) {
  const values = {
    accommodation_house: form.elements.accommodation_house?.value || '',
    accommodation_bed: form.elements.accommodation_bed?.value || '',
  };
  for (const f of fields || []) {
    const el = form.elements[f.key];
    if (!el) continue;
    values[f.key] = f.type === 'bool' ? (el.checked ? 'Ano' : 'Ne') : String(el.value ?? '').trim();
  }
  return values;
}

function setControlValue(el, field, value) {
  if (field?.type === 'bool') el.checked = String(value).toLowerCase() === 'ano';
  else el.value = value;
}

/** Natvrdo dané podmínky (tričko, sobotář) – platí i bez uložených pravidel. */
function applyBuiltInConditions(form) {
  const showShirt = form.elements.tshirt_wanted?.value === 'Ano';
  const isSobot = String(form.elements.participant_group?.value || '').toLowerCase().includes('sobot');
  const toggle = (k, show) => form.querySelector(`[data-field-key="${k}"]`)?.classList.toggle('lg-field-hidden', !show);
  ['tshirt_size', 'tshirt_color'].forEach((k) => toggle(k, showShirt));
  ['sobotar_meals', 'stay_afternoon_saturday'].forEach((k) => toggle(k, isSobot));
}

function applyRules(form, formMeta) {
  const fields = formMeta?.fields || [];
  const rules = formMeta?.rules || [];
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  if (typeof form.querySelectorAll !== 'function') return;
  const { hiddenFields, sets } = resolveRules(rules, readFormValues(form, fields), buildFieldGroups(fields));

  form.querySelectorAll('[data-field-key]').forEach((item) => {
    item.classList.toggle(RULE_HIDDEN, hiddenFields.has(item.dataset.fieldKey));
  });

  // Ubytování: skryté pole objektu/lůžka skryje celý výběr (server hodnotu stejně vymaže).
  const accHidden = hiddenFields.has('accommodation_house') || hiddenFields.has('accommodation_bed');
  document.getElementById('accommodationPickerRoot')?.closest?.('.field-item')?.classList.toggle(RULE_HIDDEN, accHidden);

  for (const field of fields) {
    const el = form.elements[field.key];
    const item = form.querySelector(`[data-field-key="${field.key}"]`);
    if (!el || !item) continue;
    const set = sets[field.key];
    const locked = !!set?.lock;
    if (set && locked) setControlValue(el, field, set.value);
    else if (set && !el.dataset.rulePrefilled && !String(el.value ?? '').trim()) {
      setControlValue(el, field, set.value);
      el.dataset.rulePrefilled = '1';
    }
    if (!set) delete el.dataset.rulePrefilled;
    item.classList.toggle(RULE_LOCKED, locked);
    el.disabled = locked;
  }

  // Sekce, ve které je všechno skryté, dostane krátkou poznámku místo prázdné stránky.
  form.querySelectorAll('section[data-step-section]').forEach((section) => {
    const items = [...section.querySelectorAll('[data-field-key], #accommodationPickerRoot')]
      .map((el) => el.closest('.field-item') || el);
    const allHidden = items.length > 0 && items.every((el) => el.classList.contains(RULE_HIDDEN) || el.classList.contains('lg-field-hidden'));
    let note = section.querySelector('.lg-rule-section-note');
    if (allHidden && !note) {
      note = document.createElement('p');
      note.className = 'lg-rule-section-note';
      note.textContent = 'Tuto část pro vás není potřeba vyplňovat – pokračujte dál.';
      section.querySelector('.section-title')?.after(note);
    } else if (!allHidden && note) note.remove();
  });
  syncLiquidControls(form);
}

/**
 * Přepočítá viditelnost a vyplnění polí (vestavěné podmínky + pravidla formuláře).
 * Volá se po vykreslení a po každé změně ve formuláři.
 * @param {object|null} formMeta odpověď GET /api/forms/:slug (fields, rules)
 */
export function updateConditionalFields(formMeta) {
  const form = document.getElementById('participantForm');
  if (!form) return;
  applyBuiltInConditions(form);
  applyRules(form, formMeta);
}
