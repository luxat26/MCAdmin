// ==========================================================================
//  Lecturer Portal (/lektori) – Stay plan (issue #277)
//  „Celý MC“ / „Na otočku“: hides accommodation and meals for a full stay,
//  shows the meal grid for the picked stay range with prices and a total.
//  Meals are stored like the participant field `meals` („Pátek (S, O)“).
// ==========================================================================

import { t } from './i18n.js';
import { parseMealEntitlements } from '../shared/pricing.js';
import { STAY_TYPE_FULL, availableLecturerMeals, hiddenStayKeys, lecturerMealsTotal, slotsWithinStay } from '../shared/lecturer-stay.js';

const DAY_EN = { Pondělí: 'Monday', Úterý: 'Tuesday', Středa: 'Wednesday', Čtvrtek: 'Thursday', Pátek: 'Friday', Sobota: 'Saturday', Neděle: 'Sunday' };
const MEAL_TYPES = ['S', 'O', 'V'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const esc = (str) => String(str ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const dayLabel = (day, date, lang) => {
  const name = lang === 'en' ? (DAY_EN[day] || day) : day;
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date || '');
  if (!m) return name;
  return lang === 'en' ? `${name} ${Number(m[2])} ${MONTHS_EN[Number(m[1]) - 1]}` : `${name} ${Number(m[2])}. ${Number(m[1])}.`;
};

/** Empty stay offer (portal without price list or event dates). */
export const emptyStayOffer = () => ({ days: [], mealPlan: {}, mealPrices: {}, nightPrice: null });

/** Lecturer fields to render for the current answers (hides what a full stay does not need). @param {object[]} fields @param {Record<string, unknown>} values */
export function visibleLecturerFields(fields, values) {
  const hidden = hiddenStayKeys(values || {}, new Set(fields.map((f) => f.key)));
  return fields.filter((f) => !hidden.has(f.key));
}

/** Meals selectable for the stay value of the calendar field. */
const mealOptions = (offer, stay) => availableLecturerMeals({ days: offer?.days || [], mealPlan: offer?.mealPlan || {}, stay });

/** Selected meals limited to the available ones, by day. @returns {Record<string, string[]>} */
function chosenAvailable(value, options) {
  const chosen = parseMealEntitlements({ meals: value }).byDay;
  const out = {};
  for (const o of options) {
    const types = o.types.filter((tp) => (chosen[o.day] || []).includes(tp));
    if (types.length) out[o.day] = types;
  }
  return out;
}

/** Stored text of the picked meals („Pátek (S, O), Sobota (V)“). @param {Record<string, string[]>} byDay */
const serializeMeals = (byDay) => Object.entries(byDay)
  .filter(([, types]) => types.length).map(([day, types]) => `${day} (${MEAL_TYPES.filter((tp) => types.includes(tp)).join(', ')})`).join(', ');

/**
 * HTML of the meal grid: only meals in the stay range, price at each meal, live total.
 * @param {object} field @param {string} value Stored meals text.
 * @param {{ id: string, lang: 'cs'|'en', offer: object, stay: object }} ctx
 */
export function renderMealsControl(field, value, { id, lang, offer, stay }) {
  const hint = (key) => `<p class="lec-field-hint" id="${id}-hint">${esc(t(lang, key))}</p>`;
  // Without a meal plan the stored meals stay untouched (no hint id → readMealsFromDom returns undefined).
  if (!Object.keys(offer?.mealPlan || {}).length) return `<p class="lec-field-hint">${esc(t(lang, 'mealsNoOffer'))}</p>`;
  if ((offer?.days || []).length && !(stay?.from && stay?.to)) return hint('mealsNeedStay');
  const options = mealOptions(offer, stay);
  if (!options.length) return hint('mealsNoneInRange');
  const chosen = chosenAvailable(value, options);
  const prices = offer.mealPrices || {};
  const rows = options.map((o) => {
    const cells = MEAL_TYPES.map((tp) => {
      if (!o.types.includes(tp)) return '<span class="meal-picker-empty"></span>';
      const on = (chosen[o.day] || []).includes(tp);
      const price = Number(prices[tp]) || 0;
      return `<label class="checkbox-card meal-picker-cell"><input type="checkbox" data-meal-of="${esc(id)}" data-meal-day="${esc(o.day)}" data-meal-type="${tp}"${on ? ' checked' : ''}><span class="checkbox-card-text">${esc(t(lang, `meal${tp}`))}${price ? `<br><small>${esc(t(lang, 'mealPrice', { price }))}</small>` : ''}</span></label>`;
    }).join('');
    return `<div class="meal-picker-row"><span class="meal-picker-day">${esc(dayLabel(o.day, o.date, lang))}</span>${cells}</div>`;
  }).join('');
  const total = lecturerMealsTotal(chosen, prices);
  return `<div class="meal-picker" id="${id}">${rows}</div><p class="lec-meals-total" id="${id}-total">${esc(t(lang, 'mealsTotal', { total }))}</p>`;
}

/** Reads picked meals from the grid; `undefined` when the grid is not rendered. @param {string} id @param {Document} doc */
export function readMealsFromDom(id, doc) {
  const boxes = [...(doc.querySelectorAll?.(`input[data-meal-of="${id}"]`) || [])];
  if (!boxes.length) return doc.getElementById(`${id}-hint`) ? '' : undefined;
  const byDay = {};
  for (const b of boxes) if (b.checked) (byDay[b.getAttribute('data-meal-day')] ||= []).push(b.getAttribute('data-meal-type'));
  return serializeMeals(byDay);
}

/** Readable summary of stored meals with the total („Pátek: Snídaně, Oběd · … (380 Kč)“). */
export function formatMealsSummary(value, lang, offer) {
  const byDay = parseMealEntitlements({ meals: value }).byDay;
  const days = Object.keys(byDay);
  if (!days.length) return '';
  const text = days.map((day) => `${lang === 'en' ? (DAY_EN[day] || day) : day}: ${MEAL_TYPES.filter((tp) => byDay[day].includes(tp)).map((tp) => t(lang, `meal${tp}`)).join(', ')}`).join(' · ');
  const total = lecturerMealsTotal(byDay, offer?.mealPrices || {});
  return total ? `${text} (${t(lang, 'mealsTotal', { total })})` : text;
}

/** Notice under a stay field: registration reminder for a full stay, price per night at accommodation. */
export function stayFieldNotice(field, values, offer, lang) {
  if (field.entity !== 'lecturer') return '';
  if (field.key === 'stay_type' && values?.stay_type === STAY_TYPE_FULL) return t(lang, 'stayFullNotice');
  if (field.key === 'accommodation_wanted' && Number(offer?.nightPrice) > 0) return t(lang, 'accommodationPriceNotice', { price: offer.nightPrice });
  return '';
}

const attr = (v) => String(v ?? '').replace(/["\\]/g, '\\$&');

/**
 * Selector of the control to focus after a profile redraw, or '' when the change cannot alter
 * the stay fields or meals (other radios keep arrow-key focus; half-typed dates do not redraw).
 * @param {HTMLElement} el Changed input.
 */
export function stayRedrawFocus(el) {
  if (!el?.closest?.('#lecProfileContainer')) return '';
  const name = el.getAttribute?.('name') || '';
  if (el.type === 'radio') return /^lec-lecturer-(stay_type|meals_wanted)$/.test(name) ? `input[name="${attr(name)}"][value="${attr(el.value)}"]` : '';
  const day = el.getAttribute?.('data-meal-day');
  if (el.type === 'checkbox') return day ? `input[data-meal-of="${attr(el.getAttribute('data-meal-of'))}"][data-meal-day="${attr(day)}"][data-meal-type="${attr(el.getAttribute('data-meal-type'))}"]` : '';
  if (!/^lec-lecturer-stay_duration-/.test(el.id || '')) return '';
  const v = String(el.value || '');
  if (el.type === 'date' && !(/^2\d{3}-\d{2}-\d{2}$/.test(v) && (!el.min || v >= el.min) && (!el.max || v <= el.max))) return '';
  return `#${el.id}`;
}

/** Render context of a field for `renderPortalField`: stay offer, stay range (meal grid) and notice. */
export const stayFieldCtx = (field, values, offer, lang) => ({ offer, stay: values?.stay_duration, notice: stayFieldNotice(field, values, offer, lang) });

/** Preferred slots allowed by a short stay (null = all; a full stay hides the stay field). @param {object} field @param {object[]} shownLecturer Rendered lecturer fields. */
export const stayAllowedSlots = (field, shownLecturer, lecturer, offer) => (field.type === 'slots' && shownLecturer.some((f) => f.key === 'stay_duration')
  ? slotsWithinStay({ options: field.options, days: offer?.days || [], stay: lecturer?.stay_duration }) : null);
