// =============================================================================
//  Win98 Admin Module: Nastavení pošty (SMTP, banka, ceny, režim simulace)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast } from '../core/index.js';

/** Sdílená konfigurace pošty načtená z `/api/admin/email/config` (plní `email.js`). */
export const emailSettingsState = { config: null };

export function updateEmailSimulationBadge() {
  const badge = document.getElementById('emailSimulationBadge');
  if (!badge) return;
  const isSim = !!emailSettingsState.config?.simulationMode;
  badge.style.display = isSim ? 'inline-block' : 'none';
  badge.textContent = '🧪 SIMULACE AKTIVNÍ (E-maily se fyzicky neodesílají)';
}

let smtpPasswordRevealed = false;
let realSmtpPassword = '';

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
    f('cfgSmtpPass', '••••••••••••••••');
  } else {
    f('cfgSmtpPass', '');
  }

  // Reset stavu zobrazení hesla
  smtpPasswordRevealed = false;
  realSmtpPassword = '';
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

  const autoConf = document.getElementById('cfgAutoConfirm');
  if (autoConf) autoConf.checked = emailSettingsState.config.autoConfirmEnabled !== false;

  const simMode = document.getElementById('cfgSimulationMode');
  if (simMode) simMode.checked = !!emailSettingsState.config.simulationMode;

  renderMailChannels();
  if (!mailChannelsVerified) {
    mailChannelsVerified = true;
    verifyMailChannelsQuietly();
  }
}

let mailChannelsVerified = false;
let lastVerify = null;

/**
 * Přehled odesílacích schránek (Lektoři · Účastníci · Komunikace): co posílají, z jaké adresy
 * a kam jdou odpovědi. Adresy relay doplní ověření spojení (nic neodesílá).
 * @param {object|null} [verify] odpověď `/email/verify-smtp`
 */
export function renderMailChannels(verify = lastVerify) {
  lastVerify = verify;
  const body = document.getElementById('mailChannelsBody');
  const cfg = emailSettingsState.config;
  if (!body || !cfg) return;
  const ch = cfg.mailChannels || {};
  const reply = cfg.senderEmail || '—';
  const sim = verify?.simulated;
  const account = (info) => (sim ? '🧪 simulace' : info?.user
    ? `${escapeHtml(info.user)}${info.remainingQuota != null ? ` <span class="badge-tag">dnes zbývá ${escapeHtml(String(info.remainingQuota))}</span>` : ''}`
    : '—');
  const team = account(verify && !sim ? { user: verify.user, remainingQuota: verify.remainingQuota } : null);
  const forms = ch.forms ? account(verify?.forms) : 'jako Komunikace';
  const rows = [
    ['🎤 Lektoři', 'potvrzení podkladů, nový odkaz, upomínka', ch.lecturers ? account(verify?.lecturers) : 'jako Účastníci', ch.lecturers ? 'stejná adresa' : escapeHtml(reply)],
    ['📝 Účastníci (formuláře)', 'potvrzení registrace', forms, escapeHtml(reply)],
    ['📢 Komunikace', 'hromadné rozesílky, testovací e-mail', team, 'stejná adresa'],
  ];
  body.innerHTML = rows.map(([name, what, from, to]) => (
    `<tr><td><b>${name}</b></td><td>${what}</td><td>${from}</td><td>${to}</td></tr>`
  )).join('');
}

async function verifyMailChannelsQuietly() {
  try {
    const res = await apiFetch('/api/admin/email/verify-smtp', { method: 'POST', body: JSON.stringify({}) });
    const data = await res.json();
    if (res.ok && data.ok) renderMailChannels(data);
  } catch { /* stav zůstane „—“, ověřit jde tlačítkem */ }
}

