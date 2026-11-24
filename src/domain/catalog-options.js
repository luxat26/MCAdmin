// =============================================================================
//  Layer 0 Domain: možnosti polí formuláře z číselníků (epic #102, PR3).
//  Čistá logika bez DB: z detailů číselníků sestaví položky výběru,
//  popisky „Název – Lektor“, kapacity a obsazenost.
// =============================================================================

/** Termíny workshopů potřebují k popisku i bloky, workshopy a lektory. */
const TERM_CATALOGS = ['workshop_terms', 'blocks', 'workshops', 'lecturers'];

const lower = (v) => String(v ?? '').trim().toLowerCase();
const rowsById = (detail) => new Map((detail?.rows || []).map((r) => [r.id, r]));

/**
 * Prázdná kapacita znamená „bez omezení“ (null), jinak celé nezáporné číslo.
 * @param {unknown} raw
 * @returns {number|null}
 */
function toCapacity(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
}

/**
 * Popisek termínu ve formuláři: „Název – Lektor, Lektor“.
 * @param {string} name
 * @param {string[]} lecturers
 */
function formatTermLabel(name, lecturers = []) {
  return lecturers.length ? `${name} – ${lecturers.join(', ')}` : name;
}

/**
 * Catalog slugy, které resolver potřebuje načíst pro daná pole.
 * @param {Array<{ catalogSource?: { catalog: string } }>} fields
 */
export function requiredCatalogSlugs(fields) {
  const slugs = new Set();
  for (const f of fields) {
    const slug = f.catalogSource?.catalog;
    if (!slug) continue;
    if (slug === 'workshop_terms') TERM_CATALOGS.forEach((s) => slugs.add(s));
    else slugs.add(slug);
  }
  return [...slugs];
}

/** Staré názvy řádku pro daný sloupec (přejmenování, migrace hodnot). */
function aliasesOf(row, key) {
  const list = row?.aliases?.[key];
  return Array.isArray(list) ? list.map((a) => String(a)) : [];
}

function termItems(source, catalogs) {
  const blocks = rowsById(catalogs.blocks);
  const workshops = rowsById(catalogs.workshops);
  const lecturers = rowsById(catalogs.lecturers);
  const wantedBlock = lower(source.filter?.block);
  const items = [];
  for (const term of catalogs.workshop_terms?.rows || []) {
    const block = blocks.get(term.data?.block);
    if (!block || (wantedBlock && lower(block.data?.code) !== wantedBlock)) continue;
    const workshop = workshops.get(term.data?.workshop);
    const name = String(workshop?.data?.name ?? '').trim();
    if (!name) continue;
    const names = (workshop.data.lecturers || []).map((id) => lecturers.get(id)?.data?.name).filter(Boolean);
    items.push({
      value: name,
      label: formatTermLabel(name, names),
      archived: term.archived || workshop.archived || block.archived,
      capacity: toCapacity(term.data?.capacity),
      rowId: term.id,
      aliases: aliasesOf(workshop, 'name'),
      aliasTargets: [{ rowId: workshop.id, column: 'name' }],
    });
  }
  return items;
}

function columnItems(source, catalogs) {
  const key = source.column || 'name';
  const byValue = new Map();
  for (const row of catalogs[source.catalog]?.rows || []) {
    const value = String(row.data?.[key] ?? '').trim();
    if (!value) continue;
    const prev = byValue.get(lower(value));
    // Hodnota sdílená více řádky (velikost trička) je archivovaná, až když jsou archivované všechny.
    if (prev) {
      prev.archived = prev.archived && row.archived;
      prev.aliases = [...new Set([...prev.aliases, ...aliasesOf(row, key)])];
      prev.aliasTargets.push({ rowId: row.id, column: key });
    } else {
      byValue.set(lower(value), {
        value, label: value, archived: row.archived, capacity: null, rowId: row.id,
        aliases: aliasesOf(row, key), aliasTargets: [{ rowId: row.id, column: key }],
      });
    }
  }
  return [...byValue.values()];
}

/**
 * Položky výběru pro všechna pole s `catalogSource` (aktivní i archivované).
 * Pole, jehož číselník neexistuje, ve výsledku chybí (zůstane ruční seznam).
 * @param {Array<{ key: string, catalogSource?: { catalog: string, column?: string, filter?: { block?: string } } }>} fields
 * @param {Record<string, { rows: Array<{ id: number, data: object, archived: boolean }> }>} catalogs
 * @returns {Record<string, Array<{ value: string, label: string, archived: boolean, capacity: number|null, rowId: number, aliases: string[], aliasTargets: Array<{ rowId: number, column: string }> }>>}
 */
export function buildFieldOptionSets(fields, catalogs) {
  const sets = {};
  for (const f of fields) {
    const source = f.catalogSource;
    if (!source || !catalogs[source.catalog]) continue;
    sets[f.key] = source.catalog === 'workshop_terms' ? termItems(source, catalogs) : columnItems(source, catalogs);
  }
  return sets;
}

/**
 * Najde položku podle uložené hodnoty (bez ohledu na velikost písmen).
 * @template {{ value: string }} T
 * @param {T[]} items
 * @param {unknown} value
 * @returns {T|null}
 */
export function findOptionItem(items, value) {
  const key = lower(value);
  if (!key) return null;
  return (items || []).find((i) => lower(i.value) === key) || null;
}

/**
 * Mapa starých názvů na aktuální hodnotu (klíč malými písmeny). Alias, který je
 * zároveň aktuální hodnotou jiné položky, se ignoruje: platná hodnota má přednost.
 * @param {Array<{ value: string, aliases?: string[] }>} items
 * @returns {Record<string, string>}
 */
export function buildAliasMap(items) {
  const current = new Set((items || []).map((i) => lower(i.value)));
  const map = {};
  for (const item of items || []) {
    for (const alias of item.aliases || []) {
      const key = lower(alias);
      if (key && !current.has(key) && !(key in map)) map[key] = item.value;
    }
  }
  return map;
}

/**
 * Doplní k položkám obsazenost.
 * @param {Array<{ value: string, capacity: number|null }>} items
 * @param {Map<string, number>} counts počty registrací podle hodnoty (klíč malými písmeny)
 */
export function withOccupancy(items, counts) {
  return items.map((item) => {
    const taken = counts.get(lower(item.value)) || 0;
    const left = item.capacity === null ? null : Math.max(0, item.capacity - taken);
    return { ...item, taken, left, full: left !== null && left <= 0 };
  });
}

/** Klíč varianty trička pro počty objednávek. */
export const shirtKey = (size, color) => `${lower(size)}|${lower(color)}`;

/**
 * Najde variantu trička (velikost + barva) v číselníku Trička.
 * @param {{ rows: Array<{ id: number, data: object, archived: boolean }> } | null} detail
 * @returns {{ rowId: number, stock: number|null, archived: boolean } | null}
 */
export function findShirtVariant(detail, size, color) {
  const key = shirtKey(size, color);
  const row = (detail?.rows || []).find((r) => shirtKey(r.data?.size, r.data?.color) === key);
  return row ? { rowId: row.id, stock: toCapacity(row.data?.stock), archived: row.archived } : null;
}
