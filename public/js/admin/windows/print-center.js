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
  views: null, viewId: null, people: null, error: '',
};
/** Pořadí načítání: odpověď platí jen pro poslední vyžádanou sestavu, pozdní se zahodí. */
let loadSeq = 0;
/**
 * Rozpracovaný tisk. Mobilní prohlížeče na `window.print()` nečekají a stránku vykreslují později, i opakovaně
 * (změna papíru), pokaždé mezi `beforeprint` a `afterprint`. Tisk proto končí až další akcí uživatele na stránce,
 * což stačí i tam, kde `afterprint` nepřijde.
 * @type {{ report: string, css: string }|null}
 */
let printJob = null;
const PRINT_JOB_END_EVENTS = ['pointerdown', 'keydown', 'popstate'];
const LOADING_TEXT = 'Sestava se ještě načítá…';

const canPrint = (permissions) => Boolean(permissions?.superadmin || permissions?.canPrint);

/**
 * Sestavy, které uživatel smí tisknout: bez práva Tisk žádné, jmenný rozpis a ubytování jen s právem na jméno a příjmení
 * (ubytování i na objekt a zájem, bez něj by chyběli „Nepřiřazení“), seznamy z registrací jen s modulem Administrativa.
 * @param {string[]} columns
 * @param {object} permissions
 */
