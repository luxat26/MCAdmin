// =============================================================================
//  Layer 0 Domain: podmíněná logika formuláře (issue #121 / produkční ticket #9)
//  Čistý modul bez závislostí – stejný soubor běží na serveru i v prohlížeči
//  (servíruje ho /js/shared/form-rules.js), aby se logika nikde nekopírovala.
// =============================================================================

/** Sekce veřejného formuláře (SSOT pro server i participant.js). */
export const FORM_SECTIONS = [
  { id: 'sec-personal', title: 'Osobní údaje', groups: ['personal', 'address', 'casd', 'event'] },
  { id: 'sec-accommodation', title: 'Ubytování', groups: ['accommodation'] },
  { id: 'sec-catering', title: 'Strava', groups: ['catering'] },
  { id: 'sec-workshops', title: 'Workshopy', groups: ['workshops', 'groups'] },
  { id: 'sec-finance', title: 'Platba & tričko', groups: ['merch', 'discounts', 'volunteer', 'finance', 'emergency', 'other'] },
];

export const RULE_OPS = ['eq', 'neq', 'in', 'contains', 'empty', 'not_empty'];
const VALUELESS_OPS = new Set(['empty', 'not_empty']);
const MAX_RULES = 100;
const MAX_ACTIONS = 20;
const MAX_DEPTH = 3;
const MAX_TEXT = 200;
const MAX_PASSES = 5;
const MAX_DISCOUNT_AMOUNT = 100000;

export class RuleError extends Error {}

const str = (v) => {
  if (v === true) return 'Ano';
  if (v === false) return 'Ne';
  if (typeof v === 'object' && v !== null) return '';
  return String(v ?? '').trim();
};
const low = (v) => str(v).toLowerCase();

/** Výběr lůžka: objekt a lůžko patří k sobě. */
const BED_FIELDS = ['accommodation_house', 'accommodation_bed'];

/** Pole, která vyplňuje jen server nebo organizátor: z veřejného formuláře se neberou a pravidla je vidí prázdná. */
export const INTERNAL_FIELD_KEYS = new Set(['total_price', 'payment_status', 'variable_symbol', 'referral']);

/**
 * Vestavěné podmínky platné i bez uložených pravidel – jediná definice pro prohlížeč i server (#375).
 * Prázdná spouštěcí otázka závislá pole skryje.
 */
const BUILT_IN_RULES = [
  { id: '_tshirt', when: { field: 'tshirt_wanted', op: 'neq', value: 'Ano' }, then: [{ action: 'hide', fields: ['tshirt_size', 'tshirt_color'] }] },
  { id: '_saturday', when: { field: 'participant_group', op: 'not_contains', value: 'sobot' }, then: [{ action: 'hide', fields: ['sobotar_meals', 'stay_afternoon_saturday'] }] },
  { id: '_sibling_names', when: { field: 'sibling_discount', op: 'neq', value: 'Ano' }, then: [{ action: 'hide', fields: ['sibling_first_name', 'sibling_last_name'] }] },
];

/**
 * Přidá k pravidlům formuláře vestavěné podmínky (tričko, sobotář, sourozenec).
 * Není-li spouštěcí otázka v ročníku, zůstanou závislá pole skrytá. Není-li v něm objekt, platí totéž
 * pro celý výběr ubytování; bez otázky na lůžko se vybírá jen objekt (#376).
 * @param {Array<object>|null|undefined} rules
 * @param {Record<string, unknown>} values odpovědi; klíč má každá otázka, která v ročníku je
 */
export function withBuiltInRules(rules, values, availableKeys = Object.keys(values || {})) {
  const always = { all: [] };
  const available = new Set(availableKeys);
  const availableRules = (rules || []).filter((rule) => conditionFields(rule?.when).every((key) => available.has(key)));
  return [
    ...availableRules,
    ...BUILT_IN_RULES.map((r) => (r.when.field in values ? r : { ...r, when: always })),
    ...('accommodation_house' in values ? [] : [{ id: '_bed_fields', when: always, then: [{ action: 'hide', fields: ['accommodation_house'] }] }]),
  ];
}

