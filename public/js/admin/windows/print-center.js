// =============================================================================
//  Win98 Admin Module: 🖨️ Tiskárna (issue #335, ticket #30)
//  Jedno okno pro tiskové sestavy: výběr sestavy, filtry, náhled a tisk přes window.print().
//  Workshopy a místnosti jdou z rozpisu programu, seznamy lidí (Ubytování, uložený pohled)
//  z GET /api/admin/registrations (jen povolené sloupce).
//  Přístup jen s právem Tisk (canPrint); sestavy se jmény navíc respektují povolené sloupce
//  (ADR-003, server vrací jen to, co uživatel smí vidět).
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal } from '../core/index.js';
import { loadAdminForms, loadFormFieldOptions, syncFormSelectors, switchActiveForm } from './forms-manager.js';
import { isAdminWorkspaceLoaded } from './auth-session.js';
import { loadRegistrations } from './registrations-grid.js';
import {
  NO_ROOM, canSeeRoster, filterSchedule, groupSchedule, renderScheduleHtml, renderDoorCardsHtml, renderRosterHtml
} from './workshop-logistics.js';
import { ACCOMMODATION_COLUMNS, groupAccommodation, renderAccommodationHtml, renderViewHtml } from './print-people.js';
import {
  KITCHEN_COLUMNS, TSHIRT_COLUMNS, groupSpecialDiets, renderKitchenCountsHtml, renderDietListHtml, renderTshirtMatrixHtml
} from './print-kitchen.js';

const BACKDROP_ID = 'printCenterBackdrop';
const PRINT_AREA_ID = 'printArea';
const PAGE_STYLE_ID = 'printPageStyle';

/**
 * Katalog sestav. `source`: `schedule` = rozpis programu, `people` = registrace.
 * `list` = seznam lidí (nabízí sloupec pro podpis), `roster` = potřebuje jmenný rozpis.
 * @type {Array<{ id: string, group: string, label: string, title: string, source: 'schedule'|'people', list?: boolean, roster?: boolean }>}
 */
export const PRINT_REPORTS = [
  { id: 'ws-rooms', group: 'Workshopy a místnosti', label: '🚪 Rozpis podle místností', title: 'Rozpis místností & přípravy', source: 'schedule' },
  { id: 'ws-blocks', group: 'Workshopy a místnosti', label: '🕒 Rozpis podle bloků', title: 'Rozpis místností & přípravy', source: 'schedule' },
  { id: 'ws-names', group: 'Workshopy a místnosti', label: '👥 Seznam lidí na workshopy', title: 'Jmenný rozpis workshopů', source: 'schedule', list: true, roster: true },
  { id: 'ws-doors', group: 'Workshopy a místnosti', label: '🪧 Karty na dveře', title: 'Karty na dveře', source: 'schedule' },
  { id: 'accommodation', group: 'Ubytování', label: '🛏️ Seznam lidí podle objektů', title: 'Ubytování', source: 'people', list: true },
  { id: 'kitchen-counts', group: 'Kuchyně a trička', label: '🍽️ Počty jídel a diet', title: 'Kuchyně – počty jídel', source: 'people' },
  { id: 'kitchen-diets', group: 'Kuchyně a trička', label: '🥗 Diety a alergie', title: 'Kuchyně – diety a alergie', source: 'people', list: true },
  { id: 'tshirts', group: 'Kuchyně a trička', label: '👕 Trička velikost × barva', title: 'Trička – velikost × barva', source: 'people' },
  { id: 'view', group: 'Uložené pohledy', label: '📋 Podle uloženého pohledu', title: 'Uložený pohled', source: 'people', list: true },
];

/** Sloupce registrací, které si sestava vyžádá (server vrátí jen povolené). */
const REPORT_COLUMNS = {
  accommodation: ACCOMMODATION_COLUMNS,
  'kitchen-counts': KITCHEN_COLUMNS,
  'kitchen-diets': KITCHEN_COLUMNS,
  tshirts: TSHIRT_COLUMNS,
};

const printState = {
  report: 'ws-rooms', data: null, roster: null, day: '', room: '', signature: false, orientation: 'portrait',
  views: [], viewId: null, people: null,
};

/**
 * Sestavy, které uživatel smí tisknout: jmenný rozpis a ubytování jen s právem na jméno a příjmení
 * (ubytování i na objekt), seznamy z registrací jen s modulem Administrativa.
 * @param {string[]} columns
 * @param {object} permissions
 */
