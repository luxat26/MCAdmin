// =============================================================================
//  Win98 Admin Module: 🖨️ Tiskárna (issue #335, ticket #30)
//  Jedno okno pro tiskové sestavy: výběr sestavy, filtry, náhled a tisk přes window.print().
//  Přístup jen s právem Tisk (canPrint); sestavy se jmény navíc respektují povolené sloupce
//  (ADR-003, server vrací jen to, co uživatel smí vidět).
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal } from '../core/index.js';
import { loadAdminForms, loadFormFieldOptions, syncFormSelectors } from './forms-manager.js';
import {
  NO_ROOM, canSeeRoster, filterSchedule, groupSchedule, renderScheduleHtml, renderDoorCardsHtml, renderRosterHtml
} from './workshop-logistics.js';

const BACKDROP_ID = 'printCenterBackdrop';
const PRINT_AREA_ID = 'printArea';
const PAGE_STYLE_ID = 'printPageStyle';

/**
 * Katalog sestav. `list` = seznam lidí (nabízí sloupec pro podpis), `roster` = potřebuje jmenný rozpis.
 * @type {Array<{ id: string, group: string, label: string, title: string, list?: boolean, roster?: boolean }>}
 */
export const PRINT_REPORTS = [
  { id: 'ws-rooms', group: 'Workshopy a místnosti', label: '🚪 Rozpis podle místností', title: 'Rozpis místností & přípravy' },
  { id: 'ws-blocks', group: 'Workshopy a místnosti', label: '🕒 Rozpis podle bloků', title: 'Rozpis místností & přípravy' },
  { id: 'ws-names', group: 'Workshopy a místnosti', label: '👥 Seznam lidí na workshopy', title: 'Jmenný rozpis workshopů', list: true, roster: true },
  { id: 'ws-doors', group: 'Workshopy a místnosti', label: '🪧 Karty na dveře', title: 'Karty na dveře' },
];

const printState = { report: 'ws-rooms', data: null, roster: null, day: '', room: '', signature: false, orientation: 'portrait' };

/**
 * Sestavy, které uživatel smí tisknout (jmenný rozpis jen s právem na jméno a příjmení).
 * @param {string[]} columns
 * @param {object} permissions
 */
export function availableReports(columns, permissions) {
  const roster = canSeeRoster(columns, permissions);
  return PRINT_REPORTS.filter((r) => !r.roster || roster);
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
const currentEntries = () => filterSchedule(printState.data?.entries, printState);
/** Jmenný rozpis patří k právě zobrazenému ročníku (po přepnutí může dorazit pozdní odpověď). */
const rosterReady = () => Boolean(printState.roster && printState.roster.formId === printState.data?.formId);

/** HTML zvolené sestavy (náhled i tisk). */
function renderReportHtml() {
  const entries = currentEntries();
  switch (currentReport().id) {
    case 'ws-names':
      return rosterReady()
        ? renderRosterHtml(entries, printState.roster.byTermId, { signature: printState.signature })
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

function renderPrintCenter() {
  const reports = availableReports(adminState.availableColumns, adminState.currentUser?.permissions);
  if (!reports.some((r) => r.id === printState.report)) printState.report = reports[0].id;
  renderReportSelect(reports);
  const report = currentReport();
  const signatureLabel = $('printSignatureLabel');
  if (signatureLabel) signatureLabel.style.display = report.list ? '' : 'none';

  const data = printState.data;
  if (!data) return;
  const rooms = data.rooms.map((r) => r.name);
  if (data.entries.some((e) => !e.roomName)) rooms.push(NO_ROOM);
  if (printState.day && !data.days.includes(printState.day)) printState.day = '';
  if (printState.room && !rooms.includes(printState.room)) printState.room = '';
  fillSelect($('printDay'), data.days, printState.day, 'Všechny dny');
  fillSelect($('printRoom'), rooms, printState.room, 'Všechny místnosti');

  const content = $('printContent');
  if (content) content.innerHTML = renderReportHtml();
  const status = $('printStatus');
  if (status) {
    const entries = currentEntries();
    const taken = entries.reduce((sum, e) => sum + (Number(e.taken) || 0), 0);
    const full = entries.filter((e) => e.full).length;
    const form = adminState.adminForms?.find((f) => f.id === data.formId)?.title || `#${data.formId}`;
    status.innerHTML = [`Formulář: ${form}`, `${entries.length} termínů`, `${new Set(entries.map((e) => e.roomName).filter(Boolean)).size} místností`,
      `${taken} přihlášek`, full ? `${full}× PLNO` : ''].filter(Boolean).map((t) => `<span class="win-status-pane">${escapeHtml(t)}</span>`).join('');
  }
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

export async function refreshPrintCenter() {
  try {
    const formId = Number(adminState.currentFormId) || Number(adminState.currentEditionFormId) || 1;
    const data = await getJson(`/api/admin/catalogs/program-schedule?formId=${formId}`);
    printState.data = data;
    printState.roster = null;
    if (currentReport().roster) await loadRoster(data.formId);
    syncFormSelectors();
    renderPrintCenter();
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
  adminState.currentFormId = nextId;
  adminState.currentPage = 1;
  syncFormSelectors();
  await loadFormFieldOptions(nextId);
  await refreshPrintCenter();
}

export async function setPrintReport(reportId) {
  printState.report = PRINT_REPORTS.some((r) => r.id === reportId) ? reportId : 'ws-rooms';
  renderPrintCenter();
  if (currentReport().roster && !rosterReady() && printState.data) {
    await loadRoster(printState.data.formId);
    renderPrintCenter();
  }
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
  if (!printState.data) return;
  const report = currentReport();
  if (report.roster && !rosterReady()) {
    showActionToast('Jmenný rozpis se ještě načítá – zkuste tisk za chvíli.', 'error');
    return;
  }
  let area = $(PRINT_AREA_ID);
  if (!area) {
    area = document.createElement('div');
    area.id = PRINT_AREA_ID;
    document.body.appendChild(area);
  }
  area.innerHTML = (report.id === 'ws-doors' ? '' : `<h1 class="print-title">${escapeHtml(report.title)}${printState.day ? ` – ${escapeHtml(printState.day)}` : ''}</h1>`)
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
  window.setPrintOption = setPrintOption;
  window.printCurrentReport = printCurrentReport;
}
