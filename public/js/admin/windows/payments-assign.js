// =============================================================================
//  Win98 Admin Module: Platby – dialog „Přiřadit platbu“ (výběr registrací a rozdělení částky)
// =============================================================================

import { apiFetch, escapeHtml, openModal, closeModal } from '../core/index.js';
import { formatCzk, splitAmount } from '/js/shared/payment-matching.js';

const MODAL_ID = 'paymentAssignModalBackdrop';
const SEARCH_DEBOUNCE_MS = 250;

const ctx = {
  amount: 0,
  formId: null,
  candidates: [],
  results: [],
  selected: new Map(),
  amounts: new Map(),
  resolve: null,
  timer: null,
  wired: false,
};

const el = (id) => document.getElementById(id);

function finish(value) {
  const resolve = ctx.resolve;
  ctx.resolve = null;
  clearTimeout(ctx.timer);
  closeModal(MODAL_ID);
  if (resolve) resolve(value);
}

function toNumber(raw) {
  return Number(String(raw ?? '').replace(/\s/g, '').replace(',', '.'));
}

function remainingOf(reg) {
  return Math.max(0, (Number(reg.price) || 0) - (Number(reg.paid) || 0));
}

function renderList() {
  const box = el('payAssignList');
  if (!box) return;
  const seen = new Set();
  const rows = [];
  for (const c of ctx.candidates) {
    if (!seen.has(c.id)) { seen.add(c.id); rows.push({ ...c, candidate: true }); }
  }
  for (const r of ctx.results) {
    if (!seen.has(r.id)) { seen.add(r.id); rows.push({ ...r, candidate: false }); }
  }
  if (rows.length === 0) {
    box.innerHTML = '<div class="pay-empty">Nic nenalezeno.</div>';
    return;
  }
  const body = rows.map((r) => `
    <tr>
      <td><input type="checkbox" data-reg-id="${escapeHtml(r.id)}" ${ctx.selected.has(r.id) ? 'checked' : ''} aria-label="Vybrat"></td>
      <td>${escapeHtml(r.name)}${r.candidate ? ' <span class="badge-tag">návrh</span>' : ''}</td>
      <td class="pay-num">${escapeHtml(formatCzk(r.price))}</td>
      <td class="pay-num">${escapeHtml(formatCzk(r.paid))}</td>
      <td>${escapeHtml(r.status || '')}</td>
    </tr>`).join('');
  box.innerHTML = `<table class="win-table"><thead><tr><th></th><th>Jméno</th><th>Cena</th><th>Zaplaceno</th><th>Stav</th></tr></thead><tbody>${body}</tbody></table>`;
  box._rows = rows;
}

function renderAmounts() {
  const box = el('payAssignAmounts');
  if (!box) return;
  const regs = [...ctx.selected.values()];
  if (regs.length === 0) {
    box.innerHTML = '';
    return;
  }
  const known = regs.filter((r) => ctx.amounts.has(r.id));
  const fresh = regs.filter((r) => !ctx.amounts.has(r.id));
  const reserved = known.reduce((sum, r) => sum + toNumber(ctx.amounts.get(r.id)), 0);
  const parts = splitAmount(Math.max(0, ctx.amount - reserved), fresh.map(remainingOf));
  fresh.forEach((r, i) => ctx.amounts.set(r.id, String(Math.round(parts[i] * 100) / 100)));
  box.innerHTML = `<div style="font-weight:bold; margin-bottom:4px;">Rozdělení částky ${escapeHtml(formatCzk(ctx.amount))}:</div>` + regs.map((r) => `
    <div class="pay-amount-row">
      <span class="pay-amount-name">${escapeHtml(r.name)}</span>
      <input type="text" class="win-input pay-amount-input" data-amount-for="${escapeHtml(r.id)}" value="${escapeHtml(ctx.amounts.get(r.id))}" inputmode="decimal"> Kč
    </div>`).join('');
}

function showError(text) {
  const box = el('payAssignError');
  if (box) box.textContent = text || '';
}

async function runSearch(query) {
  const q = String(query || '').trim();
  if (!q) {
    ctx.results = [];
    renderList();
    return;
  }
  const params = new URLSearchParams({ q });
  if (ctx.formId && ctx.formId !== 'all') params.set('formId', String(ctx.formId));
  try {
    const res = await apiFetch(`/api/admin/payments/registrations?${params}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Hledání se nezdařilo.');
    ctx.results = Array.isArray(data.registrations) ? data.registrations : [];
    showError('');
  } catch (err) {
    ctx.results = [];
    showError(err.message);
  }
  renderList();
}

function onToggle(input) {
  const id = Number(input.dataset.regId);
  if (input.checked) {
    const row = (el('payAssignList')._rows || []).find((r) => r.id === id);
    if (row) ctx.selected.set(id, row);
  } else {
    ctx.selected.delete(id);
  }
  showError('');
  renderAmounts();
}

function submit() {
  const regs = [...ctx.selected.values()];
  if (regs.length === 0) return showError('Vyberte alespoň jednu registraci.');
  const allocations = [];
  for (const r of regs) {
    const input = document.querySelector(`#payAssignAmounts [data-amount-for="${r.id}"]`);
    const amount = toNumber(input ? input.value : ctx.amounts.get(r.id));
    if (!Number.isFinite(amount) || amount <= 0) return showError(`Částka u „${r.name}“ musí být kladné číslo.`);
    allocations.push({ registrationId: r.id, amount: Math.round(amount * 100) / 100, name: r.name });
  }
  const sum = allocations.reduce((s, a) => s + a.amount, 0);
  if (Math.abs(sum - ctx.amount) > 0.01) {
    return showError(`Součet částek (${formatCzk(sum)}) musí odpovídat částce platby (${formatCzk(ctx.amount)}).`);
  }
  return finish(allocations);
}

function wire() {
  if (ctx.wired) return;
  ctx.wired = true;
  el('payAssignCloseBtn')?.addEventListener('click', () => finish(null));
  el('payAssignCancelBtn')?.addEventListener('click', () => finish(null));
  el('payAssignSubmitBtn')?.addEventListener('click', submit);
  el('payAssignSearch')?.addEventListener('input', (e) => {
    clearTimeout(ctx.timer);
    const value = e.target.value;
    ctx.timer = setTimeout(() => runSearch(value), SEARCH_DEBOUNCE_MS);
  });
  el('payAssignList')?.addEventListener('change', (e) => {
    if (e.target.matches('input[data-reg-id]')) onToggle(e.target);
  });
}

/**
 * Opens the assign dialog.
 * @param {{ text: string, amount: number, formId?: number|null, candidates?: Array<{id:number,name:string,price:number|null,paid:number}> }} payment
 * @returns {Promise<Array<{registrationId:number, amount:number}>|null>} allocations, or null when cancelled
 */
export function openPaymentAssignModal({ text, amount, candidates = [], formId = null }) {
  wire();
  if (ctx.resolve) ctx.resolve(null);
  ctx.amount = Number(amount) || 0;
  ctx.formId = formId;
  ctx.candidates = Array.isArray(candidates) ? candidates : [];
  ctx.results = [];
  ctx.selected = new Map();
  ctx.amounts = new Map();
  const info = el('payAssignInfo');
  if (info) info.innerHTML = `<b>${escapeHtml(text || '')}</b><br>Částka: <b>${escapeHtml(formatCzk(ctx.amount))}</b>`;
  const search = el('payAssignSearch');
  if (search) search.value = '';
  showError('');
  renderList();
  renderAmounts();
  openModal(MODAL_ID);
  return new Promise((resolve) => {
    ctx.resolve = resolve;
  });
}
