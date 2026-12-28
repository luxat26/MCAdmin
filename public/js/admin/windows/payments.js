// =============================================================================
//  Win98 Admin Module: Platby – import výpisu, náhled, přehled (issue #190)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import { formatCzk, formatCzDate, formatMoney, isCountablePayment } from '/js/shared/payment-matching.js';
import { openPaymentAssignModal } from './payments-assign.js';
import { renderOverviewSections, handleOverviewClick, formatDiff } from './payments-sections.js';

const STALE_DAYS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
const DECISION_STATUSES = new Set(['candidates', 'unmatched', 'duplicate', 'currency', 'nonpositive']);
const STATUS_LABELS = {
  candidates: 'ke kontrole', unmatched: 'nespárováno', duplicate: 'možná dvojí platba', currency: 'jiná měna', nonpositive: 'záporná nebo nulová částka',
  auto: 'automaticky', alias: 'dřívější přiřazení', already_imported: 'už nahráno', other_edition: 'započteno v jiném ročníku',
};
const TOTAL_LABELS = [
  ['rows', 'řádků'], ['alreadyImported', 'už dříve nahráno'], ['auto', 'spárováno automaticky'],
  ['alias', 'podle dřívějšího přiřazení'], ['candidates', 'ke kontrole'], ['unmatched', 'nespárováno'],
  ['duplicate', 'možná dvojí platba'], ['currency', 'jiná měna'], ['nonpositive', 'záporná nebo nulová částka'], ['otherEdition', 'započteno v jiném ročníku'],
];
const OPTIONAL_TOTALS = new Set(['nonpositive', 'otherEdition']);

const $ = (id) => document.getElementById(id);