export function availableReports(columns, permissions) {
  if (!canPrint(permissions)) return [];
  const roster = canSeeRoster(columns, permissions);
  const admin = Boolean(permissions?.superadmin || permissions?.accessAdmin);
  const cols = new Set(columns || []);
  const names = cols.has('first_name') && cols.has('last_name');
  const allowed = {
    accommodation: admin && names && cols.has('accommodation_house') && cols.has('accommodation'),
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
const currentView = () => printState.views?.find((v) => v.id === printState.viewId) || null;
const peopleKey = () => `${printState.report}:${printState.report === 'view' ? printState.viewId : ''}:${currentFormId()}`;
const peopleReady = () => printState.people?.key === peopleKey();
const scheduleReady = () => printState.data?.formId === currentFormId();
const currentEntries = () => filterSchedule(printState.data?.entries, printState);
/** Jmenný rozpis patří k právě zobrazenému ročníku (po přepnutí může dorazit pozdní odpověď). */
const rosterReady = () => Boolean(printState.roster && printState.roster.formId === printState.data?.formId);

/** Proč zvolenou sestavu nejde zobrazit ani vytisknout (prázdný text = je připravená pro zobrazený ročník). */
function reportBlockReason(report) {
  if (printState.error) return `Sestavu se nepodařilo načíst: ${printState.error}`;
  if (report.id === 'view' && printState.views && !currentView()) return 'Zatím nemáte žádný uložený pohled.';
  const ready = report.source === 'people' ? peopleReady() : scheduleReady() && (!report.roster || rosterReady());
  return ready ? '' : LOADING_TEXT;
}

const formTitleById = (id) => {
  const title = adminState.adminForms?.find((f) => f.id === id)?.title;
  return title ? String(title).trim() : '';
};

function loadedEditionTitle(report) {
  const loaded = report.source === 'people' ? printState.people : printState.data;
  if (!loaded) return '';
  return loaded.formTitle || formTitleById(loaded.formId) || (loaded.formId ? `#${loaded.formId}` : '');
}

/** HTML zvolené sestavy (náhled i tisk). */
function renderReportHtml() {
  const report = currentReport();
  const blocked = reportBlockReason(report);
  if (blocked) return `<p class="ws-log-empty">${escapeHtml(blocked)}</p>`;
  const entries = currentEntries();
  const options = { signature: printState.signature, orientation: printState.orientation };
  if (report.source === 'people') {
    const { rows, columns } = printState.people;
    switch (report.id) {
      case 'accommodation': return renderAccommodationHtml(rows, columns, options);
      case 'kitchen-counts': return renderKitchenCountsHtml(rows, columns, options);
      case 'kitchen-diets': return renderDietListHtml(rows, columns, options);
      case 'tshirts': return renderTshirtMatrixHtml(rows, columns, options);
      default: return renderViewHtml(rows, columns, adminState.allMetaColumns, options);
    }
  }
  switch (report.id) {
    case 'ws-names':
      return renderRosterHtml(entries, printState.roster.byTermId, options);
    case 'ws-doors':
      return renderDoorCardsHtml(entries, { edition: loadedEditionTitle(report) });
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
  sel.innerHTML = (printState.views || []).map((v) => `<option value="${v.id}"${v.id === printState.viewId ? ' selected' : ''}>${escapeHtml(v.name)}</option>`).join('');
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
  } else if (scheduleReady()) {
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
  if (!reports.length) return;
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

  const data = scheduleReady() ? printState.data : null;
  if (data && report.source === 'schedule') {
    const rooms = data.rooms.map((r) => r.name);
    if (data.entries.some((e) => !e.roomName)) rooms.push(NO_ROOM);
    if (printState.day && !data.days.includes(printState.day)) printState.day = '';
    if (printState.room && !rooms.includes(printState.room)) printState.room = '';
    fillSelect($('printDay'), data.days, printState.day, 'Všechny dny');
    fillSelect($('printRoom'), rooms, printState.room, 'Všechny místnosti');
  }
  const content = $('printContent');
  if (content) content.innerHTML = renderReportHtml();
  renderStatus(report);
}

async function getJson(url) {
  const res = await apiFetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Chyba serveru (${res.status}).`);
  return data;
}

/**
 * Načte podklady zvolené sestavy (rozpis programu, nebo registrace) a překreslí okno.
 * Do náhledu i tisku se dostane jen odpověď na poslední vyžádanou sestavu a zobrazený ročník.
 */
async function loadReportData() {
  const seq = ++loadSeq;
  printState.people = null;
  printState.error = '';
  renderPrintCenter();
  const report = currentReport();
  const formId = currentFormId();
  const isCurrent = () => seq === loadSeq && formId === currentFormId();
  try {
    if (report.id === 'view' && !printState.views) {
      const views = await getJson('/api/admin/views');
      if (!isCurrent()) return;
      printState.views = views;
      if (!currentView()) printState.viewId = views[0]?.id ?? null;
    }
    if (report.source === 'people') {
      if (report.id !== 'view' || currentView()) {
        const key = peopleKey();
        const data = await getJson(peopleUrl(report.id, formId, currentView()?.config));
        if (!isCurrent()) return;
        printState.people = { key, formId, formTitle: formTitleById(formId), rows: data.rows || [], columns: data.columns || [] };
      }
    } else {
      if (!scheduleReady()) {
        const data = await getJson(`/api/admin/catalogs/program-schedule?formId=${formId}`);
        if (!isCurrent()) return;
        printState.data = data ? { ...data, formTitle: data.formTitle || formTitleById(data.formId ?? formId) } : data;
      }
      if (report.roster && !rosterReady()) {
        const roster = await getJson(`/api/admin/catalogs/program-roster?formId=${formId}`);
        if (!isCurrent()) return;
        printState.roster = roster;
      }
    }
  } catch (err) {
    if (!isCurrent()) return;
    printState.error = err.message;
    showActionToast(reportBlockReason(report), 'error');
  }
  renderPrintCenter();
}

export async function refreshPrintCenter() {
  Object.assign(printState, { data: null, roster: null, views: null });
  syncFormSelectors();
  await loadReportData();
}

export async function openPrintCenter() {
  if (!canPrint(adminState.currentUser?.permissions)) {
    showActionToast('Nemáte oprávnění k tisku', 'error');
    return;
  }
  openModal(BACKDROP_ID);
  renderPrintCenter();
  if (!adminState.adminForms?.length) await loadAdminForms();
  if (!adminState.currentFormId) {
    adminState.currentFormId = adminState.currentEditionFormId || adminState.adminForms[0]?.id || 1;
  }
  await refreshPrintCenter();
}

export function closePrintCenter() {
  endPrintJob();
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
  // Náhled předchozího ročníku zmizí hned; tabulka registrací nečeká na pomalou sestavu.
  await Promise.all([
    refreshPrintCenter(),
    loadFormFieldOptions(nextId).then(() => (isAdminWorkspaceLoaded() ? loadRegistrations() : null)),
  ]);
}

export async function setPrintReport(reportId) {
  printState.report = PRINT_REPORTS.some((r) => r.id === reportId) ? reportId : 'ws-rooms';
  await loadReportData();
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

/** Tisková podoba stránky (`body[data-print]` + orientace papíru) pro rozpracovaný tisk. */
function applyPrintStyles() {
  if (!printJob) return;
  let pageStyle = $(PAGE_STYLE_ID);
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = PAGE_STYLE_ID;
    document.head.appendChild(pageStyle);
  }
  pageStyle.textContent = printJob.css;
  document.body.dataset.print = printJob.report;
}

function removePrintStyles() {
  delete document.body.dataset.print;
  $(PAGE_STYLE_ID)?.remove();
}

/** Konec tisku: další tisk stránky (Ctrl+P) už sestavu nevytiskne. */
function endPrintJob() {
  printJob = null;
  removePrintStyles();
  window.removeEventListener('beforeprint', applyPrintStyles);
  window.removeEventListener('afterprint', removePrintStyles);
  for (const type of PRINT_JOB_END_EVENTS) window.removeEventListener(type, endPrintJob, true);
}

/** Tisk: sestava se vloží do samostatné oblasti pod <body>, @media print skryje zbytek stránky. */
export function printCurrentReport() {
  const report = currentReport();
  const blocked = reportBlockReason(report);
  if (blocked) {
    showActionToast(blocked, 'error');
    return;
  }
  const title = report.id === 'view' ? (currentView()?.name || report.title) : report.title;
  let area = $(PRINT_AREA_ID);
  if (!area) {
    area = document.createElement('div');
    area.id = PRINT_AREA_ID;
    document.body.appendChild(area);
  }
  const edition = loadedEditionTitle(report);
  const dayPart = report.source === 'schedule' && printState.day ? ` – ${escapeHtml(printState.day)}` : '';
  const editionPart = edition ? ` <span class="print-edition">· ${escapeHtml(edition)}</span>` : '';
  area.innerHTML = (report.id === 'ws-doors' ? '' : `<h1 class="print-title">${escapeHtml(title)}${dayPart}${editionPart}</h1>`)
    + renderReportHtml();
  printJob = { report: report.id, css: pageStyleCss(printState.orientation) };
  applyPrintStyles();
  window.addEventListener('beforeprint', applyPrintStyles);
  window.addEventListener('afterprint', removePrintStyles);
  for (const type of PRINT_JOB_END_EVENTS) window.addEventListener(type, endPrintJob, true);
  window.print();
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
