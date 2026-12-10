// =============================================================================
//  Win98 Admin Module: Rozpis místností & přípravy sálů (issue #146, epic #140)
//  Živý pohled nad GET /api/admin/catalogs/program-schedule: seskupení podle
//  místností nebo časových bloků, filtry den / místnost, tisk rozpisu a karet na dveře.
//  Server vrací jen programová data a počty, žádné údaje účastníků (ADR-003).
//  Jmenný rozpis (režim `names`) načítá jména zvlášť z GET /program-roster – jen
//  pro uživatele s právem vidět jméno a příjmení.
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal } from '../core/index.js';
import { loadAdminForms, loadFormFieldOptions, syncFormSelectors } from './forms-manager.js';

const BACKDROP_ID = 'workshopLogisticsBackdrop';
const PRINT_AREA_ID = 'wsLogisticsPrintArea';
const NO_ROOM = 'Bez místnosti';

const logisticsState = { data: null, roster: null, mode: 'rooms', day: '', room: '' };
const MODES = ['rooms', 'blocks', 'names'];

/** Jmenný rozpis smí jen uživatel s modulem Administrativa, který v registracích vidí jméno i příjmení. */
export const canSeeRoster = (columns, permissions) => Boolean(permissions?.superadmin || permissions?.accessAdmin)
  && ['first_name', 'last_name'].every((c) => (columns || []).includes(c));

// ------------------------------------------------ Pure helpers (testované) ----

/**
 * Položky rozpisu podle filtru dne a místnosti (prázdný filtr = vše).
 * @param {Array<{ day: string, roomName: string }>} entries
 * @param {{ day?: string, room?: string }} [filter]
 */
export function filterSchedule(entries, { day = '', room = '' } = {}) {
  return (entries || []).filter((e) => (!day || e.day === day) && (!room || (e.roomName || NO_ROOM) === room));
}

/**
 * Seskupí položky podle místnosti (`rooms`) nebo časového bloku (`blocks`), v pořadí ze serveru.
 * @param {Array<object>} entries
 * @param {'rooms'|'blocks'} mode
 * @returns {Array<{ key: string, title: string, subtitle: string, entries: object[] }>}
 */
export function groupSchedule(entries, mode = 'rooms') {
  const groups = new Map();
  for (const e of entries || []) {
    const byRoom = mode !== 'blocks';
    const key = byRoom ? (e.roomName || NO_ROOM) : (e.blockCode || '?');
    if (!groups.has(key)) {
      groups.set(key, byRoom
        ? { key, title: e.roomName ? [e.roomCode, e.roomName].filter(Boolean).join(' – ') : NO_ROOM, subtitle: e.roomLocation || '', entries: [] }
        : { key, title: [e.blockCode, [e.day, e.part].filter(Boolean).join(' ')].filter(Boolean).join(' – '), subtitle: e.time || '', entries: [] });
    }
    groups.get(key).entries.push(e);
  }
  const list = [...groups.values()];
  if (mode !== 'blocks') list.sort((a, b) => (a.key === NO_ROOM) - (b.key === NO_ROOM));
  return list;
}

/** Text obsazenosti „12 / 30“ (bez kapacity jen počet) a příznak PLNO. */
export function formatScheduleOccupancy(entry) {
  const taken = Number(entry?.taken) || 0;
  if (entry?.capacity === null || entry?.capacity === undefined) return { text: String(taken), full: false };
  return { text: `${taken} / ${entry.capacity}`, full: !!entry.full };
}

function recordingLabel(value) {
  if (value === 'Ano') return '🎥 Nahrávat';
  if (value === 'Ne') return '🚫 Nenahrávat';
  return '—';
}

function blockCell(e) {
  return `<b>${escapeHtml(e.blockCode)}</b> ${escapeHtml([e.day, e.part].filter(Boolean).join(' '))}`
    + (e.time ? `<br><span class="ws-log-time">${escapeHtml(e.time)}</span>` : '');
}

function roomCell(e) {
  if (!e.roomName) return `<span class="catalog-muted">${NO_ROOM}</span>`;
  return `<b>${escapeHtml([e.roomCode, e.roomName].filter(Boolean).join(' – '))}</b>`
    + (e.roomLocation ? `<br><span class="ws-log-where">📍 ${escapeHtml(e.roomLocation)}</span>` : '');
}

