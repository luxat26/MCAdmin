// =============================================================================
//  Win98 Admin Module: Pošta → Nastavení – způsob odesílání a schránky Apps Script
//  (Lektoři – formuláře · Účastníci – formuláře · Komunikace – hromadné).
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';

const CHANNELS = [
  { key: 'lecturers', title: '🎤 Lektoři – formuláře', what: 'potvrzení podkladů, nový odkaz, upomínka' },
  { key: 'forms', title: '📝 Účastníci – formuláře', what: 'potvrzení registrace' },
  { key: 'team', title: '📢 Komunikace – hromadné', what: 'rozesílky, testovací e-mail' },
];
const TITLE = Object.fromEntries(CHANNELS.map((c) => [c.key, c.title]));
const SECRET_MASK = '••••••••';

/** Heslo napsané uživatelem bez masky na začátku a konci; prázdné = pole je nedotčené (platí uložené heslo). */
export const typedSecret = (value) => String(value ?? '').replace(/^•+|•+$/g, '');

/** Účty relayů zjištěné ověřením: { [channel]: { user, remainingQuota } | { error } }. */
const accounts = {};
let cfgRef = null;

const el = (id) => document.getElementById(id);
const isSuperadmin = () => Boolean(adminState.currentUser?.permissions?.superadmin);
const methodValue = () => document.querySelector('input[name="cfgSendMethod"]:checked')?.value || 'relay';

function accountHtml(key) {
  const acc = accounts[key];
  if (acc?.error) return `<span style="color:#b00;">❌ ${escapeHtml(acc.error)}</span>`;
  if (acc?.simulated) return '🧪 simulace';
  if (!acc?.user) return '<span style="color:#666;">neověřeno</span>';
  const quota = acc.remainingQuota != null ? ` <span class="badge-tag">dnes zbývá ${escapeHtml(String(acc.remainingQuota))}</span>` : '';
  return `<b>${escapeHtml(acc.user)}</b>${quota}`;
}

function fromHtml(key) {
  const ch = cfgRef?.mailChannels?.[key] || {};
  if (ch.configured) return accountHtml(key);
  if (ch.via) return `nenastaveno → posílá ${TITLE[ch.via]}: ${accountHtml(ch.via)}`;
  return '<span style="color:#b00;">nenastaveno</span>';
}

const replyPlaceholder = (key) => cfgRef?.mailChannels?.[key]?.replyTo || accounts[key]?.user || 'účet, ze kterého se posílá';

/** Vykreslí karty schránek z konfigurace (bez hesel; heslo jen jako „uloženo“). */
export function renderRelayChannels(cfg) {
  cfgRef = cfg;
  const box = el('relayChannelsBox');
  if (!box || !cfg) return;
  box.innerHTML = CHANNELS.map(({ key, title, what }) => {
    const ch = cfg.mailChannels?.[key] || {};
    // Výchozí adresa jen jako nápověda, ať se neuloží natrvalo.
    const shownReply = ch.replyToSet ? ch.replyTo || '' : '';
    const shownName = ch.fromNameSet ? ch.fromName || '' : '';
    return `<div class="mail-channel-card" data-channel="${key}">
      <b>${title}</b>
      <div>Posílá: ${what}</div>
      <div>Odesílá z: <span id="relayFrom-${key}">${fromHtml(key)}</span></div>
      <label>Jméno odesílatele:
        <input type="text" id="relayFromName-${key}" class="win-input" maxlength="100" value="${escapeHtml(shownName)}" placeholder="${escapeHtml(cfg.senderName || 'MC 2026')}">
      </label>
      <label>Odpovědi jdou na:
        <input type="email" id="relayReplyTo-${key}" class="win-input" value="${escapeHtml(shownReply)}" placeholder="${escapeHtml(replyPlaceholder(key))}">
      </label>
      <label>URL webové aplikace${ch.fromEnv ? ' <span class="badge-tag">z Railway</span>' : ''}:
        <input type="url" id="relayUrl-${key}" class="win-input" value="${escapeHtml(ch.fromEnv ? '' : ch.url || '')}" placeholder="${escapeHtml(ch.url || 'https://script.google.com/macros/s/…/exec')}">
      </label>
      <label>Heslo relaye:
        <input type="password" id="relaySecret-${key}" class="win-input" autocomplete="new-password" value="${ch.hasSecret && !ch.fromEnv ? SECRET_MASK : ''}" placeholder="${ch.hasSecret ? 'uloženo' : ''}">
      </label>
      ${isSuperadmin() ? `<div><button type="button" class="win-btn" data-verify-relay="${key}">🔌 Ověřit</button></div>` : ''}
    </div>`;
  }).join('');
}

