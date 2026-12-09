// =============================================================================
//  Win98 Admin Window: NFC Kiosek – režim 🍽️ Jídlo (issue #224)
//  Den a jídlo se volí automaticky (datum akce, hodina zařízení), obsluha je může přepnout.
// =============================================================================

import { apiFetch, escapeHtml, adminState } from '../core/index.js';
import { MEAL_TYPES, MEAL_DAYS, defaultMealDay, defaultMealType } from '../../shared/kiosk-meals.js';

export const MEAL_VIEW = 'meal';

const mealState = { day: '', type: '', manual: false, eventDays: [], issued: null };

/** @returns {{ day: string, type: string, manual: boolean, eventDays: object[], issued: number|null }} */
export function getMealState() {
  return mealState;
}

function formParam() {
  const raw = adminState.currentFormId;
  return raw && raw !== 'all' ? `formId=${encodeURIComponent(String(raw))}&` : '';
}

/** Nastaví výchozí den a jídlo podle času, pokud je obsluha ručně nepřepnula. */
export function applyMealDefaults(now = new Date()) {
  if (mealState.manual && mealState.day && mealState.type) return mealState;
  mealState.day = defaultMealDay(mealState.eventDays, now);
  mealState.type = defaultMealType(now);
  return mealState;
}

/** Načte dny akce a počet vydaných porcí pro aktuální volbu. */
export async function loadMealSummary() {
  try {
    const choice = mealState.day && mealState.type ? `day=${encodeURIComponent(mealState.day)}&type=${mealState.type}` : '';
    const res = await apiFetch(`/api/admin/kiosk/meals/summary?${formParam()}${choice}`);
    const data = await res.json();
    if (res.ok) {
      mealState.eventDays = Array.isArray(data.eventDays) ? data.eventDays : [];
      if (!mealState.day) {
        applyMealDefaults();
        return loadMealSummary();
      }
      mealState.issued = data.issued;
    }
  } catch {}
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
 * @param {boolean} [force=false]
 * @returns {Promise<{ res: Response, data: object }>}
 */
export async function postMealScan(uid, force = false) {
  // „Přesto vydat“ vydává přesně to jídlo, které ukázala karta (bez přepočtu podle času).
  if (!force) {
    const before = `${mealState.day}:${mealState.type}`;
    applyMealDefaults();
    if (`${mealState.day}:${mealState.type}` !== before) renderMealControls();
  }
  const res = await apiFetch('/api/admin/kiosk/meals/scan', {
    method: 'POST',
    body: JSON.stringify({ nfcUid: uid, day: mealState.day, type: mealState.type, force })
  });
  const data = await res.json();
  if (res.ok && data.status === 'ok') {
    mealState.issued = (Number(mealState.issued) || 0) + 1;
    renderMealControls();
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
