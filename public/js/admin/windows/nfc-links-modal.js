// =============================================================================
//  Win98 Admin Window: NFC Kiosk quick links editor (🔗 Odkazy, per edition)
// =============================================================================

import {
  apiFetch, escapeHtml, showActionToast, adminState, openModal, closeModal, onWindowLifecycle
} from '../core/index.js';
import { getUserPermissionsFlags } from './auth-session.js';

const MAX_LINKS = 12;
let draftLinks = [];
let draftFormId = null;
let linksDialogSeq = 0;
let savingSeq = null;

/** @returns {boolean} whether the current user may edit kiosk quick links (canEditKiosk). */
export function canEditKioskLinks() {
  return getUserPermissionsFlags().canEditKiosk;
}

function currentFormIdParam() {
  const raw = adminState.currentFormId;
  return raw && raw !== 'all' ? String(raw) : '';
}

function renderLinkRows() {
  const box = typeof document !== 'undefined' ? document.getElementById('kioskLinksList') : null;
  if (!box) return;
  if (!draftLinks.length) {
    box.innerHTML = '<div style="color:#666; padding:6px;">Zatím žádné odkazy.</div>';
  } else {
    const last = draftLinks.length - 1;
    box.innerHTML = draftLinks
      .map((l, i) => `<div class="kiosk-link-row" data-index="${i}" style="display:flex; gap:4px; align-items:center; margin-bottom:4px;">
          <input type="text" class="win-input" data-field="icon" value="${escapeHtml(l.icon)}" maxlength="16" style="width:42px; text-align:center;" aria-label="Ikona odkazu ${i + 1}">
          <input type="text" class="win-input" data-field="label" value="${escapeHtml(l.label)}" maxlength="40" placeholder="Název" style="width:150px;" aria-label="Název odkazu ${i + 1}">
          <input type="url" class="win-input" data-field="url" value="${escapeHtml(l.url)}" maxlength="500" placeholder="https://…" style="flex:1; min-width:0;" aria-label="Adresa odkazu ${i + 1}">
          <label title="Účastníkům s angličtinou ukázat jako první a zvýrazněný (např. Linkstream – překlady)" style="white-space:nowrap;"><input type="checkbox" class="win-checkbox" data-field="en"${l.en ? ' checked' : ''} aria-label="Zvýraznit odkaz ${i + 1} pro angličtinu"> EN</label>
          <button type="button" class="win-btn" onclick="moveKioskLink(${i}, -1)" ${i === 0 ? 'disabled' : ''} title="Posunout nahoru" style="padding:1px 6px;">↑</button>
          <button type="button" class="win-btn" onclick="moveKioskLink(${i}, 1)" ${i === last ? 'disabled' : ''} title="Posunout dolů" style="padding:1px 6px;">↓</button>
          <button type="button" class="win-btn" onclick="removeKioskLink(${i})" title="Odebrat odkaz" style="padding:1px 6px;">✕</button>
        </div>`)
      .join('');
  }
  const addBtn = document.getElementById('kioskLinksAddBtn');
  if (addBtn) addBtn.disabled = draftLinks.length >= MAX_LINKS;
}

function onLinkInput(event) {
  const field = event.target?.dataset?.field;
  const row = event.target?.closest?.('.kiosk-link-row');
  if (!field || !row) return;
  const item = draftLinks[Number(row.dataset.index)];
  if (item) item[field] = field === 'en' ? Boolean(event.target.checked) : event.target.value;
}

function setSaveEnabled(enabled) {
  const btn = typeof document !== 'undefined' ? document.getElementById('kioskLinksSaveBtn') : null;
  if (btn) btn.disabled = !enabled;
}

/** Opens the quick links editor for the edition selected in the admin (or the current edition). */
export async function openKioskLinksDialog() {
  if (typeof document === 'undefined') return;
  const list = document.getElementById('kioskLinksList');
  if (list && !list.dataset.wired) {
    list.addEventListener('input', onLinkInput);
    list.dataset.wired = '1';
  }
  draftLinks = [];
  draftFormId = null;
  setSaveEnabled(false);
  if (list) list.innerHTML = '<div style="color:#666; padding:6px;">Načítám odkazy…</div>';
  openModal('kioskLinksModalBackdrop');
  const seq = ++linksDialogSeq;
  const formParam = currentFormIdParam();
  try {
    const res = await apiFetch(`/api/admin/kiosk/links${formParam ? `?formId=${encodeURIComponent(formParam)}` : ''}`);
    const data = await res.json();
    if (seq !== linksDialogSeq) return;
    if (!res.ok) throw new Error(data?.error || 'Nepodařilo se načíst odkazy.');
    draftFormId = data.formId;
    draftLinks = (data.links || []).map((l) => ({ icon: l.icon, label: l.label, url: l.url, en: l.en === true }));
    const form = (adminState.adminForms || []).find((f) => Number(f.id) === Number(data.formId));
    const sub = document.getElementById('kioskLinksSubtitle');
    if (sub) sub.textContent = `Ročník: ${form?.title || `#${data.formId}`} – tlačítka dole na kartě /kiosk, v tomto pořadí.`;
    renderLinkRows();
    setSaveEnabled(true);
  } catch (err) {
    if (seq !== linksDialogSeq) return;
    if (list) list.innerHTML = `<div style="color:#800000; padding:6px;">${escapeHtml(err.message)}</div>`;
  }
}

export function closeKioskLinksDialog() {
  closeModal('kioskLinksModalBackdrop');
}

export function addKioskLink() {
  if (draftLinks.length >= MAX_LINKS) return;
  draftLinks.push({ icon: '🔗', label: '', url: 'https://' });
  renderLinkRows();
  const rows = document.querySelectorAll('#kioskLinksList .kiosk-link-row');
  rows[rows.length - 1]?.querySelector('[data-field="label"]')?.focus();
}

export function removeKioskLink(index) {
  draftLinks.splice(Number(index), 1);
  renderLinkRows();
}

export function moveKioskLink(index, delta) {
  const from = Number(index);
  const to = from + Number(delta);
  if (to < 0 || to >= draftLinks.length) return;
  [draftLinks[from], draftLinks[to]] = [draftLinks[to], draftLinks[from]];
  renderLinkRows();
}

/** Saves the edited links via `PUT /api/admin/kiosk/links`. */
export async function saveKioskLinksDialog() {
  const seq = linksDialogSeq;
  if (!draftFormId || savingSeq === seq) return;
  savingSeq = seq;
  setSaveEnabled(false);
  try {
    const res = await apiFetch('/api/admin/kiosk/links', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ formId: draftFormId, links: draftLinks })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Uložení odkazů selhalo.');
    showActionToast(`Odkazy uloženy (${data.links.length}).`, 'success');
    if (seq === linksDialogSeq) closeKioskLinksDialog();
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    if (savingSeq === seq) savingSeq = null;
    if (seq === linksDialogSeq) setSaveEnabled(true);
  }
}

onWindowLifecycle('kioskLinksModalBackdrop', { onHide: () => { linksDialogSeq += 1; draftFormId = null; } });

if (typeof window !== 'undefined') {
  Object.assign(window, {
    openKioskLinksDialog,
    closeKioskLinksDialog,
    addKioskLink,
    removeKioskLink,
    moveKioskLink,
    saveKioskLinksDialog
  });
}