/**
 * HTML rozpisu: sekce po skupinách, tabulka s popisky buněk (`data-label`) pro mobilní karty.
 * @param {ReturnType<typeof groupSchedule>} groups
 * @param {'rooms'|'blocks'} mode
 */
export function renderScheduleHtml(groups, mode = 'rooms') {
  if (!groups.length) return '<p class="ws-log-empty">Žádné termíny workshopů pro zvolený filtr.</p>';
  const firstHead = mode === 'blocks' ? 'Místnost' : 'Blok & čas';
  return groups.map((g) => `
    <section class="ws-log-group">
      <h3 class="ws-log-group-title">${escapeHtml(g.title)}${g.subtitle ? ` <span class="ws-log-group-sub">${mode === 'blocks' ? '🕒' : '📍'} ${escapeHtml(g.subtitle)}</span>` : ''}</h3>
      <table class="win-table ws-log-table" data-no-sort>
        <thead><tr><th>${firstHead}</th><th>Workshop & lektor</th><th>Přihlášeno</th><th>Technika</th><th>Nahrávání</th></tr></thead>
        <tbody>${g.entries.map((e) => {
          const occ = formatScheduleOccupancy(e);
          return `<tr${occ.full ? ' class="ws-log-full"' : ''}>
            <td data-label="${firstHead}">${mode === 'blocks' ? roomCell(e) : blockCell(e)}</td>
            <td data-label="Workshop"><b>${escapeHtml(e.workshopName)}</b>${e.lecturers?.length ? `<br>${escapeHtml(e.lecturers.join(', '))}` : ''}</td>
            <td data-label="Přihlášeno">${escapeHtml(occ.text)}${occ.full ? ' <span class="catalog-full">PLNO</span>' : ''}</td>
            <td data-label="Technika">${e.techNote ? escapeHtml(e.techNote) : '<span class="catalog-muted">—</span>'}</td>
            <td data-label="Nahrávání">${recordingLabel(e.recordingConsent)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </section>`).join('');
}

/**
 * Karty na dveře: jedna stránka na místnost s programem po dnech (bez počtů a techniky).
 * @param {Array<object>} entries už vyfiltrované položky
 */
export function renderDoorCardsHtml(entries) {
  const rooms = groupSchedule((entries || []).filter((e) => e.roomName), 'rooms');
  if (!rooms.length) return '<p>Žádné místnosti s přiřazeným workshopem.</p>';
  return rooms.map((g) => {
    const days = new Map();
    for (const e of g.entries) {
      if (!days.has(e.day)) days.set(e.day, []);
      days.get(e.day).push(e);
    }
    const program = [...days].map(([day, list]) => `
      <h2>${escapeHtml(day || 'Program')}</h2>
      <table><tbody>${list.map((e) => `<tr><td class="ws-door-time">${escapeHtml(e.time || e.blockCode)}</td>`
        + `<td><b>${escapeHtml(e.workshopName)}</b>${e.lecturers?.length ? `<br>${escapeHtml(e.lecturers.join(', '))}` : ''}</td></tr>`).join('')}</tbody></table>`).join('');
    return `<article class="ws-door-card"><h1>${escapeHtml(g.title)}</h1>`
      + `${g.subtitle ? `<p class="ws-door-where">📍 ${escapeHtml(g.subtitle)}</p>` : ''}${program}</article>`;
  }).join('');
}

/**
 * Jmenný rozpis: jedna sekce na termín workshopu se seznamem přihlášených (při tisku stránka na workshop).
 * @param {Array<object>} entries už vyfiltrované položky rozpisu
 * @param {Record<number, Array<{ firstName: string, lastName: string }>>} byTermId
 */
export function renderRosterHtml(entries, byTermId = {}) {
  if (!entries?.length) return '<p class="ws-log-empty">Žádné termíny workshopů pro zvolený filtr.</p>';
  return entries.map((e) => {
    const people = byTermId?.[e.termId] || [];
    const meta = [[e.blockCode, e.day, e.part].filter(Boolean).join(' '), e.time,
      e.roomName ? [e.roomCode, e.roomName].filter(Boolean).join(' – ') : NO_ROOM, (e.lecturers || []).join(', ')].filter(Boolean).join(' · ');
    const taken = Number(e.taken) || 0;
    // Prázdný seznam při nenulové obsazenosti = blok, jehož sloupec uživatel v registracích nevidí.
    const empty = taken > 0 ? `Přihlášeno ${taken}, ale tento blok v registracích nevidíte.` : 'Zatím nikdo přihlášený.';
    const list = people.length
      ? `<table class="win-table ws-roster-table" data-no-sort><thead><tr><th>#</th><th>Příjmení</th><th>Jméno</th></tr></thead><tbody>${people.map((p, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(p.lastName)}</td><td>${escapeHtml(p.firstName)}</td></tr>`).join('')}</tbody></table>`
      : `<p class="ws-log-empty">${empty}</p>`;
    return `
    <section class="ws-log-group ws-roster-card">
      <h3 class="ws-log-group-title">${escapeHtml(e.workshopName)} <span class="ws-log-group-sub">(${people.length || taken}${e.capacity === null || e.capacity === undefined ? '' : ` / ${escapeHtml(e.capacity)}`})</span></h3>
      <p class="ws-roster-meta">${escapeHtml(meta)}</p>
      ${list}
    </section>`;
  }).join('');
}

