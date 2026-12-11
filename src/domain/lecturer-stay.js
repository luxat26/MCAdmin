// =============================================================================
//  Layer 0 Domain: délka pobytu, ubytování a strava lektora (issue #277).
//  Čistý modul bez závislostí (ZERO imports) – stejný soubor běží na serveru
//  i v prohlížeči (/js/shared/lecturer-stay.js).
// =============================================================================

export const STAY_TYPE_FULL = 'Celý MC';
export const STAY_TYPE_SHORT = 'Na otočku';
/** Pole lektora, která dávají smysl jen u pobytu „na otočku“. */
export const SHORT_STAY_KEYS = Object.freeze(['stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals']);
export const MEAL_ORDER = Object.freeze(['S', 'O', 'V']);

// První jídlo dne příjezdu a poslední jídlo dne odjezdu podle části dne (index do MEAL_ORDER).
const FIRST_MEAL_ON_ARRIVAL = { '': 0, dopoledne: 1, odpoledne: 2, večer: 3 };
const LAST_MEAL_ON_DEPARTURE = { '': 2, dopoledne: 0, odpoledne: 1, večer: 2 };

const fold = (v) => String(v ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const has = (answers, key) => Object.prototype.hasOwnProperty.call(answers || {}, key);

/**
 * Klíče lektora, které se podle odpovědí nemají zobrazit ani uložit.
 * Pravidlo platí jen pro pole, která schéma portálu zobrazuje (`visibleKeys`), a jen
 * když je řídicí odpověď v `answers` (částečná úprava bez ní nic neskrývá).
 * @param {Record<string, unknown>} answers
 * @param {Set<string>} visibleKeys
 * @returns {Set<string>}
 */
export function hiddenStayKeys(answers, visibleKeys) {
  const hidden = new Set();
  if (visibleKeys.has('stay_type') && has(answers, 'stay_type') && fold(answers.stay_type) !== fold(STAY_TYPE_SHORT)) {
    for (const key of SHORT_STAY_KEYS) hidden.add(key);
  }
  if (visibleKeys.has('meals_wanted') && has(answers, 'meals_wanted') && fold(answers.meals_wanted) !== 'ano') hidden.add('meals');
  return hidden;
}

/**
 * Klíče, které se mají u lektora vymazat: jen po výslovné volbě „Celý MC“ (ubytování, strava,
 * termín) nebo „Ne“ u stravy (vybraná jídla). Nevyplněná volba skryje pole, ale nic nemaže –
 * starší odpovědi lektorů před #277 tak při úpravě nezmizí.
 * @param {Record<string, unknown>} answers
 * @param {Set<string>} visibleKeys
 * @returns {Set<string>}
 */
export function clearedStayKeys(answers, visibleKeys) {
  const cleared = new Set();
  if (visibleKeys.has('stay_type') && fold(answers?.stay_type) === fold(STAY_TYPE_FULL)) {
    for (const key of SHORT_STAY_KEYS) cleared.add(key);
  }
  if (visibleKeys.has('meals_wanted') && fold(answers?.meals_wanted) === 'ne') cleared.add('meals');
  return cleared;
}

/**
 * Jídla, která lektor v termínu pobytu stihne (pořadí podle dnů akce, jídla S, O, V).
 * Bez dat akce nejde den v týdnu převést na datum – nabídne se celá nabídka jídel.
 * @param {{ days?: Array<{ date: string, day: string }>, mealPlan?: Record<string, string[]>, stay?: { from?: string, fromPart?: string, to?: string, toPart?: string } }} input
 * @returns {Array<{ day: string, date: string, types: string[] }>}
 */
export function availableLecturerMeals({ days = [], mealPlan = {}, stay = {} } = {}) {
  const planTypes = (day) => MEAL_ORDER.filter((t) => (mealPlan?.[day] || []).includes(t));
  if (!days.length) return Object.keys(mealPlan || {}).map((day) => ({ day, date: '', types: planTypes(day) })).filter((d) => d.types.length);
  const from = String(stay?.from ?? ''), to = String(stay?.to ?? '');
  if (!from || !to || to < from) return [];
  const first = FIRST_MEAL_ON_ARRIVAL[stay.fromPart || ''] ?? 0;
  const last = LAST_MEAL_ON_DEPARTURE[stay.toPart || ''] ?? 2;
  return days
    .filter((d) => d.date >= from && d.date <= to)
    .map((d) => ({
      day: d.day,
      date: d.date,
      types: planTypes(d.day).filter((t) => {
        const i = MEAL_ORDER.indexOf(t);
        return (d.date !== from || i >= first) && (d.date !== to || i <= last);
      }),
    }))
    .filter((d) => d.types.length);
}

/**
 * Cena vybraných jídel (jídla bez ceny počítá za 0 Kč).
 * @param {Record<string, string[]>} chosenByDay
 * @param {Record<string, number>} mealPrices
 * @returns {number}
 */
export function lecturerMealsTotal(chosenByDay, mealPrices = {}) {
  let total = 0;
  for (const types of Object.values(chosenByDay || {})) for (const t of types) total += Number(mealPrices?.[t]) || 0;
  return total;
}