/**
 * Přepne viditelnost světů Apps Script × SMTP podle zvoleného způsobu odesílání; schránky a údaje
 * SMTP jen superadminovi. Skryté pole je i vypnuté, jinak by jeho kontrola v prohlížeči tiše blokovala uložení.
 */
export function applySendMethod(method = methodValue()) {
  const relayWorld = el('relayWorld');
  const smtpWorld = el('smtpWorld');
  const accountBox = el('smtpAccountBox');
  const show = (box, visible, display = '') => {
    if (!box) return;
    box.style.display = visible ? display : 'none';
    box.disabled = !visible;
  };
  show(relayWorld, method === 'relay' && isSuperadmin());
  show(smtpWorld, method === 'smtp');
  show(accountBox, isSuperadmin(), 'contents');
}

/** Jednou za načtení stránky ověří relaye (nic neodesílá); server to dovolí jen superadminovi. */
function verifyRelaysOnce(method) {
  if (method !== 'relay' || !isSuperadmin() || verifyRelaysOnce.done) return;
  verifyRelaysOnce.done = true;
  verifyAllRelays();
}

/** Naplní přepínač (měnit ho smí jen superadmin) a schránky. */
export function loadSendMethodForm(cfg) {
  const method = cfg?.sendMethod === 'smtp' ? 'smtp' : 'relay';
  document.querySelectorAll('input[name="cfgSendMethod"]').forEach((r) => { r.checked = r.value === method; r.disabled = !isSuperadmin(); });
  applySendMethod(method);
  renderRelayChannels(cfg);
  verifyRelaysOnce(method);
}

/** Údaje do POST /email/config: způsob odesílání a schránky (maskované heslo server ponechá). */
export function collectSendMethodSettings() {
  if (!el('relayChannelsBox')) return {};
  const relays = {};
  for (const { key } of CHANNELS) {
    relays[key] = {
      url: el(`relayUrl-${key}`)?.value.trim() ?? '',
      secret: typedSecret(el(`relaySecret-${key}`)?.value),
      // Prázdné pole bez uložené volby = výchozí chování (nic neukládat).
      replyTo: el(`relayReplyTo-${key}`)?.value.trim() || (cfgRef?.mailChannels?.[key]?.replyToSet ? '' : undefined),
      fromName: el(`relayFromName-${key}`)?.value.trim() ?? '',
    };
  }
  return { sendMethod: methodValue(), relays };
}

async function verifyAllRelays() {
  try {
    const res = await apiFetch('/api/admin/email/verify-smtp', { method: 'POST', body: JSON.stringify({ sendMethod: 'relay' }) });
    const data = await res.json();
    if (!res.ok || !data.ok) return;
    for (const { key } of CHANNELS) {
      if (data.simulated) accounts[key] = { simulated: true };
      else if (data.channels?.[key]) accounts[key] = data.channels[key];
    }
    // Jen účty, celé karty ne: uživatel už do nich mohl psát.
    for (const { key } of CHANNELS) {
      const fromEl = el(`relayFrom-${key}`);
      if (fromEl) fromEl.innerHTML = fromHtml(key);
      const replyEl = el(`relayReplyTo-${key}`);
      if (replyEl) replyEl.placeholder = replyPlaceholder(key);
    }
  } catch { /* zůstane „neověřeno“, ověřit jde tlačítkem */ }
}

async function verifyOneRelay(key) {
  const fromEl = el(`relayFrom-${key}`);
  if (fromEl) fromEl.textContent = '⏳ ověřuji…';
  try {
    const res = await apiFetch('/api/admin/email/verify-relay', {
      method: 'POST',
      body: JSON.stringify({ channel: key, url: el(`relayUrl-${key}`)?.value.trim(), secret: typedSecret(el(`relaySecret-${key}`)?.value) }),
    });
    const data = await res.json();
    accounts[key] = res.ok && data.ok ? data : { error: data.error || 'Ověření selhalo' };
  } catch (err) {
    accounts[key] = { error: err.message };
  }
  // Uložení nastavení mohlo karty mezitím vykreslit znovu.
  const shownEl = el(`relayFrom-${key}`);
  if (shownEl) shownEl.innerHTML = accountHtml(key);
  showActionToast(accounts[key].error ? `Ověření selhalo: ${accounts[key].error}` : 'Spojení je funkční', accounts[key].error ? 'error' : undefined);
}

if (typeof document !== 'undefined') {
  document.addEventListener('change', (e) => {
    if (e.target?.name !== 'cfgSendMethod') return;
    applySendMethod(e.target.value);
    verifyRelaysOnce(e.target.value);
  });
  document.addEventListener('click', (e) => {
    const key = e.target?.closest?.('[data-verify-relay]')?.dataset.verifyRelay;
    if (key) verifyOneRelay(key);
  });
}