/**
 * Najde možnost výběru: přesná shoda, pak bez ohledu na velikost písmen, pak starý název položky číselníku.
 * @param {string[]} options
 * @param {unknown} value
 * @param {Record<string, string>|null} [aliases] starý název (malými písmeny) → aktuální hodnota
 * @returns {string|undefined}
 */
export function matchOption(options, value, aliases = null) {
  const text = str(value);
  const byText = (wanted) => options.find((o) => low(o) === low(wanted));
  return options.find((o) => o === text) ?? byText(text) ?? byText(aliases?.[low(text)] ?? text);
}

function cleanText(value, what) {
  const text = str(value);
  if (text.length > MAX_TEXT) throw new RuleError(`${what}: hodnota je delší než ${MAX_TEXT} znaků.`);
  return text;
}

function requireField(key, fieldKeys, what) {
  const k = str(key);
  if (!fieldKeys.has(k)) throw new RuleError(`${what}: otázka „${k || '?'}“ ve formuláři neexistuje.`);
  return k;
}

function normalizeCondition(cond, fieldKeys, label, depth = 0) {
  if (!cond || typeof cond !== 'object') throw new RuleError(`${label}: chybí podmínka.`);
  for (const join of ['all', 'any']) {
    if (cond[join] === undefined) continue;
    if (depth >= MAX_DEPTH) throw new RuleError(`${label}: podmínky jsou zanořené příliš hluboko.`);
    if (!Array.isArray(cond[join]) || cond[join].length === 0) throw new RuleError(`${label}: skupina podmínek je prázdná.`);
    return { [join]: cond[join].map((c) => normalizeCondition(c, fieldKeys, label, depth + 1)) };
  }
  const field = requireField(cond.field, fieldKeys, label);
  const op = str(cond.op);
  if (!RULE_OPS.includes(op)) throw new RuleError(`${label}: neznámé porovnání „${op}“.`);
  if (VALUELESS_OPS.has(op)) return { field, op };
  if (op === 'in') {
    if (!Array.isArray(cond.value) || cond.value.length === 0) throw new RuleError(`${label}: „je jedna z“ potřebuje seznam hodnot.`);
    return { field, op, value: cond.value.slice(0, 50).map((v) => cleanText(v, label)) };
  }
  return { field, op, value: cleanText(cond.value, label) };
}

function normalizeAction(action, fieldKeys, label) {
  const type = str(action?.action);
  if (type === 'hide') {
    const fields = Array.isArray(action.fields) ? action.fields : [];
    if (!fields.length) throw new RuleError(`${label}: vyberte otázky ke skrytí.`);
    return { action: 'hide', fields: [...new Set(fields.map((f) => requireField(f, fieldKeys, label)))] };
  }
  if (type === 'hide_section') {
    const section = str(action.section);
    if (!FORM_SECTIONS.some((s) => s.id === section)) throw new RuleError(`${label}: neznámá sekce „${section}“.`);
    return { action: 'hide_section', section };
  }
  if (type === 'set') {
    return {
      action: 'set',
      field: requireField(action.field, fieldKeys, label),
      value: cleanText(action.value, label),
      lock: action.lock === true,
    };
  }
  if (type === 'discount') {
    const hasAmount = action.amount !== undefined && action.amount !== null && action.amount !== '';
    const hasPercent = action.percent !== undefined && action.percent !== null && action.percent !== '';
    if (hasAmount && hasPercent) {
      throw new RuleError(`${label}: sleva může být zadána buď v Kč, nebo v %, ne obojí současně.`);
    }
    if (!hasAmount && !hasPercent) {
      throw new RuleError(`${label}: zadejte výši slevy v Kč nebo v %.`);
    }
    const discountLabel = cleanText(action.label, label);
    if (hasPercent) {
      const percent = Number(action.percent);
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
        throw new RuleError(`${label}: procentní sleva musí být větší než 0 a nejvýš 100 %.`);
      }
      return { action: 'discount', label: discountLabel, percent };
    }
    const amount = Number(action.amount);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0 || amount > MAX_DISCOUNT_AMOUNT) {
      throw new RuleError(`${label}: sleva v Kč musí být celé kladné číslo (1–100 000 Kč).`);
    }
    return { action: 'discount', label: discountLabel, amount };
  }
  throw new RuleError(`${label}: neznámá akce „${type}“.`);
}

