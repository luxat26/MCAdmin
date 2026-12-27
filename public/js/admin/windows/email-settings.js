// =============================================================================
//  Win98 Admin Module: Nastavení pošty (SMTP, banka, ceny, režim simulace)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import { loadSendMethodForm, collectSendMethodSettings, typedSecret } from './mail-channels.js';

/** Sdílená konfigurace pošty načtená z `/api/admin/email/config` (plní `email.js`). */
export const emailSettingsState = { config: null };

export function updateEmailSimulationBadge() {
  const badge = document.getElementById('emailSimulationBadge');
  if (!badge) return;
  const isSim = !!emailSettingsState.config?.simulationMode;
  badge.style.display = isSim ? 'inline-block' : 'none';
  badge.textContent = '🧪 SIMULACE AKTIVNÍ (E-maily se fyzicky neodesílají)';
}

const PASS_MASK = '••••••••••••••••';
/** Uložené heslo právě zobrazené v poli; prázdné = v poli je maska nebo text uživatele. */
let revealedPassword = '';
/** Pořadí načítání hesla; opožděná odpověď po novém načtení formuláře už do pole nesmí. */
let revealRequest = 0;

/** Heslo z pole: zobrazené uložené heslo beze změny, jinak text uživatele bez masky. */
function passwordInField() {
  const value = document.getElementById('cfgSmtpPass')?.value ?? '';
  return revealedPassword && value === revealedPassword ? value : typedSecret(value);
}

/** Cena z pole: prázdné = výchozí, `0` je platná cena (zápornou odmítne server). */
function readAmount(id, fallback) {
  const raw = document.getElementById(id)?.value ?? '';
  return String(raw).trim() === '' ? fallback : Number(raw);
}

/** Uložené heslo ze serveru (smí jen superadmin). */
async function fetchStoredPassword() {
  const res = await apiFetch('/api/admin/email/reveal-pass');
  if (!res.ok) throw new Error('Heslo se nepodařilo načíst.');
  return (await res.json()).smtpPass || '';
}

export function loadEmailSettingsForm() {
  if (!emailSettingsState.config) return;
  const f = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  };
  f('cfgSmtpHost', emailSettingsState.config.smtpHost);
  f('cfgSmtpPort', emailSettingsState.config.smtpPort);
  f('cfgSmtpUser', emailSettingsState.config.smtpUser);

  // Bezpečné zobrazení: pokud je heslo uloženo, zobrazíme zástupný znak
  const hasPass = Boolean(emailSettingsState.config.smtpPass || emailSettingsState.config.hasSmtpPass);
  if (hasPass) {
    f('cfgSmtpPass', PASS_MASK);
  } else {
    f('cfgSmtpPass', '');
  }

  // Reset stavu zobrazení hesla
  revealRequest += 1;
  revealedPassword = '';
  const btn = document.getElementById('btnToggleSmtpPass');
  if (btn) btn.textContent = '👁️ Zobrazit';
  const passInput = document.getElementById('cfgSmtpPass');
  if (passInput) passInput.type = 'password';

  f('cfgSenderName', emailSettingsState.config.senderName);
  f('cfgSenderEmail', emailSettingsState.config.senderEmail);
  f('cfgBankAccount', emailSettingsState.config.bankAccount);
  f('cfgDefaultAmount', emailSettingsState.config.defaultAmount);
  f('cfgCurrency', emailSettingsState.config.bankCurrency || 'CZK');

  const prices = emailSettingsState.config.ticketPricing || {};
  f('cfgPriceStandard', prices.Standard ?? 800);
  f('cfgPriceStudent', prices.Student ?? 500);
  f('cfgPriceVip', prices.VIP ?? 1500);

  const isSuper = Boolean(adminState.currentUser?.permissions?.superadmin);
  const autoConf = document.getElementById('cfgAutoConfirm');
  if (autoConf) {
    autoConf.checked = emailSettingsState.config.autoConfirmEnabled !== false;
    autoConf.disabled = !isSuper;
  }

  const simMode = document.getElementById('cfgSimulationMode');
  if (simMode) {
    simMode.checked = !!emailSettingsState.config.simulationMode;
    simMode.disabled = !isSuper;
  }

  // Spojení smí ověřit jen superadmin (server ostatním vrací 403).
  const testBtn = document.getElementById('btnTestSmtp');
  if (testBtn) testBtn.style.display = isSuper ? '' : 'none';

  loadSendMethodForm(emailSettingsState.config);
}

export async function toggleSmtpPasswordVisibility() {
  const passInput = document.getElementById('cfgSmtpPass');
  const btn = document.getElementById('btnToggleSmtpPass');
  if (!passInput) return;

  if (passInput.type === 'text') {
    if (revealedPassword && passInput.value === revealedPassword) passInput.value = PASS_MASK;
    revealedPassword = '';
    passInput.type = 'password';
    if (btn) btn.textContent = '👁️ Zobrazit';
    return;
  }

  // Uložené heslo načíst jen do nedotčeného pole; napsaný text se nikdy nepřepíše.
  if (!typedSecret(passInput.value)) {
    const before = passInput.value;
    const request = ++revealRequest;
    try {
      const stored = await fetchStoredPassword();
      if (request !== revealRequest) return;
      if (stored && passInput.value === before) {
        revealedPassword = stored;
        passInput.value = stored;
      }
    } catch {
      if (request !== revealRequest) return;
      showActionToast('Heslo se nepodařilo načíst.', 'error');
      return;
    }
  }
  passInput.type = 'text';
  if (btn) btn.textContent = '🙈 Skrýt';
}

