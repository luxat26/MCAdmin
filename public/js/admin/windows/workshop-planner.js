// =============================================================================
//  Win98 Admin Module: Číselníky → Rozvrh workshopů (issue #317)
//  Mapa „kdy kdo může“: řádek = workshop (lektor, preferované časy, pobyt na otočku),
//  sloupec = časový blok. Klik přidá / odebere termín v konceptu, ⚡ navrhne rozvržení
//  automaticky, Uložit zapíše koncept jedním POST /api/admin/catalogs/workshop-plan (tx()).
//  Logika mapy a optimalizace je sdílená s backendem (/js/shared/workshop-planner.js).
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal } from '../core/index.js';
import {
  MAX_REPEATS, buildPlannerModel, emptyDraft, draftSize, effectivePlan, pruneDraft, toggleDraftCell, draftChanges,
  blockLoads, describeCell, proposeWorkshopPlan, cellKey
} from '../../shared/workshop-planner.js';

const BACKDROP_ID = 'workshopPlannerBackdrop';
const API = '/api/admin/catalogs/workshop-plan';
const MARKS = { assigned: '●', added: '◆', removed: '○', preferred: '★', unavailable: '✕' };
const LEVEL_TEXT = { preferred: 'preferovaný čas', possible: 'může', unavailable: 'nemůže' };

const plannerState = { formId: null, model: null, draft: emptyDraft(), repeats: 1, maxPerBlock: null, onSaved: null, busy: false };
/** Neuložené koncepty ostatních ročníků (formId → koncept), vrátí se při návratu na ročník. */
const parkedDrafts = new Map();

// ------------------------------------------------ Pure helpers (testované) ----

/** Bloky seskupené po dnech v pořadí z číselníku (záhlaví mapy). */
export function groupBlocksByDay(blocks) {
  const groups = [];
  for (const b of blocks || []) {
    const last = groups[groups.length - 1];
    if (last && last.day === b.day) last.blocks.push(b);
    else groups.push({ day: b.day, blocks: [b] });
  }
  return groups;
}

/**
 * Souhrn do stavového řádku: workshopy bez dostatku termínů, termíny v preferovaném čase, kolize, neuložené změny.
 * @returns {{ workshops: number, missing: number, preferredAssigned: number, preferredTotal: number, conflicts: number, changes: number }}
 */
export function plannerSummary(model, plan, draft, repeats = 1) {
  let missing = 0, preferredAssigned = 0, preferredTotal = 0, conflicts = 0;
  for (const row of model.rows) {
    const blocks = plan.get(row.workshopId) || new Set();
    if (blocks.size < repeats) missing++;
    for (const b of blocks) {
      if (row.hasPreferences) { preferredTotal++; if (row.preferred.has(b)) preferredAssigned++; }
      if (describeCell(model, plan, row, b, draft).conflict) conflicts++;
    }
  }
  return { workshops: model.rows.length, missing, preferredAssigned, preferredTotal, conflicts, changes: draftSize(draft) };
}

const blockTitle = (b) => [b.code, [b.day, b.part].filter(Boolean).join(' '), b.time].filter(Boolean).join(' · ');

function cellHtml(model, plan, draft, row, block, canEdit) {
  const c = describeCell(model, plan, row, block.id, draft);
  const cls = ['ws-plan-cell', `is-${c.level}`, c.assigned ? 'is-assigned' : '', c.change ? `is-${c.change}` : '', c.conflict ? 'is-conflict' : ''].filter(Boolean).join(' ');
  const mark = c.change === 'removed' ? MARKS.removed : c.assigned ? (c.change === 'added' ? MARKS.added : MARKS.assigned) : MARKS[c.level] || '';
  const tip = [
    blockTitle(block), LEVEL_TEXT[c.level],
    c.outsideStay ? 'mimo pobyt lektora' : '', c.busyWith.length ? `lektor učí: ${c.busyWith.join(', ')}` : '',
    c.change === 'added' ? 'nový termín (neuloženo)' : c.change === 'removed' ? 'termín se zruší (neuloženo)' : c.assigned ? 'termín' : '',
    c.taken ? `přihlášeno ${c.taken}` : '',
  ].filter(Boolean).join(' · ');
  return `<td class="${cls}"><button type="button" class="ws-plan-btn" data-plan-w="${row.workshopId}" data-plan-b="${block.id}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(`${row.name}: ${tip}`)}"${canEdit ? '' : ' disabled'}>${mark}${c.taken ? `<small>🔒${c.taken}</small>` : ''}</button></td>`;
}