// ------------------------------------------------ DOM ----

const $ = (id) => document.getElementById(id);

function currentEntries() {
  return filterSchedule(logisticsState.data?.entries, logisticsState);
}

function fillSelect(el, values, current, allLabel) {
  if (!el) return;
  el.innerHTML = `<option value="">${allLabel}</option>`
    + values.map((v) => `<option value="${escapeHtml(v)}"${v === current ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
}

function renderLogistics() {
  const data = logisticsState.data;
  if (!data) return;
  const rooms = data.rooms.map((r) => r.name);
  if (data.entries.some((e) => !e.roomName)) rooms.push(NO_ROOM);
  if (logisticsState.day && !data.days.includes(logisticsState.day)) logisticsState.day = '';
  if (logisticsState.room && !rooms.includes(logisticsState.room)) logisticsState.room = '';
  fillSelect($('wsLogisticsDay'), data.days, logisticsState.day, 'Všechny dny');
  fillSelect($('wsLogisticsRoom'), rooms, logisticsState.room, 'Všechny místnosti');
  const showNames = canSeeRoster(adminState.availableColumns, adminState.currentUser?.permissions);
  if (!showNames && logisticsState.mode === 'names') logisticsState.mode = 'rooms';
  for (const btn of document.querySelectorAll('[data-ws-log-mode]')) {
    if (btn.dataset.wsLogMode === 'names') btn.style.display = showNames ? '' : 'none';
    btn.classList.toggle('active', btn.dataset.wsLogMode === logisticsState.mode);
    btn.setAttribute('aria-pressed', String(btn.dataset.wsLogMode === logisticsState.mode));
  }
  const entries = currentEntries();
  const content = $('wsLogisticsContent');
  if (content) content.innerHTML = renderCurrentView(entries);
  const status = $('wsLogisticsStatus');
  if (status) {
    const taken = entries.reduce((sum, e) => sum + (Number(e.taken) || 0), 0);
    const full = entries.filter((e) => e.full).length;
    const form = adminState.adminForms?.find((f) => f.id === data.formId)?.title || `#${data.formId}`;
    status.innerHTML = [`Formulář: ${form}`, `${entries.length} termínů`, `${new Set(entries.map((e) => e.roomName).filter(Boolean)).size} místností`,
      `${taken} přihlášek`, full ? `${full}× PLNO` : ''].filter(Boolean).map((t) => `<span class="win-status-pane">${escapeHtml(t)}</span>`).join('');
  }
}

/** Jmenný rozpis patří k právě zobrazenému ročníku (po přepnutí může dorazit pozdní odpověď). */
const rosterReady = () => Boolean(logisticsState.roster && logisticsState.roster.formId === logisticsState.data?.formId);

function renderCurrentView(entries) {
  if (logisticsState.mode === 'names') {
    return rosterReady() ? renderRosterHtml(entries, logisticsState.roster.byTermId) : '<p class="ws-log-empty">Načítám jmenný rozpis…</p>';
  }
  return renderScheduleHtml(groupSchedule(entries, logisticsState.mode), logisticsState.mode);
}

async function getJson(url) {
  const res = await apiFetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
  return data;
}