export async function copySmtpPassword() {
  let passToCopy = passwordInField();
  if (!passToCopy) {
    try {
      passToCopy = await fetchStoredPassword();
    } catch {
      showActionToast('Heslo se nepodařilo načíst.', 'error');
      return;
    }
  }
  if (!passToCopy) {
    showActionToast('Žádné heslo není v paměti uloženo', 'warning');
    return;
  }
  try {
    await navigator.clipboard.writeText(passToCopy);
    showActionToast('📋 Heslo aplikace zkopírováno do schránky');
  } catch {
    showActionToast('Kopírování hesla do schránky se nezdařilo.', 'error');
  }
}

export async function saveEmailSettingsForm(e) {
  if (e) e.preventDefault();
  const form = document.getElementById('emailConfigForm');
  const saveBtn = document.querySelector('#emailConfigForm button[type="submit"]');
  if (saveBtn?.disabled) return;
  const isSuper = Boolean(adminState.currentUser?.permissions?.superadmin);
  const body = {
    senderName: document.getElementById('cfgSenderName')?.value.trim(),
    senderEmail: document.getElementById('cfgSenderEmail')?.value.trim(),
    bankAccount: document.getElementById('cfgBankAccount')?.value.trim(),
    defaultAmount: readAmount('cfgDefaultAmount', 800),
    ticketPricing: {
      Standard: readAmount('cfgPriceStandard', 800),
      Student: readAmount('cfgPriceStudent', 500),
      VIP: readAmount('cfgPriceVip', 1500)
    },
    ...(isSuper ? {
      smtpHost: document.getElementById('cfgSmtpHost')?.value.trim(),
      smtpPort: Number(document.getElementById('cfgSmtpPort')?.value) || 465,
      smtpUser: document.getElementById('cfgSmtpUser')?.value.trim(),
      // Jen zobrazené uložené heslo se neposílá, server si nechá svoje.
      smtpPass: passwordInField() === revealedPassword ? '' : passwordInField(),
      autoConfirmEnabled: document.getElementById('cfgAutoConfirm')?.checked ?? true,
      simulationMode: document.getElementById('cfgSimulationMode')?.checked ?? true,
      ...collectSendMethodSettings()
    } : {})
  };

  // Po uložení se formulář načte znovu, proto se během ukládání nedá psát.
  if (saveBtn) saveBtn.disabled = true;
  if (form) form.inert = true;
  try {
    const res = await apiFetch('/api/admin/email/config', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání nastavení pošty');

    emailSettingsState.config = data.config || {};
    updateEmailSimulationBadge();
    loadEmailSettingsForm();
    showActionToast('Nastavení pošty bylo trvale uloženo (.env i databáze)');
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (form) form.inert = false;
  }
}

export function setSmtpPreset(provider) {
  const hostEl = document.getElementById('cfgSmtpHost');
  const portEl = document.getElementById('cfgSmtpPort');
  const userEl = document.getElementById('cfgSmtpUser');

  if (provider === 'seznam') {
    if (hostEl) hostEl.value = 'smtp.seznam.cz';
    if (portEl) portEl.value = 465;
    if (userEl && !userEl.value) userEl.placeholder = 'vas-ucet@seznam.cz';
    showActionToast('Předvolba Seznam.cz nastavena (smtp.seznam.cz:465)');
  } else if (provider === 'gmail') {
    if (hostEl) hostEl.value = 'smtp.gmail.com';
    if (portEl) portEl.value = 465;
    if (userEl && !userEl.value) userEl.placeholder = 'vas-ucet@gmail.com';
    showActionToast('Předvolba Gmail nastavena (smtp.gmail.com:465)');
  } else {
    if (hostEl) hostEl.value = '';
    if (portEl) portEl.value = 465;
  }
}

export async function testSmtpConnection() {
  const statusEl = document.getElementById('smtpTestStatus');
  if (statusEl) {
    statusEl.innerHTML = '<span style="color:#666;">⏳ Testuji spojení se serverem...</span>';
  }

  const host = document.getElementById('cfgSmtpHost')?.value.trim();
  const port = document.getElementById('cfgSmtpPort')?.value.trim();
  const user = document.getElementById('cfgSmtpUser')?.value.trim();
  const pass = passwordInField();
  const simulationMode = document.getElementById('cfgSimulationMode')?.checked;

  try {
    const res = await apiFetch('/api/admin/email/verify-smtp', {
      method: 'POST',
      body: JSON.stringify({
        smtpHost: host,
        smtpPort: port,
        smtpUser: user,
        smtpPass: pass,
        simulationMode,
        sendMethod: 'smtp'
      })
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      if (statusEl) {
        statusEl.innerHTML = data.simulated
          ? '<span style="color:#b56500;">⚠️ Režim simulace (připraven pro bezpečný vývoj)</span>'
          : `<span style="color:#007500;">✔ Spojení se SMTP (${escapeHtml(data.host)}) je funkční!${data.remainingQuota != null ? ` Dnes zbývá ${escapeHtml(String(data.remainingQuota))} e-mailů.` : ''}</span>`
      }
      showActionToast('Test SMTP proběhl v pořádku');
    } else {
      throw new Error(data.error || 'Chyba ověření SMTP');
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:#b00;">❌ Chyba: ${escapeHtml(err.message)}</span>`;
    }
    showActionToast('Chyba spojení SMTP: ' + err.message, 'error');
  }
}

if (typeof window !== 'undefined') {
  window.loadEmailSettingsForm = loadEmailSettingsForm;
  window.toggleSmtpPasswordVisibility = toggleSmtpPasswordVisibility;
  window.copySmtpPassword = copySmtpPassword;
  window.saveEmailSettingsForm = saveEmailSettingsForm;
  window.setSmtpPreset = setSmtpPreset;
  window.testSmtpConnection = testSmtpConnection;
}