/**
 * Ověří a znormalizuje pravidla formuláře. Chyby hlásí česky (RuleError).
 * @param {unknown} raw
 * @param {{ fieldKeys: Iterable<string> }} ctx
 * @returns {Array<{ id: string, enabled: boolean, when: object, then: object[] }>}
 */
export function normalizeRules(raw, { fieldKeys }) {
  if (!Array.isArray(raw)) throw new RuleError('Pravidla musí být seznam.');
  if (raw.length > MAX_RULES) throw new RuleError(`Formulář může mít nejvýš ${MAX_RULES} pravidel.`);
  const keys = new Set(fieldKeys);
  const seenIds = new Set();
  return raw.map((rule, i) => {
    const label = `Pravidlo ${i + 1}`;
    if (!rule || typeof rule !== 'object') throw new RuleError(`${label}: neplatný zápis.`);
    let id = str(rule.id).slice(0, 40) || `r${i + 1}`;
    while (seenIds.has(id)) id = `${id}_${i + 1}`;
    seenIds.add(id);
    const actions = Array.isArray(rule.then) ? rule.then : [];
    if (!actions.length) throw new RuleError(`${label}: přidejte alespoň jednu akci.`);
    if (actions.length > MAX_ACTIONS) throw new RuleError(`${label}: nejvýš ${MAX_ACTIONS} akcí.`);
    return {
      id,
      enabled: rule.enabled !== false,
      when: normalizeCondition(rule.when, keys, label),
      then: actions.map((a) => normalizeAction(a, keys, label)),
    };
  });
}

/**
 * Vyhodnotí podmínku (list nebo skupinu all/any) nad hodnotami formuláře.
 * @param {object} cond
 * @param {Record<string, unknown>} values
 */
export function evaluateCondition(cond, values) {
  if (Array.isArray(cond?.all)) return cond.all.every((c) => evaluateCondition(c, values));
  if (Array.isArray(cond?.any)) return cond.any.some((c) => evaluateCondition(c, values));
  const actual = low(values?.[cond?.field]);
  switch (cond?.op) {
    case 'eq': return actual === low(cond.value);
    case 'neq': return actual !== low(cond.value);
    case 'in': return (Array.isArray(cond.value) ? cond.value : []).some((v) => low(v) === actual);
    case 'contains': return actual.includes(low(cond.value));
    case 'not_contains': return !actual.includes(low(cond.value)); // jen vestavěné podmínky
    case 'empty': return actual === '';
    case 'not_empty': return actual !== '';
    default: return false;
  }
}

/** Mapa klíč pole → skupina (s ohledem na přesun pole ve fieldsConfig). */
export function buildFieldGroups(fields, fieldsConfig = {}) {
  const out = {};
  for (const f of fields || []) out[f.key] = str(fieldsConfig?.[f.key]?.group) || f.group || 'other';
  return out;
}

function applyOnce(rules, values, fieldGroups) {
  const hiddenFields = new Set();
  const sets = {};
  const discounts = [];
  for (const rule of rules) {
    if (rule.enabled === false || !evaluateCondition(rule.when, values)) continue;
    for (const a of rule.then) {
      if (a.action === 'hide') a.fields.forEach((k) => hiddenFields.add(k));
      else if (a.action === 'hide_section') {
        const groups = FORM_SECTIONS.find((s) => s.id === a.section)?.groups || [];
        for (const [key, group] of Object.entries(fieldGroups)) if (groups.includes(group)) hiddenFields.add(key);
      } else if (a.action === 'set') sets[a.field] = { value: a.value, lock: a.field === 'sibling_discount' && low(a.value) === 'ano' ? false : !!a.lock };
      else if (a.action === 'discount') {
        discounts.push(a.percent !== undefined
          ? { label: a.label || '', percent: a.percent }
          : { label: a.label || '', amount: a.amount });
      }
    }
  }
  // Objekt a lůžko se vybírají společně, skrytí jednoho skryje celý výběr; hodnota zamčená pravidlem zůstane.
  if (BED_FIELDS.some((k) => hiddenFields.has(k))) BED_FIELDS.filter((k) => !sets[k]?.lock).forEach((k) => hiddenFields.add(k));
  return { hiddenFields, sets, discounts };
}

