// =============================================================================
//  Win98 Admin Window: NFC Kiosek – režim 🍽️ Jídlo (issue #224)
//  Den a jídlo se volí automaticky (datum akce, hodina zařízení), obsluha je může přepnout.
// =============================================================================

import { apiFetch, escapeHtml, adminState } from '../core/index.js';
import { MEAL_TYPES, MEAL_DAYS, defaultMealDay, defaultMealType } from '../../shared/kiosk-meals.js';

export const MEAL_VIEW = 'meal';

const mealState = { formId: null, loaded: false, day: '', type: '', manual: false, eventDays: [], issued: null };
let mealSummarySeq = 0;

function currentEdition() {
  const raw = adminState.currentFormId;
  return raw && raw !== 'all' ? String(raw) : '';
}

/** Den, jídlo i počet patří jednomu ročníku: po jeho přepnutí začíná volba znovu. */
function syncMealEdition() {
  const formId = currentEdition();
  if (mealState.formId === formId) return;
  mealSummarySeq += 1;
  Object.assign(mealState, { formId, loaded: false, day: '', type: '', manual: false, eventDays: [], issued: null });
  renderMealControls();
}

/** Nastaví výchozí den a jídlo podle času, pokud je obsluha ručně nepřepnula. */
export function applyMealDefaults(now = new Date()) {
  if (mealState.manual && mealState.day && mealState.type) return mealState;
  const day = defaultMealDay(mealState.eventDays, now);
  const type = defaultMealType(now);
  if (day !== mealState.day || type !== mealState.type) mealState.issued = null;
  Object.assign(mealState, { day, type });
  return mealState;
}

/** Načte dny akce a počet vydaných porcí pro aktuální volbu. */
export async function loadMealSummary() {
  syncMealEdition();
  if (mealState.day) applyMealDefaults();
  const seq = ++mealSummarySeq;
  const isStale = () => seq !== mealSummarySeq || mealState.formId !== currentEdition();
  try {
    const formParam = mealState.formId ? `formId=${encodeURIComponent(mealState.formId)}&` : '';
    const choice = mealState.day && mealState.type ? `day=${encodeURIComponent(mealState.day)}&type=${mealState.type}` : '';
    const res = await apiFetch(`/api/admin/kiosk/meals/summary?${formParam}${choice}`);
    const data = await res.json().catch(() => null);
    if (isStale()) return mealState;
    if (res.ok && data) {
      mealState.eventDays = Array.isArray(data.eventDays) ? data.eventDays : [];
      mealState.loaded = true;
      if (!mealState.day) {
        applyMealDefaults();
        return loadMealSummary();
      }
      mealState.issued = data.issued;
    }
  } catch {
    if (isStale()) return mealState;
  }
  renderMealControls();
  return mealState;
}

