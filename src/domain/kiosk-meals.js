// =============================================================================
//  Layer 0 Domain: výdej jídla na kiosku (issue #224)
//  Nárok se čte z textu `meals` („Pátek (S, O, V), Sobota (O, V)…“) a u sobotářů
//  ze `sobotar_meals` („Ano, oběd i večeře“). Sdíleno i s prohlížečem přes
//  /js/shared/kiosk-meals.js (výchozí den a jídlo podle času zařízení).
// =============================================================================

import { readSaturdayMeals } from './pricing.js';

export const MEAL_TYPES = [
  { key: 'S', label: 'Snídaně', icon: '🥐' },
  { key: 'O', label: 'Oběd', icon: '🍲' },
  { key: 'V', label: 'Večeře', icon: '🍝' }
];

export const MEAL_DAYS = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];

/** Konkrétní jídlo (sloupec registrace) pro den + typ, kde ho formulář nabízí. */
export const MEAL_DISH_FIELDS = { 'Pátek:O': 'lunch_friday', 'Neděle:O': 'lunch_sunday' };

const text = (v) => String(v ?? '').trim();
const fold = (v) => text(v).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const DAY_BY_FOLD = new Map(MEAL_DAYS.map((d) => [fold(d), d]));

/**
 * Přečte nárok na jídla z registrace.
 * `known: false` = text nejde spolehlivě přečíst (kiosk pak jen varuje, nealarmuje).
 * @param {{ meals?: string, sobotar_meals?: string }} row
 * @returns {{ known: boolean, byDay: Record<string, string[]> }}
 */
export function parseMealEntitlements(row = {}) {
  const byDay = {};
  const add = (day, type) => {
    byDay[day] = byDay[day] || [];
    if (!byDay[day].includes(type)) byDay[day].push(type);
  };

  const meals = text(row.meals);
  let mealsReadable = false;
  if (meals) {
    const re = /([\p{L}]+)\s*\(([^)]*)\)/gu;
    let m;
    let matched = 0;
    while ((m = re.exec(meals))) {
      const day = DAY_BY_FOLD.get(fold(m[1]));
      if (!day) continue;
      const types = m[2].split(/[\s,;]+/).map((p) => p.trim().toUpperCase()).filter((t) => t === 'S' || t === 'O' || t === 'V');
      if (!types.length) continue;
      matched++;
      for (const type of types) add(day, type);
    }
    mealsReadable = matched > 0;
  }

  const sob = fold(row.sobotar_meals);
  const saturday = readSaturdayMeals(sob);
  let sobotarReadable = saturday.readable;
  for (const type of saturday.types) add('Sobota', type);
  if (sob && !saturday.readable) { // nejednoznačný text: vydá se vše, co zmiňuje
    if (sob === 'ne' || sob.startsWith('ne,') || sob.startsWith('ne ') || /^bez\s+(strav|jidl)/.test(sob)) {
      sobotarReadable = true;
    } else {
      const NEGATED_MEAL_RE = /\b(?:bez|without|no|ne|nechci)\s+(?:snidan\w*|obed\w*|vecer\w*|breakfast\w*|lunch\w*|dinner\w*)|\b(?:snidan\w*|obed\w*|vecer\w*|breakfast\w*|lunch\w*|dinner\w*)\s+(?:ne|nechci)\b/g;
      const positiveSob = sob.replace(NEGATED_MEAL_RE, ' ');
      const hadNegation = positiveSob !== sob;
      const found = [
        [['obed', 'lunch'], 'O'],
        [['vecer', 'dinner'], 'V'],
        [['snidan', 'breakfast'], 'S']
      ].filter(([words]) => words.some((w) => positiveSob.includes(w)));
      for (const [, type] of found) add('Sobota', type);
      const leftover = positiveSob.replace(/[\s,.;:!?()-]+/g, '');
      sobotarReadable = found.length > 0 || (hadNegation && leftover === '');
    }
  }

  const known = (meals ? mealsReadable : true) && (sob ? sobotarReadable : true) && Boolean(meals || sob);
  return { known, byDay };
}

/**
 * Výchozí jídlo podle místního času: do 10:30 snídaně, do 15:30 oběd, pak večeře.
 * @param {Date} [now]
 * @returns {'S'|'O'|'V'}
 */
export function defaultMealType(now = new Date()) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 10 * 60 + 30) return 'S';
  if (minutes < 15 * 60 + 30) return 'O';
  return 'V';
}

/**
 * Výchozí den výdeje: dnešní den akce; před akcí první, po akci poslední den;
 * bez dat akce dnešní den v týdnu.
 * @param {Array<{ date: string, day: string }>} eventDays
 * @param {Date} [now]
 * @returns {string}
 */
export function defaultMealDay(eventDays = [], now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (Array.isArray(eventDays) && eventDays.length) {
    const hit = eventDays.find((d) => d.date === today);
    if (hit) return hit.day;
    return today < eventDays[0].date ? eventDays[0].day : eventDays[eventDays.length - 1].day;
  }
  return MEAL_DAYS[(now.getDay() + 6) % 7];
}

/**
 * Ověří volbu dne a jídla z požadavku.
 * @param {unknown} day
 * @param {unknown} type
 * @returns {{ day: string, type: 'S'|'O'|'V' }}
 */
export function normalizeMealChoice(day, type) {
  const cleanDay = DAY_BY_FOLD.get(fold(day));
  const cleanType = text(type).toUpperCase();
  if (!cleanDay) throw Object.assign(new Error('Neplatný den výdeje.'), { status: 400 });
  if (!MEAL_TYPES.some((t) => t.key === cleanType)) throw Object.assign(new Error('Neplatné jídlo (S, O nebo V).'), { status: 400 });
  return { day: cleanDay, type: cleanType };
}

/** @returns {string} např. „Sobota – Oběd“ */
export function mealLabel(day, type) {
  return `${day} – ${MEAL_TYPES.find((t) => t.key === type)?.label || type}`;
}
