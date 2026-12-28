// =============================================================================
//  Layer 0 Domain: removes references to a deleted custom question (#357)
//  Every function returns its input unchanged (same reference) when it does not mention the key.
// =============================================================================

import { isColumnFilterActive } from './column-filters.js';
import { evaluateCondition, FORM_SECTIONS } from './form-rules.js';

const withoutKey = (obj, key) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const mentionsKey = (list, key) => Array.isArray(list) && list.includes(key);

/** Storable form of a condition that always holds: every answer, even an empty one, contains ''. */
const ALWAYS = { field: 'first_name', op: 'contains', value: '' };
const NEGATED_OP = { eq: 'neq', neq: 'eq', empty: 'not_empty', not_empty: 'empty' };

/** Joins conditions, some of them already decided (true/false), into the simplest equal condition. */
function joinConditions(join, parts) {
  const deciding = join === 'any';
  if (parts.includes(deciding)) return deciding;
  const rest = parts.filter((p) => typeof p !== 'boolean').flatMap((p) => (Array.isArray(p?.[join]) ? p[join] : [p]));
  if (!rest.length) return !deciding;
  return rest.length === 1 ? rest[0] : { [join]: rest };
}

/** Opposite condition. "Does not contain" cannot be stored, so it becomes false: a rule may narrow, never widen. */
function negateCondition(cond) {
  if (typeof cond === 'boolean') return !cond;
  if (Array.isArray(cond.all)) return joinConditions('any', cond.all.map(negateCondition));
  if (Array.isArray(cond.any)) return joinConditions('all', cond.any.map(negateCondition));
  if (cond.op === 'in') return joinConditions('all', (Array.isArray(cond.value) ? cond.value : []).map((value) => ({ field: cond.field, op: 'neq', value })));
  return NEGATED_OP[cond.op] ? { ...cond, op: NEGATED_OP[cond.op] } : false;
}

/** Replaces every comparison of the question by `resolve(leaf)`; a fully decided condition becomes true/false. */
function pruneCondition(cond, key, resolve) {
  const join = ['all', 'any'].find((j) => Array.isArray(cond?.[j]));
  if (!join) return cond?.field === key ? resolve(cond) : cond;
  const parts = cond[join].map((c) => pruneCondition(c, key, resolve));
  return parts.every((p, i) => p === cond[join][i]) ? cond : joinConditions(join, parts);
}

/** Enabled rules that force the value of the question, in order of precedence (hiding wins over a locked value). */
function forcedValues(rules, key, group) {
  const locks = [];
  const hides = [];
  for (const rule of rules) {
    if (!isObject(rule) || rule.enabled === false || !isObject(rule.when) || !Array.isArray(rule.then)) continue;
    for (const a of rule.then) {
      const hidden = (a?.action === 'hide' && mentionsKey(a.fields, key))
        || (a?.action === 'hide_section' && FORM_SECTIONS.some((s) => s.id === a.section && s.groups.includes(group)));
      if (hidden) hides.push({ when: rule.when, value: '' });
      else if (a?.action === 'set' && a.field === key && a.lock) locks.push({ when: rule.when, value: a.value });
    }
  }
  return [...locks, ...hides];
}

function pruneActions(actions, key) {
  return actions.flatMap((a) => {
    if (a?.action === 'set' && a.field === key) return [];
    if (a?.action !== 'hide' || !mentionsKey(a.fields, key)) return [a];
    const rest = a.fields.filter((k) => k !== key);
    return rest.length ? [{ ...a, fields: rest }] : [];
  });
}

/**
 * Removes the question from form rules so that they keep the result they had while it was unanswered.
 * A rule that could never apply or that lost its last action is dropped.
 * @param {Array<object>} rules
 * @param {string} key
 * @param {{ emptyValue?: string, group?: string }} [question={}] value of the unanswered question (an unticked `bool` is "Ne") and its group
 * @returns {Array<object>}
 */
export function removeFieldFromRules(rules, key, { emptyValue = '', group = '' } = {}) {
  const holds = (leaf, value) => evaluateCondition(leaf, { [key]: value });
  const forced = forcedValues(rules, key, group)
    .map((f) => ({ ...f, when: pruneCondition(f.when, key, (leaf) => holds(leaf, emptyValue)) }));
  const resolve = (leaf) => forced.reduce((result, { when, value }) => (holds(leaf, value)
    ? joinConditions('any', [when, result])
    : joinConditions('all', [negateCondition(when), result])), holds(leaf, emptyValue));
  const next = rules.flatMap((rule) => {
    if (!isObject(rule)) return [rule];
    const pruned = pruneCondition(rule.when, key, resolve);
    if (pruned === false && rule.when !== false) return [];
    const when = pruned === true && rule.when !== true ? { ...ALWAYS } : pruned;
    const actions = Array.isArray(rule.then) ? pruneActions(rule.then, key) : rule.then;
    const sameActions = !Array.isArray(actions) || (actions.length === rule.then.length && actions.every((a, i) => a === rule.then[i]));
    if (when === rule.when && sameActions) return [rule];
    return actions?.length !== 0 ? [{ ...rule, when, then: actions }] : [];
  });
  return next.length === rules.length && next.every((r, i) => r === rules[i]) ? rules : next;
}

/**
 * Removes the question from a saved view config or a synced Google Sheets tab record. A filter by the question stays,
 * because without it the view would show everybody; hasForbiddenFilter() then stops the view and its tab (#485).
 * @param {object} config
 * @param {string} key
 * @param {{ sortKey: string, dirKey: string }} names property names of the sort column and direction
 * @returns {object}
 */
export function removeFieldFromView(config, key, { sortKey, dirKey }) {
  if (!isObject(config)) return config;
  const patch = {};
  for (const prop of ['columns', 'allowedColumns']) {
    if (mentionsKey(config[prop], key)) patch[prop] = config[prop].filter((k) => k !== key);
  }
  // An empty column list means "all columns", so a view that showed only this question keeps just the ID.
  if (patch.columns?.length === 0) patch.columns = ['id'];
  if (isObject(config.filters) && Object.hasOwn(config.filters, key) && !isColumnFilterActive(key, config.filters[key])) patch.filters = withoutKey(config.filters, key);
  if (config[sortKey] === key) Object.assign(patch, { [sortKey]: 'id', [dirKey]: 'asc' });
  if (isObject(config.rowSnapshots) && Object.values(config.rowSnapshots).some((r) => isObject(r) && Object.hasOwn(r, key))) {
    patch.rowSnapshots = Object.fromEntries(Object.entries(config.rowSnapshots).map(([id, r]) => [id, isObject(r) ? withoutKey(r, key) : r]));
  }
  return Object.keys(patch).length ? { ...config, ...patch } : config;
}