/** Vykreslí volbu dne a jídla do hlavičky skeneru. */
export function renderMealControls() {
  const box = typeof document !== 'undefined' ? document.getElementById('kioskMealControls') : null;
  if (!box) return;
  const days = mealState.eventDays.length ? mealState.eventDays.map((d) => d.day) : MEAL_DAYS;
  const dayButtons = days
    .map((d) => `<button type="button" class="win-btn ${d === mealState.day ? 'btn-default' : ''}" onclick="setKioskMealChoice('${escapeHtml(d)}', null)" style="padding:2px 7px;font-size:11px;${d === mealState.day ? 'font-weight:bold;' : ''}">${escapeHtml(d)}</button>`)
    .join('');
  const typeButtons = MEAL_TYPES
    .map((t) => `<button type="button" class="win-btn ${t.key === mealState.type ? 'btn-default' : ''}" onclick="setKioskMealChoice(null, '${t.key}')" style="padding:2px 9px;font-size:12px;${t.key === mealState.type ? 'font-weight:bold;' : ''}">${t.icon} ${escapeHtml(t.label)}</button>`)
    .join('');
  const auto = mealState.manual
    ? `<button type="button" class="win-btn" onclick="resetKioskMealChoice()" style="padding:2px 7px;font-size:11px;" title="Zpět na volbu podle data a času">🕒 Automaticky</button>`
    : '<span style="font-size:11px;color:#006000;">🕒 automaticky podle času</span>';
  box.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${dayButtons}</div>
    <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:4px;">${typeButtons}${auto}
      <span style="font-size:12px;font-weight:bold;margin-left:auto;">Vydáno: ${mealState.issued ?? '—'}</span></div>`;
}

/** Ruční přepnutí dne a/nebo jídla (null = beze změny). */
export function setKioskMealChoice(day, type) {
  syncMealEdition();
  if (day) mealState.day = day;
  if (type) mealState.type = type;
  mealState.manual = true;
  mealState.issued = null;
  renderMealControls();
  return loadMealSummary();
}

/** Zruší ruční volbu a vrátí den a jídlo podle data a času. */
export function resetKioskMealChoice() {
  mealState.manual = false;
  applyMealDefaults();
  return loadMealSummary();
}

/**
 * Pípnutí na výdeji: před skenem obnoví automatickou volbu (např. po 10:30 přepne na oběd).
 * @param {string} uid
 * @param {{ day: string, type: string }|null} [shownMeal] „Přesto vydat“ vydává přesně to jídlo,
 *   které ukázala karta, i když se volba mezitím změnila
 * @returns {Promise<{ res: Response, data: object }>}
 */
export async function postMealScan(uid, shownMeal = null) {
  if (!shownMeal) {
    syncMealEdition();
    if (!mealState.loaded) await loadMealSummary(); // bez dnů akce by se den hádal z kalendáře
    if (!mealState.loaded || mealState.formId !== currentEdition()) {
      return { res: { ok: false, status: 503 }, data: { error: 'Nepodařilo se načíst dny akce. Zkuste skenovat znovu.' } };
    }
    const before = `${mealState.day}:${mealState.type}`;
    applyMealDefaults();
    if (`${mealState.day}:${mealState.type}` !== before) renderMealControls();
  }
  const { day, type } = shownMeal || mealState;
  const { formId } = mealState;
  const res = await apiFetch('/api/admin/kiosk/meals/scan', {
    method: 'POST',
    body: JSON.stringify({ nfcUid: uid, day, type, force: Boolean(shownMeal) })
  });
  const data = await res.json().catch(() => null);
  if (res.ok && data?.status === 'ok') {
    if (mealState.formId === formId && mealState.day === day && mealState.type === type && mealState.issued !== null) {
      mealState.issued += 1;
      renderMealControls();
    }
    loadMealSummary(); // dřív odeslaný dotaz na počet tento výdej nemusí znát
  }
  return { res, data };
}

/**
 * Obsah výsledkové karty výdeje: velké jídlo + dieta, alergie a varování.
 * @param {object} data výsledek `POST /api/admin/kiosk/meals/scan`
 * @returns {string}
 */
export function renderMealResultDetails(data) {
  const meal = data?.meal || {};
  const rows = [];
  if (data?.mealLabel) rows.push(`<div style="font-size:13px;font-weight:bold;">🍽️ ${escapeHtml(data.mealLabel)}</div>`);
  if (meal.dish) rows.push(`<div style="font-size:22px;font-weight:bold;margin:4px 0;">${escapeHtml(meal.dish)}</div>`);
  if (meal.diet) rows.push(`<div style="font-size:16px;font-weight:bold;">🥗 Dieta: ${escapeHtml(meal.diet)}</div>`);
  if (meal.allergies) rows.push(`<div style="font-size:14px;font-weight:bold;color:#8b0000;">⚠️ Alergie: ${escapeHtml(meal.allergies)}</div>`);
  if (data?.warning) rows.push(`<div style="font-size:12px;font-weight:bold;color:#8a4b00;">⚠️ ${escapeHtml(data.warning)}</div>`);
  return rows.join('');
}

if (typeof window !== 'undefined') {
  Object.assign(window, { setKioskMealChoice, resetKioskMealChoice });
}
