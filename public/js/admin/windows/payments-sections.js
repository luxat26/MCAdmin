// =============================================================================
//  Win98 Admin Module: Platby – přehledové sekce (nedoplatky, přeplatky, po splatnosti, nespárované, historie)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import { formatCzk, formatCzDate, formatMoney, formatClipboardReport, isCountablePayment, normalizeCurrency } from '/js/shared/payment-matching.js';
import { updateManualSelectionUI, openMailForSelected } from './registrations-selection.js';
import { preselectEmailTemplateByKey } from './email.js';
import { openPaymentAssignModal } from './payments-assign.js';

const REVERT_CONFIRM_MS = 4000;

/** Person sections; step 3 extends these (e-mail info, template preselection) in one place. */
const PERSON_SECTIONS = {
  underpaid: { title: 'Nedoplatky', reportTitle: 'nedoplatky', listKey: 'underpaid', includeCreated: false },
  overpaid: { title: 'Přeplatky', reportTitle: 'přeplatky', listKey: 'overpaid', includeCreated: false },
  overdue: { title: 'Po splatnosti', reportTitle: 'po splatnosti', listKey: 'overdue', includeCreated: true },
};

let revertArm = null;

export const formatDiff = (diff) => {
  const n = Number(diff) || 0;
  if (n < 0) return `−${formatCzk(-n)}`;
  if (n > 0) return `+${formatCzk(n)}`;
  return formatCzk(0);
};

const sectionItems = (key) => adminState.payments.overview?.[PERSON_SECTIONS[key].listKey] || [];