async function loadRoster(formId) {
  try {
    const roster = await getJson(`/api/admin/catalogs/program-roster?formId=${formId}`);
    if (roster.formId === logisticsState.data?.formId) logisticsState.roster = roster;
  } catch (err) {
    if (formId !== logisticsState.data?.formId) return;
    logisticsState.roster = null;
    logisticsState.mode = 'rooms';
    showActionToast('Jmenný rozpis se nepodařilo načíst: ' + err.message, 'error');
  }
}

export async function refreshWorkshopLogistics() {
  try {
    const formId = Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || 1;
    const data = await getJson(`/api/admin/catalogs/program-schedule?formId=${formId}`);
    logisticsState.data = data;
    logisticsState.roster = null;
    if (logisticsState.mode === 'names') await loadRoster(data.formId);
    syncFormSelectors();
    renderLogistics();
  } catch (err) {
    showActionToast('Rozpis místností se nepodařilo načíst: ' + err.message, 'error');
  }
}

export async function openWorkshopLogisticsWindow() {
  openModal(BACKDROP_ID);
  if (!adminState.adminForms?.length) {
    await loadAdminForms();
  }
  if (!adminState.currentFormId) {
    adminState.currentFormId = adminState.currentEditionFormId || adminState.adminForms[0]?.id || 1;
  }
  syncFormSelectors();
  await refreshWorkshopLogistics();
}

/**
 * Přepne ročník/databázi v okně Rozpis místností a znovu načte rozvrh.
 * @param {number|string} formId
 */
export async function onWsLogisticsFormChange(formId) {
  const nextId = Number(formId) || adminState.currentEditionFormId || 1;
  adminState.currentFormId = nextId;
  adminState.currentPage = 1;
  syncFormSelectors();
  await loadFormFieldOptions(nextId);
  await refreshWorkshopLogistics();
  const f = adminState.adminForms?.find((x) => x.id === nextId);
  showActionToast(`Rozpis přepnut na „${f?.title || '#' + nextId}“`);
}

export function closeWorkshopLogisticsWindow() {
  closeModal(BACKDROP_ID);
}

export async function setWorkshopLogisticsMode(mode) {
  logisticsState.mode = MODES.includes(mode) ? mode : 'rooms';
  renderLogistics();
  if (logisticsState.mode === 'names' && !rosterReady() && logisticsState.data) {
    await loadRoster(logisticsState.data.formId);
    renderLogistics();
  }
}

export function setWorkshopLogisticsFilter(key, value) {
  if (key === 'day' || key === 'room') logisticsState[key] = String(value || '');
  renderLogistics();
}

/**
 * Tisk: obsah se vloží do samostatné oblasti pod <body>, @media print skryje zbytek stránky.
 * @param {'list'|'doors'} kind
 */
export function printWorkshopLogistics(kind = 'list') {
  if (!logisticsState.data) return;
  if (kind === 'list' && logisticsState.mode === 'names' && !rosterReady()) {
    showActionToast('Jmenný rozpis se ještě načítá – zkuste tisk za chvíli.', 'error');
    return;
  }
  let area = $(PRINT_AREA_ID);
  if (!area) {
    area = document.createElement('div');
    area.id = PRINT_AREA_ID;
    document.body.appendChild(area);
  }
  const entries = currentEntries();
  const title = logisticsState.mode === 'names' ? 'Jmenný rozpis workshopů' : 'Rozpis místností & přípravy';
  area.innerHTML = kind === 'doors'
    ? renderDoorCardsHtml(entries)
    : `<h1 class="ws-print-title">${title}${logisticsState.day ? ` – ${escapeHtml(logisticsState.day)}` : ''}</h1>`
      + renderCurrentView(entries);
  document.body.dataset.wsPrint = kind;
  const cleanup = () => {
    delete document.body.dataset.wsPrint;
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
  // Některé WebView afterprint nevyšlou; print() je blokující, takže lze uklidit hned.
  if (document.body.dataset.wsPrint) setTimeout(cleanup, 0);
}

if (typeof window !== 'undefined') {
  window.openWorkshopLogisticsWindow = openWorkshopLogisticsWindow;
  window.closeWorkshopLogisticsWindow = closeWorkshopLogisticsWindow;
  window.onWsLogisticsFormChange = onWsLogisticsFormChange;
  window.refreshWorkshopLogistics = refreshWorkshopLogistics;
  window.setWorkshopLogisticsMode = setWorkshopLogisticsMode;
  window.setWorkshopLogisticsFilter = setWorkshopLogisticsFilter;
  window.printWorkshopLogistics = printWorkshopLogistics;
}
