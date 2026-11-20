// =============================================================================
//  Public /kiosk iPhone & Safari Staff Scan Mode (runs only for logged-in staff)
// =============================================================================

import { escapeHtml, lookupParticipantByUid, resetKioskToWelcome, stopKioskCountdown } from './kiosk.js';

export const STAFF_MODE_STORAGE_KEY = 'mc_kiosk_staff_mode';

let staffModes = [];
let staffActiveSlug = '';
let staffAuthorized = false;
let lastStaffIneligibleUid = '';
let lastStaffScannedUid = '';

export function getSavedStaffMode() {
  try {
    return typeof localStorage !== 'undefined' ? (localStorage.getItem(STAFF_MODE_STORAGE_KEY) || '').trim() : '';
  } catch {
    return '';
  }
}

export function setSavedStaffMode(slug) {
  const clean = String(slug || '').trim();
  staffActiveSlug = clean;
  try {
    if (typeof localStorage !== 'undefined') {
      if (clean) localStorage.setItem(STAFF_MODE_STORAGE_KEY, clean);
      else localStorage.removeItem(STAFF_MODE_STORAGE_KEY);
    }
  } catch {}
  renderStaffBar();
}

function setVisible(id, displayVal) {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (el) el.style.display = displayVal;
}

function renderStaffBar() {
  if (typeof document === 'undefined') return;
  const toggleBtn = document.getElementById('kioskStaffToggleBtn');
  const bar = document.getElementById('kioskStaffBar');
  const chips = document.getElementById('kioskStaffModeChips');
  const statusEl = document.getElementById('kioskStaffBarStatus');

  if (toggleBtn) {
    toggleBtn.style.display = staffAuthorized ? 'inline-flex' : 'none';
    toggleBtn.classList.toggle('lg-btn-primary', Boolean(staffActiveSlug));
    toggleBtn.textContent = staffActiveSlug ? '🛠️ Obsluha: ZAP' : '🛠️ Obsluha';
  }
  if (!bar) return;
  bar.style.display = staffAuthorized && staffActiveSlug ? 'flex' : 'none';
  if (!staffAuthorized) return;

  if (chips) {
    const list = staffModes.length
      ? staffModes
      : [
          { slug: 'checkin', name: 'Dorazil', icon: '✅' },
          { slug: 'tshirt', name: 'Trička', icon: '👕' }
        ];
    chips.innerHTML = list
      .map((m) => {
        const slugEsc = escapeHtml(m.slug);
        const active = staffActiveSlug === m.slug;
        return `<button type="button" class="lg-btn kiosk-staff-chip ${active ? 'lg-btn-primary' : ''}" onclick="selectKioskStaffMode('${slugEsc}')">${escapeHtml(m.icon || '📌')} ${escapeHtml(m.name)}</button>`;
      })
      .join('');
  }
  if (statusEl) {
    const cur = staffModes.find((m) => m.slug === staffActiveSlug);
    statusEl.textContent = cur ? `Aktivní: ${cur.icon || '📌'} ${cur.name} — přilož kartu a klepni na banner` : 'Přilož kartu účastníka';
  }
}

export function renderStaffScanResult(data) {
  if (typeof document === 'undefined') return;
  const view = document.getElementById('kioskStaffResultView');
  const card = document.getElementById('kioskStaffResultCard');
  if (!view || !card) return;

  stopKioskCountdown();
  setVisible('kioskWelcomeView', 'none');
  setVisible('kioskCardView', 'none');
  setVisible('kioskErrorBox', 'none');
  setVisible('kioskTopStatusBar', 'none');
  view.style.display = 'flex';

  const paidBadge = data.paid
    ? `<span class="kiosk-badge kiosk-badge-present">💰 ${escapeHtml(data.paymentStatus || 'Zaplaceno')}</span>`
    : `<span class="kiosk-badge kiosk-badge-unpaid">⚠️ ${escapeHtml(data.paymentStatus || 'Nezaplaceno')}</span>`;

  const tshirt = data.modeSlug === 'tshirt' && (data.tshirtSize || data.tshirtColor)
    ? `<div class="kiosk-staff-tshirt">👕 ${escapeHtml(data.tshirtSize || '?')}${data.tshirtColor ? ` — ${escapeHtml(data.tshirtColor)}` : ''}</div>`
    : '';

  const showCardBtn = lastStaffScannedUid
    ? `<button type="button" class="lg-btn" onclick="openPublicCardFromStaff()">🪪 Karta</button>`
    : '';
  const nextBtn = `<button type="button" class="lg-btn lg-btn-primary" onclick="dismissStaffScanResult()">🔄 Další</button>`;

  if (data.status === 'ok') {
    card.className = 'lg-glass-card kiosk-staff-result is-ok';
    card.innerHTML = `<div class="kiosk-staff-emoji">✅</div><h2 class="kiosk-staff-name">${escapeHtml(data.fullName)}</h2>${tshirt}<div class="kiosk-staff-msg">${escapeHtml(data.message)}</div><div class="kiosk-staff-badges">${paidBadge}<span class="kiosk-badge">${escapeHtml(data.scannedAt || '')}</span></div><div class="kiosk-staff-actions">${showCardBtn}${nextBtn}</div>`;
  } else if (data.status === 'already_done') {
    card.className = 'lg-glass-card kiosk-staff-result is-warn';
    card.innerHTML = `<div class="kiosk-staff-emoji">⚠️</div><h2 class="kiosk-staff-name">${escapeHtml(data.fullName)}</h2>${tshirt}<div class="kiosk-staff-msg">${escapeHtml(data.message)}</div><div class="kiosk-staff-badges">${paidBadge}<span class="kiosk-badge">🕒 ${escapeHtml(data.scannedAt || '')}</span></div><div class="kiosk-staff-actions">${showCardBtn}${nextBtn}</div>`;
  } else if (data.status === 'ineligible') {
    card.className = 'lg-glass-card kiosk-staff-result is-error';
    card.innerHTML = `<div class="kiosk-staff-emoji">⛔</div><h2 class="kiosk-staff-name">${escapeHtml(data.fullName)}</h2><div class="kiosk-staff-msg">${escapeHtml(data.reason || data.message)}</div><div class="kiosk-staff-badges">${paidBadge}</div><div class="kiosk-staff-actions"><button type="button" class="lg-btn lg-btn-primary" onclick="forceKioskStaffScan()">⚠️ Přesto vydat</button>${showCardBtn}${nextBtn}</div>`;
  } else {
    card.className = 'lg-glass-card kiosk-staff-result is-error';
    card.innerHTML = `<div class="kiosk-staff-emoji">❓</div><h2 class="kiosk-staff-name">Neznámá karta</h2><div class="kiosk-staff-msg">${escapeHtml(data.message || 'Visačka není spárována.')}</div><div class="kiosk-staff-actions">${nextBtn}</div>`;
  }
}

