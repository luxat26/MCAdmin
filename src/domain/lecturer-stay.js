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

const STAY_PART_RANK = { dopoledne: 0, odpoledne: 1, vecer: 2 };
const STORED_STAY_RE = /(?:(?:po|út|st|čt|pá|so|ne)\s+)?(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(dopoledne|odpoledne|večer))?/giu;

const isIsoDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return Boolean(m) && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === iso;
};

/**
 * Uložený text termínu pobytu („čt 25. 3. 2027 večer – ne 28. 3. 2027 odpoledne“) → rozsah.
 * Nerozpoznaný text vrátí v `legacy` (s prázdnými daty).
 * @param {unknown} raw
 * @returns {{ from: string, fromPart: string, to: string, toPart: string, legacy: string }}
 */
export function parseStayText(raw) {
  const text = String(raw ?? '').trim();
  const empty = { from: '', fromPart: '', to: '', toPart: '', legacy: '' };
  if (!text) return empty;
  const matches = [...text.matchAll(STORED_STAY_RE)];
  const rest = text.replace(STORED_STAY_RE, '').replace(/[\s–—-]/g, '');
  if (matches.length !== 2 || rest) return { ...empty, legacy: text };
  const [from, to] = matches.map(([, d, m, y, part]) => ({
    iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, part: (part || '').toLowerCase(),
  }));
  if (!isIsoDate(from.iso) || !isIsoDate(to.iso)) return { ...empty, legacy: text };
  return { from: from.iso, fromPart: from.part, to: to.iso, toPart: to.part, legacy: '' };
}

/**
 * Možnosti preferovaných časů („Pátek dopoledne“), které spadají do pobytu lektora.
 * `null` = bez omezení (chybí termín pobytu nebo data akce). Možnost bez rozpoznaného dne akce zůstává.
 * @param {{ options?: Array<{ value: string }>, days?: Array<{ date: string, day: string }>, stay?: { from?: string, fromPart?: string, to?: string, toPart?: string } | null }} input
 * @returns {Set<string>|null}
 */
export function slotsWithinStay({ options = [], days = [], stay = null } = {}) {
  const from = String(stay?.from ?? ''), to = String(stay?.to ?? '');
  if (!days.length || !from || !to || to < from) return null;
  const dateOfDay = new Map(days.map((d) => [fold(d.day), d.date]));
  const fromRank = STAY_PART_RANK[fold(stay.fromPart)], toRank = STAY_PART_RANK[fold(stay.toPart)];
  const allowed = new Set();
  for (const { value } of options) {
    const words = fold(value).split(/\s+/);
    const date = words.map((w) => dateOfDay.get(w)).find(Boolean);
    const rank = words.map((w) => STAY_PART_RANK[w]).find((r) => r !== undefined);
    if (!date) { allowed.add(value); continue; }
    if (date < from || date > to) continue;
    if (rank !== undefined && date === from && fromRank !== undefined && rank < fromRank) continue;
    if (rank !== undefined && date === to && toRank !== undefined && rank > toRank) continue;
    allowed.add(value);
  }
  return allowed;
}

/**
 * Uložený text preferovaných časů bez možností mimo pobyt (volná poznámka zůstává).
 * @param {string} text např. „Pátek dopoledne, Neděle odpoledne, jen po 10:00“
 * @param {Array<{ value: string, label?: { cs?: string, en?: string } }>} options
 * @param {Set<string>|null} allowed výsledek `slotsWithinStay`
 * @returns {string}
 */
export function dropSlotsOutsideStay(text, options, allowed) {
  if (!allowed || !String(text ?? '').trim()) return String(text ?? '');
  const valueOf = new Map(options.flatMap((o) => [o.value, o.label?.cs, o.label?.en].filter(Boolean).map((s) => [fold(s), o.value])));
  return String(text).split(',').map((p) => p.trim()).filter(Boolean)
    .filter((p) => !valueOf.has(fold(p)) || allowed.has(valueOf.get(fold(p)))).join(', ');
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
