// =============================================================================
//  Layer 0 Domain: migrace hodnot registrací na číselníky (epic #102, PR4).
//  Čistá logika bez DB: návrh mapování starých hodnot („Název - Lektor“)
//  na položky číselníku, aliasy starých názvů a zpětné mapování pro vrácení.
// =============================================================================

import { fold } from '../validate.js';
import { splitWorkshopLabel } from './catalog-seed.js';
import { checkAccommodationBedChoice } from './catalog-options.js';

const lower = (v) => String(v ?? '').trim().toLowerCase();

/** Stavy návrhu: beze změny, automaticky, návrh k potvrzení, sirotek. */
export const MIGRATION_STATUSES = ['ok', 'auto', 'suggest', 'orphan'];

/**
 * Levenshteinova vzdálenost (počet úprav znaků).
 * @param {string} a
 * @param {string} b
 */
export function editDistance(a, b) {
  const s = String(a);
  const t = String(b);
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[t.length];
}

/** Najde položku podle aktuální hodnoty nebo aliasu (bez ohledu na velikost písmen). */
function matchItem(items, value) {
  const key = lower(value);
  if (!key) return null;
  const exact = items.find((i) => lower(i.value) === key);
  if (exact) return { item: exact, via: 'value' };
  const alias = items.find((i) => (i.aliases || []).some((a) => lower(a) === key));
  return alias ? { item: alias, via: 'alias' } : null;
}

/** Nejpodobnější položka (bez diakritiky); null, když je moc daleko. */
function closestItem(items, value) {
  const wanted = fold(value).trim();
  if (!wanted) return null;
  let best = null;
  for (const item of items) {
    for (const candidate of [item.value, ...(item.aliases || [])]) {
      const d = editDistance(wanted, fold(candidate).trim());
      if (!best || d < best.distance) best = { item, distance: d };
    }
  }
  const limit = Math.max(2, Math.round(wanted.length * 0.2));
  return best && best.distance <= limit ? best.item : null;
}

/**
 * Navrhne cíl pro jednu dnešní hodnotu pole.
 * @param {string} value uložená hodnota
 * @param {Array<{ value: string, aliases?: string[] }>} items položky číselníku pro pole
 * @param {{ workshop?: boolean }} [opts] workshop = hodnota může být „Název - Lektor“
 * @returns {{ status: 'ok'|'auto'|'suggest'|'orphan', target: string }}
 */
export function proposeValueMapping(value, items, { workshop = false } = {}) {
  const list = items || [];
  const direct = matchItem(list, value);
  if (direct?.via === 'value') return { status: 'ok', target: direct.item.value };
  if (direct) return { status: 'auto', target: direct.item.value };
  const title = workshop ? splitWorkshopLabel(value).title : '';
  const byTitle = title ? matchItem(list, title) : null;
  if (byTitle) return { status: 'auto', target: byTitle.item.value };
  const close = closestItem(list, title || value);
  if (close) return { status: 'suggest', target: close.value };
  return { status: 'orphan', target: '' };
}

/**
 * Doplní staré názvy do aliasů řádku; aktuální hodnota mezi aliasy nikdy není.
 * @param {Record<string, string[]>} aliases dosavadní aliasy řádku
 * @param {string} column klíč sloupce
 * @param {string[]} oldValues staré názvy
 * @param {string} currentValue aktuální hodnota sloupce
 * @returns {Record<string, string[]>}
 */
export function withAliases(aliases, column, oldValues, currentValue) {
  const current = lower(currentValue);
  const merged = [];
  const seen = new Set();
  for (const v of [...(aliases?.[column] || []), ...oldValues]) {
    const text = String(v ?? '').trim();
    const key = text.toLowerCase();
    if (!text || key === current || seen.has(key)) continue;
    seen.add(key);
    merged.push(text);
  }
  return { ...(aliases || {}), [column]: merged };
}

/**
 * Zpětné mapování pro „Vrátit migraci“: cílová hodnota → původní hodnota.
 * Když na jeden cíl vedlo víc původních hodnot, vyhraje ta z ručního seznamu pole.
 * @param {Record<string, string>} mapping původní hodnota → cíl (jedno pole)
 * @param {string[]} staticOptions ruční seznam pole z src/fields.js
 * @returns {Record<string, string>} klíč = cíl malými písmeny
 */
export function buildReverseMapping(mapping, staticOptions = []) {
  const preferred = new Set(staticOptions.map(lower));
  const reverse = {};
  for (const [from, to] of Object.entries(mapping || {})) {
    const key = lower(to);
    if (!key) continue;
    if (!(key in reverse) || (preferred.has(lower(from)) && !preferred.has(lower(reverse[key])))) reverse[key] = from;
  }
  return reverse;
}

/**
 * Zkontroluje obsazená lůžka z registrací proti konfiguraci objektů a pokojů z číselníků.
 * Vrací jen souhrnné počty (bez jmen účastníků, ADR-003).
 * @param {Array<{ house: string, bed: string, count: number }>} bedRows
 * @param {Array<object>} houseConfigs
 * @returns {{ okCount: number, orphanCount: number, issues: Array<{ house: string, bed: string, count: number, reason: string }> }}
 */
export function inspectAccommodationBeds(bedRows, houseConfigs) {
  let okCount = 0;
  let orphanCount = 0;
  const issues = [];
  for (const row of bedRows || []) {
    const house = String(row.house ?? '').trim();
    const bed = String(row.bed ?? '').trim();
    const count = Number(row.count || 0);
    if (!house || !bed || count <= 0) continue;
    const check = checkAccommodationBedChoice(houseConfigs, house, bed);
    if (check.ok) {
      okCount += count;
    } else {
      orphanCount += count;
      issues.push({ house, bed, count, reason: check.error });
    }
  }
  return { okCount, orphanCount, issues };
}