function formIdParam() {
  const id = Number(adminState.currentFormId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function callApi(path, { method = 'GET', body } = {}) {
  const res = await apiFetch(`/api/admin/payments/${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Operace se nezdařila.'), { status: res.status });
  return data;
}

function ensureShell() {
  const root = $('payRoot');
  if (!root || root.dataset.ready === '1') return;
  root.dataset.ready = '1';
  root.innerHTML = `
    <div class="pay-scroll">
      <fieldset class="win-fieldset">
        <legend class="win-legend">Stav dat</legend>
        <div id="payHeader"></div>
        <div class="pay-actions">
          <label for="payDueDays">Splatnost (dní):</label>
          <input type="number" id="payDueDays" class="win-input" min="1" max="365" style="width: 70px;">
          <button class="win-btn" type="button" id="paySaveDueBtn">Uložit</button>
          <button class="win-btn" type="button" id="payRecheckBtn">🔍 Zkontrolovat bez nového výpisu</button>
        </div>
      </fieldset>
      <fieldset class="win-fieldset">
        <legend class="win-legend">Import bankovního výpisu</legend>
        <div id="payDropZone" class="pay-dropzone">
          Přetáhněte sem výpis (.xlsx) nebo
          <button class="win-btn" type="button" id="payPickBtn">📂 Vybrat výpis…</button>
          <input type="file" id="payFileInput" accept=".xlsx" style="display: none;">
        </div>
        <div id="payPreview"></div>
      </fieldset>
      <div id="payOverview"></div>
    </div>`;
  $('payPickBtn').addEventListener('click', () => $('payFileInput').click());
  $('payFileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleFile(file);
  });
  const zone = $('payDropZone');
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });
  $('paySaveDueBtn').addEventListener('click', saveDueDays);
  $('payRecheckBtn').addEventListener('click', recheck);
  $('payPreview').addEventListener('click', handlePreviewClick);
  $('payOverview').addEventListener('click', (e) => handleOverviewClick(e, loadOverview));
}

function renderHeader() {
  const ov = adminState.payments.overview;
  const box = $('payHeader');
  if (!box || !ov) return;
  const asOfMs = ov.asOf ? Date.parse(String(ov.asOf).replace(' ', 'T')) : NaN;
  const stale = !ov.asOf || !Number.isFinite(asOfMs) || Date.now() - asOfMs > STALE_DAYS * DAY_MS;
  box.innerHTML = `
    <div>Data o platbách k <b>${escapeHtml(formatCzDate(ov.asOf) || '—')}</b>, poslední import ${escapeHtml(ov.lastImportAt ? `${formatCzDate(ov.lastImportAt)} ${String(ov.lastImportAt).slice(11, 16)}` : 'zatím žádný')}</div>
    ${ov.missingRows ? `<div class="pay-warning">⚠ Chybí platby, nahrajte výpis znovu: <span class="badge-tag">${escapeHtml(ov.missingRows)}</span></div>` : ''}
    ${stale ? '<div class="pay-warning">⚠ Data o platbách jsou starší než 2 dny – upomínky mohou dostat i lidé, kteří mezitím zaplatili.</div>' : ''}`;
  const due = $('payDueDays');
  if (due && document.activeElement !== due) due.value = ov.dueDays ?? '';
}

/** Shows overview data unless the edition was switched while they were loading. */
function showOverview(data, formId) {
  if (formId !== formIdParam()) return;
  adminState.payments.overview = data;
  renderHeader();
  renderOverviewSections();
}

export async function loadOverview() {
  const formId = formIdParam();
  showOverview(await callApi(`overview${formId ? `?formId=${formId}` : ''}`), formId);
}

/** Entry point called when the „Platby“ tab opens. */
export async function loadPaymentsModule() {
  ensureShell();
  // Rozpracovaný náhled patří ročníku, ve kterém vznikl.
  if (adminState.payments.file && adminState.payments.file.formId !== formIdParam()) clearPreview();
  if (adminState.payments.formId !== formIdParam()) {
    adminState.payments.formId = formIdParam();
    adminState.payments.overview = null;
    $('payHeader').innerHTML = '';
    $('payOverview').innerHTML = '';
  }
  try {
    await loadOverview();
  } catch (err) {
    showActionToast(`Chyba načítání plateb: ${err.message}`, 'error');
  }
}

/** The edition may have changed (called with every sync of the edition selectors). */
export function onPaymentsEditionChange() {
  if (adminState.payments.formId === formIdParam() || !document.querySelector('#tabPayments.active')) return;
  loadPaymentsModule();
}

async function saveDueDays() {
  const btn = $('paySaveDueBtn');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const dueDays = Number($('payDueDays').value);
    await callApi('settings', { method: 'PUT', body: { dueDays } });
    showActionToast('Splatnost uložena', 'success');
    await loadOverview();
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function recheck() {
  const btn = $('payRecheckBtn');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const formId = formIdParam();
    const data = await callApi('recheck', { method: 'POST', body: { formId } });
    showOverview(data, formId);
    const n = Array.isArray(data.warnings) ? data.warnings.length : 0;
    showActionToast(`Kontrola hotova${n ? ` (${n} upozornění u ručních stavů)` : ''}`, 'success');
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Soubor se nepodařilo přečíst.'));
    reader.readAsDataURL(file);
  });
}

async function handleFile(file) {
  if (!/\.xlsx$/i.test(file.name)) {
    showActionToast('Podporován je pouze soubor .xlsx.', 'error');
    return;
  }
  try {
    await loadPreview({ fileName: file.name, fileBase64: await readBase64(file), formId: formIdParam() });
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

/** Shows the preview; of the given decisions keeps those whose row still waits for one. */
async function loadPreview(file, decisions = {}) {
  const preview = await callApi('preview', { method: 'POST', body: file });
  if (file.formId !== formIdParam()) return;
  const waiting = new Set((preview.rows || []).filter((r) => DECISION_STATUSES.has(r.status)).map((r) => r.fingerprint));
  // Soubor a rozhodnutí přepsat až po úspěšném náhledu, ať „Zapsat“ nepošle jiný výpis, než je vidět.
  adminState.payments.file = { ...file, stateHash: preview.stateHash };
  adminState.payments.decisions = Object.fromEntries(Object.entries(decisions).filter(([fingerprint]) => waiting.has(fingerprint)));
  adminState.payments.preview = preview;
  renderPreview();
}

function clearPreview() {
  adminState.payments.preview = null;
  adminState.payments.file = null;
  adminState.payments.decisions = {};
  const box = $('payPreview');
  if (box) box.innerHTML = '';
}

function decisionLabel(row) {
  const d = adminState.payments.decisions[row.fingerprint];
  if (!d) return '<span class="pay-muted">nechat nespárované</span>';
  if (d.action === 'ignore') return 'nepatří k MC';
  return `přiřadit (${d.allocations.length}): ${escapeHtml(d.label || '')}`;
}

function renderChangesTable(changes) {
  const rows = changes.map((c) => `
    <tr>
      <td>${escapeHtml(c.name)}</td>
      <td class="pay-num">${escapeHtml(formatCzk(c.price))}</td>
      <td class="pay-num">${escapeHtml(formatCzk(c.paidBefore))} → ${escapeHtml(formatCzk(c.paidAfter))}</td>
      <td class="pay-num">${escapeHtml(formatDiff(c.diff))}</td>
      <td>${c.manualLocked
        ? `${escapeHtml(c.oldStatus)} <span class="pay-muted">ručně nastaveno – nemění se</span>`
        : `${escapeHtml(c.oldStatus || '—')} → ${escapeHtml(c.newStatus || '—')}`}</td>
    </tr>`).join('');
  return `<div class="win-table-container pay-table-box"><table class="win-table">
    <thead><tr><th>Jméno</th><th>Cena</th><th>Zaplaceno před → po</th><th>Rozdíl</th><th>Stav</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="pay-empty">Žádné změny registrací.</td></tr>'}</tbody></table></div>`;
}

function renderDecisionTable(rows, countedRows) {
  const counted = countedRows.map((r) => `
    <tr class="pay-row-muted">
      <td class="pay-wrap">${escapeHtml(r.text)}</td>
      <td class="pay-num">${escapeHtml(formatMoney(r.amount, r.currency))}</td>
      <td class="pay-wrap" colspan="3">${escapeHtml(STATUS_LABELS[r.status])}${r.countedIn ? ` <span class="badge-tag">${escapeHtml(r.countedIn)}</span>` : ''}</td>
    </tr>`).join('');
  const body = rows.map((r) => `
    <tr>
      <td class="pay-wrap">${escapeHtml(r.text)}</td>
      <td class="pay-num">${escapeHtml(formatMoney(r.amount, r.currency))}</td>
      <td>${escapeHtml(STATUS_LABELS[r.status] || r.status)}</td>
      <td class="pay-wrap">${decisionLabel(r)}</td>
      <td class="pay-nowrap">
        ${isCountablePayment(r) ? `<button class="win-btn" type="button" data-pay-action="assign" data-fp="${escapeHtml(r.fingerprint)}">Přiřadit…</button>` : ''}
        <button class="win-btn" type="button" data-pay-action="ignore" data-fp="${escapeHtml(r.fingerprint)}">Nepatří k MC</button>
        <button class="win-btn" type="button" data-pay-action="reset" data-fp="${escapeHtml(r.fingerprint)}">Nechat nespárované</button>
      </td>
    </tr>`).join('');
  return `<div style="font-weight: bold; margin: 8px 0 4px;">Řádky ke kontrole (${rows.length})</div>
    <div class="win-table-container pay-table-box"><table class="win-table">
    <thead><tr><th>Text z výpisu</th><th>Částka</th><th>Stav</th><th>Rozhodnutí</th><th></th></tr></thead>
    <tbody>${body}${counted}</tbody></table></div>`;
}

export function renderPreview() {
  const pv = adminState.payments.preview;
  const box = $('payPreview');
  if (!box || !pv) return;
  const totals = TOTAL_LABELS.filter(([key]) => !OPTIONAL_TOTALS.has(key) || pv.totals?.[key]).map(([key, label]) => `${escapeHtml(label)}: <b>${escapeHtml(pv.totals?.[key] ?? 0)}</b>`).join(' · ');
  const errors = [...(pv.errors || []), ...(pv.problems || [])].map((e) => `<div class="pay-error">${escapeHtml(e)}</div>`).join('');
  const decisionRows = (pv.rows || []).filter((r) => DECISION_STATUSES.has(r.status));
  const countedRows = (pv.rows || []).filter((r) => r.status === 'other_edition');
  box.innerHTML = `
    <div class="pay-preview">
      <div style="font-weight: bold;">Náhled: ${escapeHtml(pv.fileName)} (výpis k ${escapeHtml(formatCzDate(pv.statementDate) || '—')})</div>
      <div class="pay-totals">${totals}</div>
      ${errors}
      ${renderChangesTable(pv.changes || [])}
      ${decisionRows.length || countedRows.length ? renderDecisionTable(decisionRows, countedRows) : ''}
      <div class="pay-actions">
        <button class="win-btn btn-default" type="button" data-pay-action="apply" ${pv.errors?.length ? 'disabled' : ''}>✔ Zapsat do registrací</button>
        <button class="win-btn" type="button" data-pay-action="cancel">✖ Zrušit náhled</button>
      </div>
    </div>`;
}

async function applyImport() {
  const btn = document.querySelector('#payPreview button[data-pay-action="apply"]');
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try {
    await applyImportRequest();
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function applyImportRequest() {
  const { file, decisions } = adminState.payments;
  if (!file) return;
  const payload = Object.entries(decisions).map(([fingerprint, d]) => (
    d.action === 'ignore' ? { fingerprint, action: 'ignore' } : { fingerprint, action: 'assign', allocations: d.allocations }
  ));
  let data;
  try {
    data = await callApi('apply', { method: 'POST', body: { ...file, decisions: payload } });
  } catch (err) {
    if (err.status !== 409) throw err;
    showActionToast(err.message, 'error');
    if (adminState.payments.file === file) await loadPreview(file, decisions);
    return;
  }
  const warnings = Array.isArray(data.warnings) ? data.warnings.length : 0;
  showActionToast(`Import zapsán: ${data.inserted} plateb, změněno ${data.changes?.length ?? 0} registrací${warnings ? `, ${warnings} upozornění u ručních stavů` : ''}${data.unreadable ? `, řádků bez čitelné částky: ${data.unreadable}` : ''}`, 'success');
  clearPreview();
  await loadOverview();
}

async function handlePreviewClick(event) {
  const btn = event.target.closest('button[data-pay-action]');
  if (!btn) return;
  const state = adminState.payments;
  const row = (state.preview?.rows || []).find((r) => r.fingerprint === btn.dataset.fp);
  try {
    switch (btn.dataset.payAction) {
      case 'apply': await applyImport(); return;
      case 'cancel': clearPreview(); return;
      case 'reset': delete state.decisions[btn.dataset.fp]; break;
      case 'ignore': state.decisions[btn.dataset.fp] = { action: 'ignore' }; break;
      case 'assign': {
        if (!row) return;
        const allocations = await openPaymentAssignModal({ text: row.text, amount: row.amount, candidates: row.candidates, formId: state.file?.formId });
        if (!allocations) return;
        state.decisions[row.fingerprint] = {
          action: 'assign',
          allocations: allocations.map(({ registrationId, amount }) => ({ registrationId, amount })),
          label: allocations.map((a) => `${a.name || `#${a.registrationId}`} ${formatCzk(a.amount)}`).join(', '),
        };
        break;
      }
      default: return;
    }
    renderPreview();
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

if (typeof window !== 'undefined') {
  window.loadPaymentsModule = loadPaymentsModule;
  window.onPaymentsEditionChange = onPaymentsEditionChange;
}