export function availableReports(columns, permissions) {
  const roster = canSeeRoster(columns, permissions);
  const admin = Boolean(permissions?.superadmin || permissions?.accessAdmin);
  const cols = new Set(columns || []);
  const names = cols.has('first_name') && cols.has('last_name');
  const allowed = {
    accommodation: admin && names && cols.has('accommodation_house'),
    'kitchen-counts': admin && (cols.has('meals') || cols.has('sobotar_meals')),
    'kitchen-diets': admin && names && (cols.has('diet') || cols.has('allergies')),
    tshirts: admin && cols.has('tshirt_size') && cols.has('tshirt_color'),
    view: admin,
  };
  return PRINT_REPORTS.filter((r) => (!r.roster || roster) && (allowed[r.id] ?? true));
}

/**
 * URL registrací pro sestavu se seznamem lidí (uložený pohled: jeho sloupce, filtry, řazení a hledání).
 * @param {string} reportId sestava se zdrojem `people`
 * @param {number} formId
 * @param {{ columns?: string[], filters?: object, sortBy?: string, sortDir?: string, q?: string }} [viewConfig]
 */
export function peopleUrl(reportId, formId, viewConfig = {}) {
  const params = new URLSearchParams({ pageSize: 'all', formId: String(formId), print: '1' });
  if (REPORT_COLUMNS[reportId]) {
    params.set('columns', REPORT_COLUMNS[reportId].join(','));
    params.set('sort', 'last_name');
  } else {
    params.set('columns', (viewConfig.columns || []).join(','));
    params.set('filters', JSON.stringify(viewConfig.filters || {}));
    params.set('sort', viewConfig.sortBy || 'id');
    params.set('dir', viewConfig.sortDir === 'desc' ? 'desc' : 'asc');
    if (viewConfig.q) params.set('q', viewConfig.q);
  }
  return `/api/admin/registrations?${params}`;
}

/**
 * CSS pravidlo stránky pro tisk (A4 na výšku / na šířku).
 * @param {'portrait'|'landscape'} orientation
 */
export function pageStyleCss(orientation) {
  return `@page { size: A4 ${orientation === 'landscape' ? 'landscape' : 'portrait'}; margin: 12mm; }`;
}

const $ = (id) => document.getElementById(id);
const currentReport = () => PRINT_REPORTS.find((r) => r.id === printState.report) || PRINT_REPORTS[0];
const currentFormId = () => Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || 1;
const currentView = () => printState.views.find((v) => v.id === printState.viewId) || null;
const peopleKey = () => `${printState.report}:${printState.report === 'view' ? printState.viewId : ''}:${currentFormId()}`;
const peopleReady = () => printState.people?.key === peopleKey();
const currentEntries = () => filterSchedule(printState.data?.entries, printState);
/** Jmenný rozpis patří k právě zobrazenému ročníku (po přepnutí může dorazit pozdní odpověď). */
const rosterReady = () => Boolean(printState.roster && printState.roster.formId === printState.data?.formId);

/** HTML zvolené sestavy (náhled i tisk). */
function renderReportHtml() {
  const entries = currentEntries();
  const report = currentReport();
  const options = { signature: printState.signature };
  if (report.source === 'people') {
    if (report.id === 'view' && !printState.views.length) return '<p class="ws-log-empty">Zatím nemáte žádný uložený pohled.</p>';
    if (!peopleReady()) return '<p class="ws-log-empty">Načítám…</p>';
    if (printState.people.error) return `<p class="ws-log-empty">Seznam se nepodařilo načíst: ${escapeHtml(printState.people.error)}</p>`;
    const { rows, columns } = printState.people;
    switch (report.id) {
      case 'accommodation': return renderAccommodationHtml(rows, columns, options);
      case 'kitchen-counts': return renderKitchenCountsHtml(rows, columns);
      case 'kitchen-diets': return renderDietListHtml(rows, columns, options);
      case 'tshirts': return renderTshirtMatrixHtml(rows, columns);
      default: return renderViewHtml(rows, columns, adminState.allMetaColumns, options);
    }
  }
  switch (report.id) {
    case 'ws-names':
      return rosterReady()
        ? renderRosterHtml(entries, printState.roster.byTermId, options)
        : '<p class="ws-log-empty">Načítám jmenný rozpis…</p>';
    case 'ws-doors':
      return renderDoorCardsHtml(entries);
    case 'ws-blocks':
      return renderScheduleHtml(groupSchedule(entries, 'blocks'), 'blocks');
    default:
      return renderScheduleHtml(groupSchedule(entries, 'rooms'), 'rooms');
  }
}