function lecturerCellHtml(row, span) {
  const names = row.lecturerNames.length ? escapeHtml(row.lecturerNames.join(', ')) : '<span class="catalog-muted">bez lektora</span>';
  const stays = row.stays.map((s) => `<small class="ws-plan-sub">🚗 ${escapeHtml(row.lecturerNames.length > 1 ? `${s.name}: ${s.stay}` : s.stay)}</small>`).join('');
  return `<th scope="rowgroup" class="ws-plan-who"${span > 1 ? ` rowspan="${span}"` : ''}>${names}${stays}</th>`;
}

/**
 * HTML mapy rozvrhu: řádky workshopů (lektor sloučený přes své workshopy) × bloky po dnech, zápatí se souběhem.
 * @param {ReturnType<typeof buildPlannerModel>} model
 * @param {Map<number, Set<number>>} plan
 * @param {{ added: Set<string>, removed: Set<string> }} draft
 * @param {{ canEdit?: boolean, repeats?: number, maxPerBlock?: number|null }} [options]
 */
export function renderPlannerGridHtml(model, plan, draft, { canEdit = false, repeats = 1, maxPerBlock = null } = {}) {
  if (!model.blocks.length) return '<p class="ws-log-empty">Žádné časové bloky. Přidejte je v Číselníkách → Časové bloky.</p>';
  if (!model.rows.length) return '<p class="ws-log-empty">Žádné workshopy.</p>';
  const days = groupBlocksByDay(model.blocks);
  const head = `<tr><th rowspan="2" class="ws-plan-who">Lektor</th><th rowspan="2">Workshop</th><th rowspan="2" title="Počet termínů workshopu">Termínů</th>${days.map((d) => `<th colspan="${d.blocks.length}" class="ws-plan-day">${escapeHtml(d.day || '—')}</th>`).join('')}</tr>
    <tr>${model.blocks.map((b) => `<th class="ws-plan-block" title="${escapeHtml(blockTitle(b))}">${escapeHtml(b.code || '—')}<small>${escapeHtml(b.part)}</small>${b.time ? `<small>${escapeHtml(b.time)}</small>` : ''}</th>`).join('')}</tr>`;
  const who = (row) => row.lecturerNames.join(', ');
  const body = model.rows.map((row, i) => {
    const first = i === 0 || who(model.rows[i - 1]) !== who(row) || !row.lecturerNames.length;
    let span = 1;
    while (first && row.lecturerNames.length && model.rows[i + span] && who(model.rows[i + span]) === who(row)) span++;
    const count = plan.get(row.workshopId)?.size || 0;
    return `<tr>${first ? lecturerCellHtml(row, span) : ''}
      <th scope="row" class="ws-plan-ws">${escapeHtml(row.name)}${row.note ? `<small class="ws-plan-sub">⏱ ${escapeHtml(row.note)}</small>` : ''}</th>
      <td class="ws-plan-count${count < repeats ? ' is-missing' : ''}">${count}×</td>
      ${model.blocks.map((b) => cellHtml(model, plan, draft, row, b, canEdit)).join('')}</tr>`;
  }).join('');
  const loads = blockLoads(model, plan);
  const foot = `<tr><th colspan="3" class="ws-plan-foot-label">Souběžně v bloku</th>${model.blocks.map((b) => {
    const n = loads.get(b.id) || 0;
    const over = Number.isInteger(maxPerBlock) && n > maxPerBlock;
    return `<td class="ws-plan-load${over ? ' is-over' : ''}">${n}${Number.isInteger(maxPerBlock) ? ` / ${maxPerBlock}` : ''}</td>`;
  }).join('')}</tr>`;
  return `<table class="ws-plan-grid"><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>`;
}

// ------------------------------------------------ Window ----

const $ = (id) => (typeof document === 'undefined' ? null : document.getElementById(id));
const canEditPlan = () => {
  const p = adminState.currentUser?.permissions || {};
  return Boolean(p.superadmin || p.canCatalogs);
};

