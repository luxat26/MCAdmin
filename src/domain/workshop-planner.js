// =============================================================================
//  Layer 0 Domain: Rozvrh workshopů (issue #317) – mapa „kdy kdo může“
//  (workshop × časový blok), koncept změn a automatické rozvržení termínů.
//  Čistý modul: importuje jen sdílený lecturer-stay.js, takže stejný soubor běží
//  na serveru i v prohlížeči (/js/shared/workshop-planner.js).
// =============================================================================

import { STAY_TYPE_FULL, parseStayText, slotsWithinStay } from './lecturer-stay.js';

/** Váhy ceny rozvrhu: nepreferovaný čas, souběh v bloku (roste kvadraticky), opakování týž den. */
export const PLAN_WEIGHTS = Object.freeze({ missedPreference: 100, load: 10, sameDay: 40 });
/** Nejvýš kolikrát se má workshop vypsat (výběr „Každý workshop N×“). */
export const MAX_REPEATS = 3;

const fold = (v) => String(v ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const firstWord = (v) => fold(v).split(/\s+/)[0] || '';
const text = (v) => String(v ?? '').trim();

/** Klíč buňky mapy (workshop × blok). */
export const cellKey = (workshopId, blockId) => `${workshopId}:${blockId}`;
const parseKey = (key) => key.split(':').map(Number);

/** Čas „Pátek dopoledne“ = den + první slovo části dne bloku; samotný den = celý den. */
function slotMatchesBlock(slot, block) {
  const [day = '', part = ''] = fold(slot).split(/\s+/);
  return Boolean(day) && fold(block.day) === day && (!part || firstWord(block.part) === part);
}

/**
 * Uložený text preferovaných časů → ID bloků; nerozpoznané části zůstanou jako poznámka.
 * Část se porovná s označením bloku („BLOK1“), s možnostmi portálu (CS i EN) a nakonec přímo s dnem a částí dne.
 * @param {unknown} raw např. „Pátek dopoledne, Neděle odpoledne, jen po 10:00“
 * @param {{ blocks?: Array<{ id: number, code?: string, day?: string, part?: string }>, slotOptions?: Array<{ value: string, label?: string, labelEn?: string }> }} [ctx]
 * @returns {{ blockIds: Set<number>, note: string }}
 */
export function parsePreferredBlocks(raw, { blocks = [], slotOptions = [] } = {}) {
  const valueOf = new Map(slotOptions.flatMap((o) => [o.value, o.label, o.labelEn].filter(Boolean).map((s) => [fold(s), o.value])));
  const blockIds = new Set();
  const note = [];
  for (const part of String(raw ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const byCode = blocks.filter((b) => b.code && fold(b.code) === fold(part));
    const slot = valueOf.get(fold(part)) || part;
    const hits = byCode.length ? byCode : blocks.filter((b) => slotMatchesBlock(slot, b));
    if (hits.length) hits.forEach((b) => blockIds.add(b.id));
    else note.push(part);
  }
  return { blockIds, note: note.join(', ') };
}

/**
 * Bloky, kdy lektor na otočku není na místě (prázdná množina = bez omezení: celý MC,
 * nevyplněný nebo nerozpoznaný pobyt, chybí data akce).
 * @param {{ stayType?: string, stayDuration?: string }} lecturer
 * @param {{ blocks?: Array<{ id: number, day?: string, part?: string }>, days?: Array<{ date: string, day: string }> }} [ctx]
 * @returns {Set<number>}
 */
export function blocksOutsideStay(lecturer, { blocks = [], days = [] } = {}) {
  if (fold(lecturer?.stayType) === fold(STAY_TYPE_FULL)) return new Set();
  const label = (b) => `${text(b.day)} ${text(b.part)}`.trim();
  const allowed = slotsWithinStay({ options: blocks.map((b) => ({ value: label(b) })), days, stay: parseStayText(lecturer?.stayDuration) });
  return allowed ? new Set(blocks.filter((b) => !allowed.has(label(b))).map((b) => b.id)) : new Set();
}

/**
 * Model mapy rozvrhu: aktivní bloky v pořadí, řádek na workshop (podle lektora a názvu) a uložené termíny.
 * @param {{
 *   blocks?: Array<{ id: number, code?: string, day?: string, part?: string, time?: string }>,
 *   workshops?: Array<{ id: number, name?: string, lecturers?: number[], preferredSlots?: string }>,
 *   lecturers?: Array<{ id: number, name?: string, stayType?: string, stayDuration?: string }>,
 *   terms?: Array<{ id: number, blockId: number, workshopId: number, taken?: number }>,
 *   slotOptions?: Array<{ value: string, label?: string, labelEn?: string }>,
 *   days?: Array<{ date: string, day: string }>
 * }} input
 */
export function buildPlannerModel({ blocks = [], workshops = [], lecturers = [], terms = [], slotOptions = [], days = [] } = {}) {
  const planBlocks = blocks.map((b) => ({ id: Number(b.id), code: text(b.code), day: text(b.day), part: text(b.part), time: text(b.time) }));
  const lecturerById = new Map(lecturers.map((l) => [Number(l.id), l]));
  const rows = workshops.map((w) => {
    const people = [...new Set((w.lecturers || []).map(Number))].map((id) => lecturerById.get(id)).filter(Boolean);
    const { blockIds: preferred, note } = parsePreferredBlocks(w.preferredSlots, { blocks: planBlocks, slotOptions });
    const unavailable = new Set();
    const stays = [];
    for (const l of people) {
      const outside = blocksOutsideStay(l, { blocks: planBlocks, days });
      outside.forEach((id) => unavailable.add(id));
      if (outside.size) stays.push({ name: text(l.name), stay: text(l.stayDuration) });
    }
    return {
      workshopId: Number(w.id), name: text(w.name), lecturerIds: people.map((l) => Number(l.id)), lecturerNames: people.map((l) => text(l.name)),
      preferred, hasPreferences: preferred.size > 0, note, unavailable, stays,
    };
  }).sort((a, b) => (!a.lecturerNames.length) - (!b.lecturerNames.length)
    || (a.lecturerNames[0] || '').localeCompare(b.lecturerNames[0] || '', 'cs') || a.name.localeCompare(b.name, 'cs') || a.workshopId - b.workshopId);
  const blockIds = new Set(planBlocks.map((b) => b.id));
  const workshopIds = new Set(rows.map((r) => r.workshopId));
  const saved = new Map();
  for (const t of terms) {
    if (!blockIds.has(Number(t.blockId)) || !workshopIds.has(Number(t.workshopId))) continue;
    saved.set(cellKey(Number(t.workshopId), Number(t.blockId)), { termId: Number(t.id), taken: Number(t.taken) || 0 });
  }
  return { blocks: planBlocks, rows, saved };
}

// ------------------------------------------------ Koncept změn ----

/** Prázdný koncept: přidané a odebrané buňky (`cellKey`). */
export const emptyDraft = () => ({ added: new Set(), removed: new Set() });
export const draftSize = (draft) => draft.added.size + draft.removed.size;

/**
 * Rozvrh po konceptu: workshop → množina bloků.
 * @returns {Map<number, Set<number>>}
 */
export function effectivePlan(model, draft = emptyDraft()) {
  const plan = new Map(model.rows.map((r) => [r.workshopId, new Set()]));
  const put = (key) => { const [w, b] = parseKey(key); plan.get(w)?.add(b); };
  for (const key of model.saved.keys()) if (!draft.removed.has(key)) put(key);
  for (const key of draft.added) put(key);
  return plan;
}

/** Zahodí z konceptu buňky, které po znovunačtení dat už nedávají smysl. */
export function pruneDraft(model, draft) {
  const workshops = new Set(model.rows.map((r) => r.workshopId));
  const blocks = new Set(model.blocks.map((b) => b.id));
  const valid = (key) => { const [w, b] = parseKey(key); return workshops.has(w) && blocks.has(b); };
  return {
    added: new Set([...draft.added].filter((k) => valid(k) && !model.saved.has(k))),
    removed: new Set([...draft.removed].filter((k) => model.saved.has(k) && !(model.saved.get(k).taken > 0))),
  };
}

/**
 * Přepne buňku v konceptu (přidat / odebrat termín). Termín s přihláškami nejde odebrat.
 * @returns {{ ok: boolean, error?: string }}
 */
export function toggleDraftCell(model, draft, workshopId, blockId) {
  const key = cellKey(workshopId, blockId);
  const saved = model.saved.get(key);
  if (saved?.taken > 0) return { ok: false, error: `Termín už má přihlášky (${saved.taken}) – nejde ho přesunout ani zrušit.` };
  const set = saved ? draft.removed : draft.added;
  if (set.has(key)) set.delete(key); else set.add(key);
  return { ok: true };
}

/** Změny konceptu pro POST /api/admin/catalogs/workshop-plan. */
export function draftChanges(model, draft) {
  return {
    add: [...draft.added].map((key) => { const [workshopId, blockId] = parseKey(key); return { workshopId, blockId }; }),
    remove: [...draft.removed].map((key) => model.saved.get(key)?.termId).filter(Boolean),
  };
}

// ------------------------------------------------ Mapa ----

/** Počet workshopů v jednotlivých blocích podle rozvrhu. */
export function blockLoads(model, plan) {
  const loads = new Map(model.blocks.map((b) => [b.id, 0]));
  for (const blocks of plan.values()) for (const b of blocks) if (loads.has(b)) loads.set(b, loads.get(b) + 1);
  return loads;
}

/**
 * Stav buňky mapy: úroveň dostupnosti (preferuje / může / nemůže), termín a změna v konceptu.
 * „Nemůže“ = mimo pobyt lektora nebo lektor v bloku učí jiný workshop; přiřazený termín v takové buňce je kolize.
 */
export function describeCell(model, plan, row, blockId, draft = emptyDraft()) {
  const key = cellKey(row.workshopId, blockId);
  const taken = model.saved.get(key)?.taken || 0;
  const assigned = Boolean(plan.get(row.workshopId)?.has(blockId));
  const busyWith = model.rows.filter((o) => o.workshopId !== row.workshopId && plan.get(o.workshopId)?.has(blockId)
    && o.lecturerIds.some((l) => row.lecturerIds.includes(l))).map((o) => o.name);
  const outsideStay = row.unavailable.has(blockId);
  const preferred = row.preferred.has(blockId);
  const level = outsideStay || busyWith.length ? 'unavailable' : preferred ? 'preferred' : 'possible';
  const change = draft.added.has(key) ? 'added' : draft.removed.has(key) ? 'removed' : null;
  return { level, preferred, outsideStay, busyWith, assigned, change, taken, locked: taken > 0, conflict: assigned && level === 'unavailable' };
}

// ------------------------------------------------ Automatické rozvržení ----

/**
 * Doplní termíny workshopům, které jich mají méně než `repeats`; uložené ani ručně přidané termíny nemění.
 * Tvrdě: blok v pobytu lektora, lektor nikdy ve dvou workshopech zároveň, nejvýš `maxPerBlock` workshopů
 * v bloku. Měkce (PLAN_WEIGHTS): preferovaný čas, rovnoměrný souběh, opakování v jiný den.
 * Hladový start od nejvíc omezených workshopů, pak lokální zlepšování (přesuny a výměny). Deterministické.
 * @param {ReturnType<typeof buildPlannerModel>} model
 * @param {Map<number, Set<number>>} plan aktuální rozvrh (`effectivePlan`)
 * @param {{ repeats?: number, maxPerBlock?: number|null }} [options]
 * @returns {{ added: Array<{ workshopId: number, blockId: number }>, preferredHits: number, unplaced: Array<{ workshopId: number, name: string, missing: number }> }}
 */
export function proposeWorkshopPlan(model, plan, { repeats = 1, maxPerBlock = null } = {}) {
  const W = PLAN_WEIGHTS;
  const target = Math.min(MAX_REPEATS, Math.max(1, Math.trunc(Number(repeats)) || 1));
  const cap = Number.isInteger(maxPerBlock) && maxPerBlock > 0 ? maxPerBlock : Infinity;
  const order = model.blocks.map((b) => b.id);
  const dayOf = new Map(model.blocks.map((b) => [b.id, fold(b.day)]));
  const load = new Map(order.map((b) => [b, 0]));
  const busy = new Map();
  const placed = new Map(model.rows.map((r) => [r.workshopId, new Set()]));
  const shift = (row, b, d) => {
    load.set(b, load.get(b) + d);
    for (const l of row.lecturerIds) busy.set(`${l}:${b}`, (busy.get(`${l}:${b}`) || 0) + d);
  };
  const add = (row, b) => { placed.get(row.workshopId).add(b); shift(row, b, 1); };
  const remove = (row, b) => { placed.get(row.workshopId).delete(b); shift(row, b, -1); };
  for (const row of model.rows) for (const b of plan.get(row.workshopId) || []) if (load.has(b)) add(row, b);

  const feasible = (row, b) => !row.unavailable.has(b) && !placed.get(row.workshopId).has(b)
    && row.lecturerIds.every((l) => !busy.get(`${l}:${b}`)) && load.get(b) < cap;
  // Cena, o kterou rozvrh vzroste přidáním workshopu do bloku (workshop v bloku zatím není).
  const cost = (row, b) => (row.hasPreferences && !row.preferred.has(b) ? W.missedPreference : 0)
    + W.load * (2 * load.get(b) + 1)
    + W.sameDay * [...placed.get(row.workshopId)].filter((x) => dayOf.get(x) === dayOf.get(b)).length;
  const bestBlock = (row, current = null, currentCost = Infinity) => {
    let best = current;
    let bestCost = currentCost;
    for (const b of order) {
      if (b === current || !feasible(row, b)) continue;
      const c = cost(row, b);
      if (c < bestCost) { best = b; bestCost = c; }
    }
    return best;
  };

  const choices = (row) => order.filter((b) => !row.unavailable.has(b)).length;
  const prefCount = (row) => (row.hasPreferences ? row.preferred.size : order.length);
  const units = model.rows.flatMap((row) => Array.from({ length: Math.max(0, target - placed.get(row.workshopId).size) }, () => row))
    .sort((a, b) => choices(a) - choices(b) || prefCount(a) - prefCount(b) || a.name.localeCompare(b.name, 'cs') || a.workshopId - b.workshopId);

  // Výměna bloků dvou navržených termínů, pokud rozvrh zlevní.
  const trySwap = (p, q) => {
    if (p.b === q.b || p.row === q.row) return false;
    remove(p.row, p.b); remove(q.row, q.b);
    const before = cost(p.row, p.b) + (add(p.row, p.b), cost(q.row, q.b));
    remove(p.row, p.b);
    let after = Infinity;
    if (feasible(p.row, q.b)) {
      const first = cost(p.row, q.b);
      add(p.row, q.b);
      if (feasible(q.row, p.b)) after = first + cost(q.row, p.b);
      remove(p.row, q.b);
    }
    if (after >= before) { add(p.row, p.b); add(q.row, q.b); return false; }
    add(p.row, q.b); add(q.row, p.b);
    [p.b, q.b] = [q.b, p.b];
    return true;
  };

  const proposals = [];
  let pending = [];
  for (const row of units) {
    const b = bestBlock(row);
    if (b === null) pending.push(row);
    else { add(row, b); proposals.push({ row, b }); }
  }

  for (let round = 0, improved = true; improved && round < 50; round++) {
    improved = false;
    for (const p of proposals) {
      remove(p.row, p.b);
      const next = bestBlock(p.row, p.b, cost(p.row, p.b));
      add(p.row, next);
      if (next !== p.b) { p.b = next; improved = true; }
    }
    for (let i = 0; i < proposals.length; i++) {
      for (let j = i + 1; j < proposals.length; j++) {
        if (trySwap(proposals[i], proposals[j])) improved = true;
      }
    }
    // Uvolněné místo může pojmout dřív neumístěný workshop.
    pending = pending.filter((row) => {
      const b = bestBlock(row);
      if (b === null) return true;
      add(row, b);
      proposals.push({ row, b });
      improved = true;
      return false;
    });
  }

  const missing = new Map();
  for (const row of pending) missing.set(row, (missing.get(row) || 0) + 1);
  return {
    added: proposals.map((p) => ({ workshopId: p.row.workshopId, blockId: p.b })),
    preferredHits: proposals.filter((p) => p.row.preferred.has(p.b)).length,
    unplaced: [...missing].map(([row, n]) => ({ workshopId: row.workshopId, name: row.name, missing: n })),
  };
}
