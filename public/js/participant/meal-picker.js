// ==========================================================================
//  Participant Meal Picker (/f/:slug, issue #243)
//  Mřížka den × snídaně/oběd/večeře podle nabídky z Ceníku ročníku.
//  Výběr se zapisuje do pole `meals` ve formátu, který čte kiosk
//  („Pátek (S, O, V), Pondělí (S)“).
// ==========================================================================

import { MEAL_TYPES, normalizeMealsForPlan } from '../shared/pricing.js';

/**
 * Nahradí textové pole `meals` mřížkou zaškrtávátek podle nabídky jídel.
 * Bez nabídky (ročník bez Ceníku) nechá pole beze změny.
 * @param {HTMLFormElement} form
 * @param {Record<string, string[]>|null|undefined} mealPlan
 * @param {(s: unknown) => string} escapeHtml
 */
export function enhanceMealPicker(form, mealPlan, escapeHtml) {
  const input = form?.elements?.meals;
  const days = Object.keys(mealPlan || {});
  if (!input || !days.length || input.dataset.mealPicker) return;
  input.dataset.mealPicker = '1';
  input.type = 'hidden';
  input.closest?.('.field-item')?.classList.add('full-width');

  const rows = days.map((day) => {
    const cells = MEAL_TYPES.map((t) => {
      if (!(mealPlan[day] || []).includes(t.key)) return '<span class="meal-picker-empty"></span>';
      return `<label class="checkbox-card meal-picker-cell"><input type="checkbox" data-meal-day="${escapeHtml(day)}" data-meal-type="${t.key}"><span class="checkbox-card-text">${escapeHtml(t.label)}</span></label>`;
    }).join('');
    return `<div class="meal-picker-row"><span class="meal-picker-day">${escapeHtml(day)}</span>${cells}</div>`;
  }).join('');

  const wrap = document.createElement('div');
  wrap.className = 'meal-picker';
  wrap.innerHTML = `${rows}<button type="button" class="meal-picker-all">Vybrat všechna jídla</button>`;
  input.insertAdjacentElement('afterend', wrap);

  const boxes = [...wrap.querySelectorAll('input[data-meal-day]')];
  const write = () => {
    const byDay = {};
    for (const b of boxes) if (b.checked) (byDay[b.dataset.mealDay] ||= []).push(b.dataset.mealType);
    const text = Object.entries(byDay).map(([day, types]) => `${day} (${types.join(', ')})`).join(', ');
    input.value = normalizeMealsForPlan(text, mealPlan);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  wrap.addEventListener('change', write);
  wrap.querySelector('.meal-picker-all').addEventListener('click', () => {
    const all = boxes.some((b) => !b.checked);
    for (const b of boxes) b.checked = all;
    write();
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