function syncToolbar() {
  const canEdit = canEditPlan();
  const changes = draftSize(plannerState.draft);
  for (const id of ['wsPlanAutoBtn', 'wsPlanSaveBtn', 'wsPlanDiscardBtn', 'wsPlanOptions']) {
    const el = $(id);
    if (el) el.style.display = canEdit ? '' : 'none';
  }
  const save = $('wsPlanSaveBtn');
  if (save) {
    save.disabled = !changes || plannerState.busy;
    save.textContent = changes ? `💾 Uložit (${changes})` : '💾 Uložit';
  }
  const discard = $('wsPlanDiscardBtn');
  if (discard) discard.disabled = !changes || plannerState.busy;
  const auto = $('wsPlanAutoBtn');
  if (auto) auto.disabled = !plannerState.model || plannerState.busy;
  const repeats = $('wsPlanRepeats');
  if (repeats) repeats.value = String(plannerState.repeats);
  const max = $('wsPlanMax');
  if (max) max.value = plannerState.maxPerBlock ?? '';
}

function renderPlanner(focusKey = null) {
  const { model, draft, repeats, maxPerBlock } = plannerState;
  const content = $('wsPlanContent');
  if (!content || !model) return;
  const plan = effectivePlan(model, draft);
  content.innerHTML = renderPlannerGridHtml(model, plan, draft, { canEdit: canEditPlan() && !plannerState.busy, repeats, maxPerBlock });
  if (focusKey) {
    const [w, b] = focusKey.split(':');
    content.querySelector(`[data-plan-w="${w}"][data-plan-b="${b}"]`)?.focus();
  }
  const s = plannerSummary(model, plan, draft, repeats);
  const pane = (text, cls = '') => `<span class="win-status-pane${cls}">${escapeHtml(text)}</span>`;
  const status = $('wsPlanStatus');
  if (status) {
    status.innerHTML = pane(`${s.workshops} workshopů`) + pane(`Bez termínu: ${s.missing}`)
      + (s.preferredTotal ? pane(`V preferovaném čase: ${s.preferredAssigned} / ${s.preferredTotal}`) : '')
      + (s.conflicts ? pane(`Kolize: ${s.conflicts}`, ' ws-plan-status-warn') : '')
      + (s.changes ? pane(`Neuloženo: ${s.changes}`) : '') + (canEditPlan() ? '' : pane('Jen pro čtení'));
  }
  syncToolbar();
}

let loadSeq = 0;

/** Znovu načte data rozvrhu; rozpracovaný koncept zůstane (bez buněk, které už neplatí). */
export async function reloadWorkshopPlanner() {
  const seq = ++loadSeq;
  try {
    const res = await apiFetch(`${API}?formId=${plannerState.formId}`);
    const data = await res.json().catch(() => ({}));
    if (seq !== loadSeq) return; // mezitím se otevřel jiný ročník nebo načetla novější data
    if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
    plannerState.model = buildPlannerModel(data);
    plannerState.draft = pruneDraft(plannerState.model, plannerState.draft);
    if (plannerState.maxPerBlock === undefined) plannerState.maxPerBlock = data.roomCount > 0 ? data.roomCount : null;
    renderPlanner();
  } catch (err) {
    if (seq !== loadSeq) return;
    showActionToast('Rozvrh workshopů se nepodařilo načíst: ' + err.message, 'error');
  }
}

/**
 * Otevře Rozvrh workshopů pro ročník. Volby zůstávají, dokud se nezmění ročník; neuložený koncept má každý ročník svůj.
 * @param {{ formId?: number, onSaved?: () => unknown }} [options] `onSaved` = obnovení Číselníků po uložení
 */
export async function openWorkshopPlanner({ formId, onSaved } = {}) {
  const nextId = Number(formId) || Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || 1;
  if (nextId !== plannerState.formId) {
    const changes = draftSize(plannerState.draft);
    if (changes) {
      parkedDrafts.set(plannerState.formId, plannerState.draft);
      showActionToast(`Rozvrh předchozího ročníku má neuložené změny (${changes})`, 'warning');
    }
    const draft = parkedDrafts.get(nextId) || emptyDraft();
    parkedDrafts.delete(nextId);
    Object.assign(plannerState, { formId: nextId, model: null, draft, repeats: 1, maxPerBlock: undefined });
    const content = $('wsPlanContent');
    if (content) content.innerHTML = '';
  }
  plannerState.onSaved = typeof onSaved === 'function' ? onSaved : null;
  const title = $('wsPlanWindowTitle');
  const form = (adminState.adminForms || []).find((f) => f.id === nextId);
  if (title) title.textContent = form ? `Rozvrh workshopů – ${form.title}` : 'Rozvrh workshopů';
  openModal(BACKDROP_ID);
  syncToolbar();
  await reloadWorkshopPlanner();
}