function renderPersonSection(key) {
  const def = PERSON_SECTIONS[key];
  // Server posílá jen sekce a údaje, na které má správce právo.
  if (key === 'overdue' && !adminState.payments.overview.overdue) return '';
  const canEmail = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  const showMail = canEmail && Boolean(adminState.payments.overview.templateKeys);
  const items = sectionItems(key);
  const rows = items.map((it) => {
    const mailed = it.mailEligible === false;
    const lastMail = formatCzDate(it.lastMailAt);
    const mailText = mailed ? `e-mail odeslán${lastMail ? ` ${lastMail}` : ''}` : (lastMail || '–');
    return `
    <tr${mailed ? ' class="pay-row-muted"' : ''}>
      <td>${escapeHtml(it.name)} <span class="pay-muted">(#${escapeHtml(it.seqId ?? it.id)})</span></td>
      <td class="pay-num">${escapeHtml(formatCzk(it.price))}</td>
      <td class="pay-num">${escapeHtml(formatCzk(it.paid))}</td>
      <td class="pay-num">${escapeHtml(formatDiff(it.diff))}</td>
      ${showMail ? `<td>${escapeHtml(mailText)}</td>` : ''}
      ${def.includeCreated ? `<td>${escapeHtml(formatCzDate(it.createdAt))}</td>` : ''}
    </tr>`;
  }).join('');
  const head = `<th>Jméno</th><th>Cena</th><th>Zaplaceno</th><th>Rozdíl</th>${showMail ? '<th>Poslední e-mail</th>' : ''}${def.includeCreated ? '<th>Registrace</th>' : ''}`;
  const cols = 4 + (showMail ? 1 : 0) + (def.includeCreated ? 1 : 0);
  const actions = items.length ? `
    <div class="pay-actions">
      <button class="win-btn" type="button" data-pay-action="copy" data-section="${key}">📋 Kopírovat</button>
      <button class="win-btn" type="button" data-pay-action="mark" data-section="${key}">☑ Označit všechny</button>
      ${showMail ? `<button class="win-btn" type="button" data-pay-action="mail" data-section="${key}">✉ Do Pošty</button>` : ''}
    </div>` : '';
  return `
    <fieldset class="win-fieldset pay-section" data-section-box="${key}">
      <legend class="win-legend">${escapeHtml(def.title)} (${items.length})</legend>
      ${actions}
      <div class="win-table-container pay-table-box">
        <table class="win-table"><thead><tr>${head}</tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols}" class="pay-empty">Žádné položky.</td></tr>`}</tbody></table>
      </div>
    </fieldset>`;
}

const UNMATCHED_STATES = { unmatched: 'nespárováno', duplicate: 'možná dvojí platba', deleted: 'přiřazeno smazané registraci' };

function unmatchedState(p) {
  if (isCountablePayment(p) || p.state === 'deleted') return UNMATCHED_STATES[p.state] || p.state;
  return normalizeCurrency(p.currency) !== 'CZK' ? 'jiná měna' : 'záporná nebo nulová částka';
}

function renderUnmatched(list) {
  const rows = list.map((p) => `
    <tr>
      <td>${escapeHtml(formatCzDate(p.bookingDate))}</td>
      <td class="pay-wrap">${escapeHtml(p.text)}</td>
      <td class="pay-num">${escapeHtml(formatMoney(p.amount, p.currency))}</td>
      <td class="pay-wrap">${p.countedIn ? `započteno v jiném ročníku <span class="badge-tag">${escapeHtml(p.countedIn)}</span>` : escapeHtml(unmatchedState(p))}</td>
      <td class="pay-wrap">${escapeHtml((p.candidates || []).map((c) => c.name).join(', '))}</td>
      <td class="pay-nowrap">
        ${p.countedIn || !isCountablePayment(p) ? '' : `<button class="win-btn" type="button" data-pay-action="assign" data-id="${escapeHtml(p.id)}">Přiřadit…</button>`}
        ${p.isPartlyAssigned ? '' : `<button class="win-btn" type="button" data-pay-action="ignore" data-id="${escapeHtml(p.id)}">Nepatří k MC</button>`}
      </td>
    </tr>`).join('');
  return `
    <fieldset class="win-fieldset pay-section">
      <legend class="win-legend">Nespárované platby (${list.length})</legend>
      <div class="win-table-container pay-table-box">
        <table class="win-table"><thead><tr><th>Datum</th><th>Text z výpisu</th><th>Částka</th><th>Stav</th><th>Návrhy</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="pay-empty">Žádné nespárované platby.</td></tr>'}</tbody></table>
      </div>
    </fieldset>`;
}

function renderManualWarnings(list) {
  const rows = list.map((w) => `
    <tr>
      <td>${escapeHtml(w.name)} <span class="pay-muted">(#${escapeHtml(w.seqId ?? w.id)})</span></td>
      <td class="pay-num">${escapeHtml(formatCzk(w.price))}</td>
      <td class="pay-num">${escapeHtml(formatCzk(w.paid))}</td>
      <td>${escapeHtml(w.status)}</td>
      <td>${escapeHtml(w.computedStatus)}</td>
    </tr>`).join('');
  return `
    <fieldset class="win-fieldset pay-section">
      <legend class="win-legend">Upozornění u ručně nastavených stavů (${list.length})</legend>
      <div class="win-table-container pay-table-box">
        <table class="win-table"><thead><tr><th>Jméno</th><th>Cena</th><th>Zaplaceno</th><th>Ruční stav</th><th>Podle plateb</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="pay-empty">Žádná upozornění.</td></tr>'}</tbody></table>
      </div>
    </fieldset>`;
}

function renderImports(list) {
  const rows = list.map((i) => `
    <tr>
      <td>${escapeHtml(i.id)}</td>
      <td class="pay-wrap">${escapeHtml(i.fileName)}</td>
      <td>${escapeHtml(formatCzDate(i.statementDate))}</td>
      <td class="pay-num">${escapeHtml(i.rowCount)}${i.missingRows ? ` <span class="badge-tag">chybí ${escapeHtml(i.missingRows)}</span>` : ''}</td>
      <td>${escapeHtml(i.createdAt || '')}</td>
      <td>${escapeHtml(i.actor || '')}</td>
      <td>${i.revertedAt
        ? '<span class="pay-muted">vráceno</span>'
        : `<button class="win-btn" type="button" data-pay-action="revert" data-id="${escapeHtml(i.id)}">↩ Vrátit import</button>`}</td>
    </tr>`).join('');
  return `
    <fieldset class="win-fieldset pay-section">
      <legend class="win-legend">Historie importů (${list.length})</legend>
      <div class="win-table-container pay-table-box">
        <table class="win-table"><thead><tr><th>#</th><th>Soubor</th><th>Výpis k</th><th>Řádků</th><th>Nahráno</th><th>Kým</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="pay-empty">Zatím žádný import.</td></tr>'}</tbody></table>
      </div>
    </fieldset>`;
}

/** Renders every overview section into #payOverview. */
export function renderOverviewSections() {
  const box = document.getElementById('payOverview');
  const ov = adminState.payments.overview;
  if (!box || !ov) return;
  box.innerHTML = [
    renderPersonSection('underpaid'),
    renderPersonSection('overpaid'),
    renderPersonSection('overdue'),
    renderUnmatched(ov.unmatched || []),
    renderManualWarnings(ov.manualWarnings || []),
    renderImports(ov.imports || []),
  ].join('');
}

function asOfLabel() {
  return formatCzDate(adminState.payments.overview?.asOf) || 'neznámého data';
}

/** Selects only items that may still receive the section e-mail; returns counts for toasts. */
function selectSection(key) {
  const all = sectionItems(key);
  const eligible = all.filter((it) => it.mailEligible !== false);
  adminState.selectedRegistrationIds.clear();
  eligible.forEach((it) => adminState.selectedRegistrationIds.add(it.id));
  updateManualSelectionUI();
  return { selected: eligible.length, skipped: all.length - eligible.length };
}

async function mailSection(key) {
  if (!adminState.currentUser?.permissions?.canEmail && !adminState.currentUser?.permissions?.superadmin) return;
  const { selected } = selectSection(key);
  if (!selected) {
    showActionToast('Žádný účastník nemá e-mail k odeslání (všichni ho dostali nedávno).', 'error');
    return;
  }
  await openMailForSelected();
  const found = await preselectEmailTemplateByKey(adminState.payments.overview?.templateKeys?.[key]);
  if (!found) showActionToast('Šablona nenalezena, vyberte ji ručně', 'error');
}

async function copySection(key) {
  const def = PERSON_SECTIONS[key];
  const items = sectionItems(key);
  const text = formatClipboardReport({ title: def.reportTitle, asOfLabel: asOfLabel(), items, includeCreated: def.includeCreated });
  try {
    await navigator.clipboard.writeText(text);
    showActionToast(`Zkopírováno (${items.length})`, 'success');
  } catch {
    showActionToast('Kopírování do schránky se nezdařilo.', 'error');
  }
}

async function paymentCall(path, body) {
  const res = await apiFetch(`/api/admin/payments/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Operace se nezdařila.');
  return data;
}