export const conditionFields = (cond) => (cond?.all || cond?.any)?.flatMap(conditionFields) ?? [cond?.field];

/** Je pole v podmínce pravidla (vč. skupin all/any)? */
export const dependsOnField = (rule, key) => conditionFields(rule?.when).includes(key);

/**
 * Rozhoduje odpověď na otázku (i přes další pravidla) o tom, co pravidla udělají s ní samotnou?
 * @param {Array<object>} rules
 * @param {string} key
 * @param {Record<string, string>} fieldGroups z buildFieldGroups()
 */
export function dependsOnItself(rules, key, fieldGroups) {
  const sources = new Set([key]); // roste během průchodu
  for (const source of sources) {
    for (const rule of rules) {
      if (rule.enabled === false || !dependsOnField(rule, source)) continue;
      const { hiddenFields, sets } = applyOnce([{ ...rule, when: { all: [] } }], {}, fieldGroups);
      if (hiddenFields.has(key) || sets[key]) return true;
      [...hiddenFields, ...Object.keys(sets)].forEach((k) => sources.add(k));
      if (BED_FIELDS.some((k) => hiddenFields.has(k))) sources.add('accommodation');
    }
  }
  return false;
}

/**
 * Určuje objekt pravidlo v ročníku, kde se vybírá jen objekt bez lůžka? Pak není z čeho vybírat (#376).
 * Závisí-li zámek na výběru ubytování nebo jiné pravidlo na zájmu o ně, účastník volí dál.
 */
const isHouseLockedAlone = (rules, input, sets, fieldGroups) => !!sets.accommodation_house?.lock && !('accommodation_bed' in input)
  && !rules.some((r) => r.enabled !== false && dependsOnField(r, 'accommodation')) && !dependsOnItself(rules, 'accommodation_house', fieldGroups);

/**
 * Vyhodnotí pravidla až do ustálení (skryté pole se vyprázdní, zamčené „vyplň“ se propíše,
 * což může zapnout/vypnout další pravidla). Skrytí má přednost před vyplněním.
 * @param {Array<object>} rules znormalizovaná pravidla
 * @param {Record<string, unknown>} input odpovědi účastníka vč. skrytých polí; stránka i server vyhodnocují tytéž (#375)
 * @param {Record<string, string>} fieldGroups z buildFieldGroups()
 * @returns {{ hiddenFields: Set<string>, sets: Record<string, { value: string, lock: boolean }>, discounts: Array<{ label: string, amount?: number, percent?: number }>, values: Record<string, unknown>, houseLockedAlone: boolean }} `houseLockedAlone` = výběr ubytování se neukazuje, platí zamčený objekt
 */
export function resolveRules(rules, input, fieldGroups = {}) {
  let values = { ...(input || {}) };
  let state = { hiddenFields: new Set(), sets: {}, discounts: [] };
  let prevKey = '';
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    state = applyOnce(rules || [], values, fieldGroups);
    const next = { ...(input || {}) };
    for (const [k, s] of Object.entries(state.sets)) if (s.lock) next[k] = s.value;
    // „Mám zájem o ubytování“ zaškrtává výběr lůžka, bez něj neplatí.
    if (BED_FIELDS.some((k) => state.hiddenFields.has(k)) && !state.sets.accommodation?.lock && low(next.accommodation) === 'ano') next.accommodation = 'Ne';
    for (const k of state.hiddenFields) next[k] = '';
    values = next;
    const key = JSON.stringify([[...state.hiddenFields].sort(), state.sets, state.discounts]);
    if (key === prevKey) break;
    prevKey = key;
  }
  for (const k of state.hiddenFields) delete state.sets[k];
  // Zamčený objekt bez otázky na lůžko nemá účastník kde vybrat, zájem o ubytování proto plyne z objektu (#376).
  const houseLockedAlone = isHouseLockedAlone(rules || [], input || {}, state.sets, fieldGroups);
  if (houseLockedAlone && !state.hiddenFields.has('accommodation') && !state.sets.accommodation?.lock) {
    values.accommodation = ['', 'nepotřebuji ubytování'].includes(low(values.accommodation_house)) ? 'Ne' : 'Ano';
  }
  return { ...state, values, houseLockedAlone };
}