export function closeWorkshopPlanner() {
  closeModal(BACKDROP_ID);
  const changes = draftSize(plannerState.draft);
  if (changes) showActionToast(`Rozvrh má neuložené změny (${changes})`, 'warning');
}

/** Klik do mapy: přidá / odebere termín v konceptu. */
export function toggleWorkshopPlanCell(workshopId, blockId) {
  const { model, draft } = plannerState;
  if (!model || !canEditPlan() || plannerState.busy) return;
  const result = toggleDraftCell(model, draft, Number(workshopId), Number(blockId));
  if (!result.ok) return showActionToast(result.error, 'error');
  renderPlanner(cellKey(workshopId, blockId));
}

/** Volby optimalizace: `repeats` (1–3×) a `max` (souběžně v bloku, prázdné = bez limitu). */
export function setWorkshopPlanOption(key, value) {
  if (key === 'repeats') plannerState.repeats = Math.min(MAX_REPEATS, Math.max(1, Number(value) || 1));
  if (key === 'max') plannerState.maxPerBlock = Number(value) >= 1 ? Math.trunc(Number(value)) : null;
  renderPlanner();
}

/** ⚡ Automaticky rozvrhnout: doplní do konceptu termíny workshopům, které jich mají málo. */
export function autoPlanWorkshops() {
  const { model, draft, repeats, maxPerBlock } = plannerState;
  if (!model || !canEditPlan() || plannerState.busy) return;
  const result = proposeWorkshopPlan(model, effectivePlan(model, draft), { repeats, maxPerBlock });
  for (const { workshopId, blockId } of result.added) {
    const key = cellKey(workshopId, blockId);
    if (model.saved.has(key)) draft.removed.delete(key);
    else draft.added.add(key);
  }
  renderPlanner();
  const unplaced = result.unplaced.map((u) => u.name).join(', ');
  if (!result.added.length && !unplaced) return showActionToast('Všechny workshopy už mají potřebný počet termínů');
  const msg = `Návrh: ${result.added.length} termínů, ${result.preferredHits} v preferovaném čase`;
  return showActionToast(unplaced ? `${msg}. Bez volného bloku: ${unplaced}` : msg, unplaced ? 'warning' : 'success');
}

/** ↩️ Zahodí neuložený koncept. */
export function discardWorkshopPlanner() {
  plannerState.draft = emptyDraft();
  renderPlanner();
}

/** 💾 Uloží koncept jedním požadavkem (server v jedné tx()) a obnoví mapu i Číselníky. */
export async function saveWorkshopPlanner() {
  const { model, draft } = plannerState;
  if (!model || !draftSize(draft) || plannerState.busy) return;
  const formId = plannerState.formId;
  plannerState.busy = true;
  renderPlanner();
  try {
    const res = await apiFetch(`${API}?formId=${formId}`, { method: 'POST', body: JSON.stringify(draftChanges(model, draft)) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
    if (plannerState.formId === formId) plannerState.draft = emptyDraft();
    else parkedDrafts.delete(formId);
    const parts = [['přidáno', data.added], ['přesunuto', data.moved], ['zrušeno', data.removed]].filter(([, n]) => n).map(([l, n]) => `${l} ${n}`);
    showActionToast(`Rozvrh uložen${parts.length ? `: ${parts.join(', ')}` : ''}`);
    await reloadWorkshopPlanner();
    await plannerState.onSaved?.();
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    plannerState.busy = false;
    renderPlanner();
    syncToolbar(); // i bez načtené mapy
  }
}

function initPlannerEvents() {
  const content = $('wsPlanContent');
  if (!content || content.dataset.wired) return;
  content.dataset.wired = '1';
  content.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-plan-w]');
    if (btn) toggleWorkshopPlanCell(btn.dataset.planW, btn.dataset.planB);
  });
}

if (typeof window !== 'undefined') {
  window.openWorkshopPlanner = openWorkshopPlanner;
  window.closeWorkshopPlanner = closeWorkshopPlanner;
  window.reloadWorkshopPlanner = reloadWorkshopPlanner;
  window.autoPlanWorkshops = autoPlanWorkshops;
  window.saveWorkshopPlanner = saveWorkshopPlanner;
  window.discardWorkshopPlanner = discardWorkshopPlanner;
  window.setWorkshopPlanOption = setWorkshopPlanOption;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initPlannerEvents);
    else initPlannerEvents();
  }
}