function fillSelect(el, values, current, allLabel) {
  if (!el) return;
  el.innerHTML = `<option value="">${allLabel}</option>`
    + values.map((v) => `<option value="${escapeHtml(v)}"${v === current ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('');
}

function renderReportSelect(reports) {
  const sel = $('printReportSelect');
  if (!sel) return;
  const groups = [...new Set(reports.map((r) => r.group))];
  sel.innerHTML = groups.map((g) => `<optgroup label="${escapeHtml(g)}">${reports.filter((r) => r.group === g)
    .map((r) => `<option value="${r.id}"${r.id === printState.report ? ' selected' : ''}>${escapeHtml(r.label)}</option>`).join('')}</optgroup>`).join('');
}

function renderViewSelect() {
  const sel = $('printViewSelect');
  if (!sel) return;
  sel.innerHTML = printState.views.map((v) => `<option value="${v.id}"${v.id === printState.viewId ? ' selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
}

function renderStatus(report) {
  const status = $('printStatus');
  if (!status) return;
  const formTitle = (id) => adminState.adminForms?.find((f) => f.id === id)?.title || `#${id}`;
  let parts = [];
  if (report.source === 'people') {
    const rows = peopleReady() ? printState.people.rows : null;
    const grouped = { accommodation: groupAccommodation, 'kitchen-diets': groupSpecialDiets }[report.id];
    const count = !rows ? null
      : grouped ? grouped(rows).reduce((n, g) => n + g.rows.length, 0)
        : report.id === 'view' ? rows.length : null;
    parts = [`Formulář: ${formTitle(currentFormId())}`, count === null ? '' : `${count} osob`];
  } else if (printState.data) {
    const entries = currentEntries();
    const taken = entries.reduce((sum, e) => sum + (Number(e.taken) || 0), 0);
    const full = entries.filter((e) => e.full).length;
    parts = [`Formulář: ${formTitle(printState.data.formId)}`, `${entries.length} termínů`, `${new Set(entries.map((e) => e.roomName).filter(Boolean)).size} místností`,
      `${taken} přihlášek`, full ? `${full}× PLNO` : ''];
  }
  status.innerHTML = parts.filter(Boolean).map((t) => `<span class="win-status-pane">${escapeHtml(t)}</span>`).join('');
}

function renderPrintCenter() {
  const reports = availableReports(adminState.availableColumns, adminState.currentUser?.permissions);
  if (!reports.some((r) => r.id === printState.report)) printState.report = reports[0].id;
  renderReportSelect(reports);
  renderViewSelect();
  const report = currentReport();
  const show = (id, visible) => { const el = $(id); if (el) el.style.display = visible ? '' : 'none'; };
  show('printSignatureLabel', report.list);
  const signature = $('printSignatureCol');
  if (signature) signature.checked = printState.signature;
  show('printDay', report.source === 'schedule');
  show('printRoom', report.source === 'schedule');
  show('printViewSelect', report.id === 'view');

  const data = printState.data;
  if (data && report.source === 'schedule') {
    const rooms = data.rooms.map((r) => r.name);
    if (data.entries.some((e) => !e.roomName)) rooms.push(NO_ROOM);
    if (printState.day && !data.days.includes(printState.day)) printState.day = '';
    if (printState.room && !rooms.includes(printState.room)) printState.room = '';
    fillSelect($('printDay'), data.days, printState.day, 'Všechny dny');
    fillSelect($('printRoom'), rooms, printState.room, 'Všechny místnosti');
  }
  const content = $('printContent');
  if (content && (data || report.source === 'people')) content.innerHTML = renderReportHtml();
  renderStatus(report);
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
    if (roster.formId === printState.data?.formId) printState.roster = roster;
  } catch (err) {
    if (formId !== printState.data?.formId) return;
    printState.roster = null;
    printState.report = 'ws-rooms';
    showActionToast('Jmenný rozpis se nepodařilo načíst: ' + err.message, 'error');
  }
}

async function loadViews() {
  try {
    printState.views = await getJson('/api/admin/views');
  } catch {
    printState.views = [];
  }
  if (!printState.views.some((v) => v.id === printState.viewId)) printState.viewId = printState.views[0]?.id ?? null;
}

async function loadPeople() {
  const report = currentReport();
  const key = peopleKey();
  if (report.id === 'view' && !currentView()) return;
  try {
    const data = await getJson(peopleUrl(report.id, currentFormId(), currentView()?.config));
    if (key === peopleKey()) printState.people = { key, rows: data.rows || [], columns: data.columns || [] };
  } catch (err) {
    if (key === peopleKey()) printState.people = { key, error: err.message, rows: [], columns: [] };
    showActionToast('Seznam se nepodařilo načíst: ' + err.message, 'error');
  }
}

/** Načte podklady zvolené sestavy (rozpis programu, nebo registrace) a překreslí okno. */
async function loadReportData() {
  const report = currentReport();
  if (report.source === 'people') {
    renderPrintCenter();
    await loadPeople();
  } else {
    const formId = currentFormId();
    if (!printState.data || printState.data.formId !== formId) {
      const data = await getJson(`/api/admin/catalogs/program-schedule?formId=${formId}`);
      // Pozdní odpověď po přepnutí ročníku se zahodí.
      if (formId !== currentFormId()) return;
      printState.data = data;
      printState.roster = null;
    }
    if (report.roster && !rosterReady()) await loadRoster(printState.data.formId);
  }
  renderPrintCenter();
}

export async function refreshPrintCenter() {
  try {
    printState.data = null;
    printState.roster = null;
    printState.people = null;
    if (availableReports(adminState.availableColumns, adminState.currentUser?.permissions).some((r) => r.id === 'view')) await loadViews();
    syncFormSelectors();
    await loadReportData();
  } catch (err) {
    showActionToast('Podklady pro tisk se nepodařilo načíst: ' + err.message, 'error');
  }
}

export async function openPrintCenter() {
  openModal(BACKDROP_ID);
  if (!adminState.adminForms?.length) await loadAdminForms();
  if (!adminState.currentFormId) {
    adminState.currentFormId = adminState.currentEditionFormId || adminState.adminForms[0]?.id || 1;
  }
  syncFormSelectors();
  renderPrintCenter();
  await refreshPrintCenter();
}

export function closePrintCenter() {
  closeModal(BACKDROP_ID);
}

/**
 * Přepne ročník/databázi v Tiskárně a znovu načte podklady.
 * @param {number|string} formId
 */
export async function onPrintFormChange(formId) {
  const nextId = Number(formId) || adminState.currentEditionFormId || 1;
  switchActiveForm(nextId);
  adminState.currentPage = 1;
  syncFormSelectors();
  await loadFormFieldOptions(nextId);
  await refreshPrintCenter();
  if (isAdminWorkspaceLoaded()) await loadRegistrations();
}

export async function setPrintReport(reportId) {
  printState.report = PRINT_REPORTS.some((r) => r.id === reportId) ? reportId : 'ws-rooms';
  try {
    await loadReportData();
  } catch (err) {
    showActionToast('Podklady pro tisk se nepodařilo načíst: ' + err.message, 'error');
  }
}

export async function setPrintView(viewId) {
  printState.viewId = Number(viewId) || null;
  await setPrintReport('view');
}

/**
 * Změna filtru nebo volby tisku.
 * @param {'day'|'room'|'signature'|'orientation'} key
 * @param {string|boolean} value
 */
export function setPrintOption(key, value) {
  if (key === 'day' || key === 'room') printState[key] = String(value || '');
  if (key === 'signature') printState.signature = Boolean(value);
  if (key === 'orientation') printState.orientation = value === 'landscape' ? 'landscape' : 'portrait';
  renderPrintCenter();
}

/** Tisk: sestava se vloží do samostatné oblasti pod <body>, @media print skryje zbytek stránky. */
export function printCurrentReport() {
  const report = currentReport();
  if ((report.source === 'schedule' && !printState.data) || (report.id === 'view' && !currentView()) || printState.people?.error) return;
  const title = report.id === 'view' ? (currentView()?.name || report.title) : report.title;
  if ((report.roster && !rosterReady()) || (report.source === 'people' && !peopleReady())) {
    showActionToast('Sestava se ještě načítá – zkuste tisk za chvíli.', 'error');
    return;
  }
  let area = $(PRINT_AREA_ID);
  if (!area) {
    area = document.createElement('div');
    area.id = PRINT_AREA_ID;
    document.body.appendChild(area);
  }
  area.innerHTML = (report.id === 'ws-doors' ? '' : `<h1 class="print-title">${escapeHtml(title)}${report.source === 'schedule' && printState.day ? ` – ${escapeHtml(printState.day)}` : ''}</h1>`)
    + renderReportHtml();
  const pageStyle = document.createElement('style');
  pageStyle.id = PAGE_STYLE_ID;
  pageStyle.textContent = pageStyleCss(printState.orientation);
  document.head.appendChild(pageStyle);
  document.body.dataset.print = report.id;
  const cleanup = () => {
    delete document.body.dataset.print;
    $(PAGE_STYLE_ID)?.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
  // Některé WebView afterprint nevyšlou; print() je blokující, takže lze uklidit hned.
  if (document.body.dataset.print) setTimeout(cleanup, 0);
}

if (typeof window !== 'undefined') {
  window.openPrintCenter = openPrintCenter;
  window.closePrintCenter = closePrintCenter;
  window.onPrintFormChange = onPrintFormChange;
  window.refreshPrintCenter = refreshPrintCenter;
  window.setPrintReport = setPrintReport;
  window.setPrintView = setPrintView;
  window.setPrintOption = setPrintOption;
  window.printCurrentReport = printCurrentReport;
}