export async function toggleSmtpPasswordVisibility() {
  const passInput = document.getElementById('cfgSmtpPass');
  const btn = document.getElementById('btnToggleSmtpPass');
  if (!passInput) return;

  if (smtpPasswordRevealed) {
    passInput.type = 'password';
    if (!realSmtpPassword) {
      passInput.value = '••••••••••••••••';
    }
    if (btn) btn.textContent = '👁️ Zobrazit';
    smtpPasswordRevealed = false;
  } else {
    // Načteme skutečné heslo ze serveru, pokud ho ještě nemáme
    if (!realSmtpPassword) {
      try {
        const res = await apiFetch('/api/admin/email/reveal-pass');
        if (res.ok) {
          const data = await res.json();
          realSmtpPassword = data.smtpPass || '';
        }
      } catch (err) {
        console.warn('Nepodařilo se načíst heslo ze serveru:', err);
      }
    }

    if (realSmtpPassword) {
      passInput.value = realSmtpPassword;
    }
    passInput.type = 'text';
    if (btn) btn.textContent = '🙈 Skrýt';
    smtpPasswordRevealed = true;
  }
}

export async function copySmtpPassword() {
  let passToCopy = '';
  if (realSmtpPassword) {
    passToCopy = realSmtpPassword;
  } else {
    try {
      const res = await apiFetch('/api/admin/email/reveal-pass');
      if (res.ok) {
        const data = await res.json();
        realSmtpPassword = data.smtpPass || '';
        passToCopy = realSmtpPassword;
      }
    } catch (err) {
      console.warn('Chyba při načítání hesla k uložení:', err);
    }
  }

  if (!passToCopy) {
    const val = document.getElementById('cfgSmtpPass')?.value;
    if (val && !val.includes('•') && !val.includes('*')) {
      passToCopy = val;
    }
  }

  if (passToCopy) {
    try {
      await navigator.clipboard.writeText(passToCopy);
      showActionToast('📋 Heslo aplikace zkopírováno do schránky');
    } catch {
      showActionToast('Heslo: ' + passToCopy);
    }
  } else {
    showActionToast('Žádné heslo není v paměti uloženo', 'warning');
  }
}

export async function saveEmailSettingsForm(e) {
  if (e) e.preventDefault();
  const passVal = document.getElementById('cfgSmtpPass')?.value;
  const body = {
    smtpHost: document.getElementById('cfgSmtpHost')?.value.trim(),
    smtpPort: Number(document.getElementById('cfgSmtpPort')?.value) || 465,
    smtpUser: document.getElementById('cfgSmtpUser')?.value.trim(),
    smtpPass: passVal,
    senderName: document.getElementById('cfgSenderName')?.value.trim(),
    senderEmail: document.getElementById('cfgSenderEmail')?.value.trim(),
    bankAccount: document.getElementById('cfgBankAccount')?.value.trim(),
    defaultAmount: Number(document.getElementById('cfgDefaultAmount')?.value) || 800,
    ticketPricing: {
      Standard: Number(document.getElementById('cfgPriceStandard')?.value) || 800,
      Student: Number(document.getElementById('cfgPriceStudent')?.value) || 500,
      VIP: Number(document.getElementById('cfgPriceVip')?.value) || 1500
    },
    autoConfirmEnabled: document.getElementById('cfgAutoConfirm')?.checked ?? true,
    simulationMode: document.getElementById('cfgSimulationMode')?.checked ?? true
  };

  try {
    const res = await apiFetch('/api/admin/email/config', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání nastavení pošty');

    emailSettingsState.config = data.config || {};
    realSmtpPassword = ''; // reset vyrovnávací paměti
    updateEmailSimulationBadge();
    showActionToast('Nastavení pošty bylo trvale uloženo (.env i databáze)');
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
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
  const pass = document.getElementById('cfgSmtpPass')?.value;
  const simulationMode = document.getElementById('cfgSimulationMode')?.checked;

  try {
    const res = await apiFetch('/api/admin/email/verify-smtp', {
      method: 'POST',
      body: JSON.stringify({
        smtpHost: host,
        smtpPort: port,
        smtpUser: user,
        smtpPass: pass,
        simulationMode
      })
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      if (statusEl) {
        statusEl.innerHTML = data.simulated
          ? '<span style="color:#b56500;">⚠️ Režim simulace (připraven pro bezpečný vývoj)</span>'
          : `<span style="color:#007500;">✔ Spojení se SMTP (${escapeHtml(data.host)}) je funkční!${data.remainingQuota != null ? ` Dnes zbývá ${escapeHtml(String(data.remainingQuota))} e-mailů.` : ''}</span>`
      }
      renderMailChannels(data);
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