export async function runKioskStaffScan(uid, force = false) {
  const cleanUid = String(uid || '').trim();
  const slug = staffActiveSlug || getSavedStaffMode();
  if (!cleanUid || !slug) return false;

  lastStaffScannedUid = cleanUid;
  try {
    const res = await fetch(`/api/admin/kiosk/modes/${encodeURIComponent(slug)}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ nfcUid: cleanUid, force })
    });
    if (res.status === 401 || res.status === 403) {
      setSavedStaffMode('');
      return false;
    }
    const data = await res.json();
    if (!res.ok) return false;
    lastStaffIneligibleUid = data.status === 'ineligible' ? cleanUid : '';
    try {
      if (typeof navigator?.vibrate === 'function') {
        navigator.vibrate(data.status === 'ok' ? 75 : data.status === 'already_done' ? [60, 50, 60] : [140, 60, 140]);
      }
    } catch {}
    renderStaffScanResult(data);
    return true;
  } catch {
    return false;
  }
}

export function toggleKioskStaffPanel() {
  if (!staffAuthorized) return;
  if (staffActiveSlug) {
    setSavedStaffMode('');
    dismissStaffScanResult();
  } else {
    const fallbackSlug = staffModes[0]?.slug || 'checkin';
    setSavedStaffMode(fallbackSlug);
  }
}

export function selectKioskStaffMode(slug) {
  setSavedStaffMode(slug);
}

export function disableKioskStaffMode() {
  setSavedStaffMode('');
  dismissStaffScanResult();
}

export function dismissStaffScanResult() {
  setVisible('kioskStaffResultView', 'none');
  resetKioskToWelcome();
}

export async function forceKioskStaffScan() {
  if (!lastStaffIneligibleUid) return;
  await runKioskStaffScan(lastStaffIneligibleUid, true);
}

export async function openPublicCardFromStaff() {
  setVisible('kioskStaffResultView', 'none');
  if (lastStaffScannedUid) {
    await lookupParticipantByUid(lastStaffScannedUid, { updateHistory: false, directPass: true, skipStaff: true });
  }
}

export async function initKioskStaffSupport() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  staffActiveSlug = getSavedStaffMode();

  try {
    const res = await fetch(`/api/me?_t=${Date.now()}`, { headers: { 'X-Requested-With': 'fetch' } });
    if (!res.ok) {
      if (staffActiveSlug) setSavedStaffMode('');
      return;
    }
    const me = await res.json();
    const perms = me?.user?.permissions || {};
    staffAuthorized = Boolean(me?.user && me.user.status === 'active' && (perms.superadmin || perms.canEditKiosk));
    if (!staffAuthorized) {
      if (staffActiveSlug) setSavedStaffMode('');
      return;
    }

    const modesRes = await fetch(`/api/admin/kiosk/modes?_t=${Date.now()}`, { headers: { 'X-Requested-With': 'fetch' } });
    if (modesRes.ok) {
      const mData = await modesRes.json();
      staffModes = Array.isArray(mData.modes) ? mData.modes : [];
    }

    renderStaffBar();

    const initialUid = new URLSearchParams(window.location.search || '').get('uid');
    if (staffActiveSlug && initialUid && initialUid.trim()) {
      await runKioskStaffScan(initialUid.trim(), false);
    }
  } catch {}
}

if (typeof window !== 'undefined') {
  window.__kioskStaffInterceptUid = async (uid) => {
    if (!staffAuthorized || !staffActiveSlug) return false;
    return runKioskStaffScan(uid, false);
  };
  Object.assign(window, {
    toggleKioskStaffPanel,
    selectKioskStaffMode,
    disableKioskStaffMode,
    dismissStaffScanResult,
    forceKioskStaffScan,
    openPublicCardFromStaff
  });
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', initKioskStaffSupport);
    else initKioskStaffSupport();
  }
}