function warningSuffix(data) {
  const n = Array.isArray(data?.warnings) ? data.warnings.length : 0;
  return n ? ` (${n} upozornění u ručních stavů)` : '';
}

async function assignUnmatched(id, reload) {
  const p = (adminState.payments.overview?.unmatched || []).find((u) => String(u.id) === String(id));
  if (!p) return;
  const allocations = await openPaymentAssignModal({
    text: p.text, amount: p.amount, candidates: p.candidates, formId: p.formId || Number(adminState.currentFormId) || null,
  });
  if (!allocations) return;
  const data = await paymentCall(`${encodeURIComponent(id)}/assign`, { allocations });
  showActionToast(`Platba přiřazena${warningSuffix(data)}`, 'success');
  await reload();
}

async function revertImport(btn, reload) {
  const id = btn.dataset.id;
  if (!revertArm || revertArm.id !== id) {
    if (revertArm) revertArm.reset();
    const original = btn.textContent;
    const timer = setTimeout(() => revertArm?.reset(), REVERT_CONFIRM_MS);
    revertArm = {
      id,
      reset: () => {
        clearTimeout(timer);
        btn.textContent = original;
        revertArm = null;
      },
    };
    btn.textContent = 'Opravdu vrátit?';
    return;
  }
  revertArm.reset();
  const data = await paymentCall(`imports/${encodeURIComponent(id)}/revert`, {});
  showActionToast(`Import vrácen${warningSuffix(data)}`, 'success');
  await reload();
}

/** Single click handler for the overview sections (delegated from #payOverview). */
export async function handleOverviewClick(event, reload) {
  const btn = event.target.closest('button[data-pay-action]');
  if (!btn) return;
  const action = btn.dataset.payAction;
  const key = btn.dataset.section;
  try {
    if (action === 'ignore') btn.disabled = true;
    if (action === 'copy') await copySection(key);
    else if (action === 'mark') {
      const { selected, skipped } = selectSection(key);
      const note = skipped ? ` (${skipped} už e-mail dostali nedávno a vynechali se)` : '';
      showActionToast(`Označeno ${selected}${note}`, 'success');
    } else if (action === 'mail') await mailSection(key);
    else if (action === 'assign') await assignUnmatched(btn.dataset.id, reload);
    else if (action === 'ignore') {
      const data = await paymentCall(`${encodeURIComponent(btn.dataset.id)}/ignore`, {});
      showActionToast(`Platba označena jako nepatřící k MC${warningSuffix(data)}`, 'success');
      await reload();
    } else if (action === 'revert') await revertImport(btn, reload);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (action === 'ignore') btn.disabled = false;
  }
}
