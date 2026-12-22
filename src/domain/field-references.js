// =============================================================================
//  Layer 0 Domain: removes references to a deleted custom question (#357)
//  Every function returns its input unchanged (same reference) when it does not mention the key.
// =============================================================================

import { evaluateCondition } from './form-rules.js';

const withoutKey = (obj, key) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const mentionsKey = (list, key) => Array.isArray(list) && list.includes(key);

/**
 * Removes the question from a condition. A part decided by the missing answer alone becomes true/false:
 * an unmet part of `all` keeps the whole group unmet, so the rest never starts to apply more widely.
 * @param {object} cond
 * @param {string} key
 * @returns {object|boolean}
 */
function pruneCondition(cond, key) {
  const join = ['all', 'any'].find((j) => Array.isArray(cond?.[j]));
  if (!join) return cond?.field === key ? evaluateCondition(cond, {}) : cond;
  const parts = cond[join].map((c) => pruneCondition(c, key));
  if (parts.every((p, i) => p === cond[join][i])) return cond;
  if (join === 'all' && parts.includes(false)) return false;
  const rest = parts.filter((p) => typeof p !== 'boolean');
  return rest.length ? { ...cond, [join]: rest } : parts.includes(true);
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
 * Removes the question from form rules; a rule left without a condition or an action is dropped.
 * @param {Array<object>} rules
 * @param {string} key
 * @returns {Array<object>}
 */
export function removeFieldFromRules(rules, key) {
  const next = rules.flatMap((rule) => {
    if (!isObject(rule)) return [rule];
    const when = pruneCondition(rule.when, key);
    if (typeof when === 'boolean') return [];
    const actions = Array.isArray(rule.then) ? pruneActions(rule.then, key) : rule.then;
    const sameActions = !Array.isArray(actions) || (actions.length === rule.then.length && actions.every((a, i) => a === rule.then[i]));
    if (when === rule.when && sameActions) return [rule];
    return actions?.length !== 0 ? [{ ...rule, when, then: actions }] : [];
  });
  return next.length === rules.length && next.every((r, i) => r === rules[i]) ? rules : next;
}

/**
 * Removes the question from a saved view config or a synced Google Sheets tab record.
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
  if (isObject(config.filters) && Object.hasOwn(config.filters, key)) patch.filters = withoutKey(config.filters, key);
  if (config[sortKey] === key) Object.assign(patch, { [sortKey]: 'id', [dirKey]: 'asc' });
  if (isObject(config.rowSnapshots) && Object.values(config.rowSnapshots).some((r) => isObject(r) && Object.hasOwn(r, key))) {
    patch.rowSnapshots = Object.fromEntries(Object.entries(config.rowSnapshots).map(([id, r]) => [id, isObject(r) ? withoutKey(r, key) : r]));
  }
  return Object.keys(patch).length ? { ...config, ...patch } : config;
}
