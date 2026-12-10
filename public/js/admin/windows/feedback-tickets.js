// =============================================================================
//  Win98 Admin Window: Feedback Tickets (Desktop Widget & Service Management)
// =============================================================================

import { apiFetch, escapeHtml, fmtDate, showActionToast, adminState, updateAdminState, openModal, closeModal } from '../core/index.js';
import { saveFeedbackDraft, restoreFeedbackDraft, bindFeedbackDraftInputs } from './feedback-draft.js';

const MAX_ATTACHMENTS = 3;
const MAX_IMAGE_DIM = 1600;
const MAX_DATA_URL_LEN = 2_100_000;
const SAFE_DATA_IMG_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const CATEGORY_LABELS = { idea: '💡 Nápad', bug: '🐛 Chyba', change: '🔧 Úprava' };
const STATUS_LABELS = { new: '🆕 Nový', in_progress: '⏳ V řešení', resolved: '✅ Vyřešeno', rejected: '❌ Zamítnuto' };

const isOpenTicket = (t) => t?.status === 'new' || t?.status === 'in_progress';
const sanitizeImgUrl = (url) => (SAFE_DATA_IMG_RE.test(String(url || '').trim()) ? String(url).trim() : '');
const hasServiceAccess = (user) => Boolean(user?.permissions?.canService || user?.permissions?.superadmin);
const statusBadgeHtml = (status) => {
  const safe = STATUS_LABELS[status] ? status : 'new';
  return `<span class="fb-status-badge fb-status-${escapeHtml(safe)}">${escapeHtml(STATUS_LABELS[safe])}</span>`;
};

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Obrázek se nepodařilo dekódovat.'));
    el.src = src;
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Nepodařilo se načíst obrázek.'));
    reader.readAsDataURL(file);
  });
}

async function copyTextSafe(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  if (typeof document !== 'undefined') {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;';
    document.body.appendChild(ta);
    ta.select?.();
    const ok = Boolean(document.execCommand?.('copy'));
    document.body.removeChild(ta);
    return ok;
  }
  return false;
}

function bindImageActionButtons(container, attachments = []) {
  if (!container) return;
  container.querySelectorAll('[data-fb-zoom]').forEach((el) => el.addEventListener('click', () => {
    const att = attachments[Number(el.dataset.fbZoom)];
    if (att) openFeedbackImageModal(att.dataUrl, att.name || 'Příloha');
  }));
  container.querySelectorAll('[data-fb-copy-img]').forEach((el) => el.addEventListener('click', () => {
    const att = attachments[Number(el.dataset.fbCopyImg)];
    if (att) copyFeedbackImageToClipboard(att.dataUrl);
  }));
}

/** Shows or hides #desktopFeedbackWindow for active users and loads initial feedback data. @param {object|null} user */
export function syncDesktopFeedbackWindow(user) {
  if (typeof document === 'undefined') return;
  const win = document.getElementById('desktopFeedbackWindow');
  const isActive = Boolean(user && (!user.status || user.status === 'active'));
  if (win) win.style.display = isActive ? 'block' : 'none';
  if (!isActive) {
    updateAdminState({ feedbackMyTickets: [], feedbackDraftAttachments: [], feedbackShowResolved: false });
    return;
  }
  restoreFeedbackDraft();
  bindFeedbackDraftInputs();
  renderFeedbackDraftAttachments();
  loadMyFeedbackTickets();
  if (hasServiceAccess(user)) loadServiceFeedbackBadge();
}

/** Switches between 'new' and 'mine' tabs inside #desktopFeedbackWindow. @param {'new'|'mine'} [tab='new'] */
export function switchDesktopFeedbackTab(tab = 'new') {
  const resolved = tab === 'mine' ? 'mine' : 'new';
  updateAdminState({ feedbackDesktopTab: resolved });
  if (typeof document !== 'undefined') {
    document.getElementById('fbTabNewBtn')?.classList.toggle('active', resolved === 'new');
    document.getElementById('fbTabMineBtn')?.classList.toggle('active', resolved === 'mine');
    const newPane = document.getElementById('fbDesktopNewPane');
    const minePane = document.getElementById('fbDesktopMinePane');
    if (newPane) newPane.style.display = resolved === 'new' ? 'block' : 'none';
    if (minePane) minePane.style.display = resolved === 'mine' ? 'block' : 'none';
  }
  if (resolved === 'mine') loadMyFeedbackTickets();
}

/**
 * Reads an image File/Blob and downscales it via canvas to max 1600px JPEG (0.82) when available.
 * @param {File|Blob} file
 * @returns {Promise<{ name: string, mimeType: string, dataUrl: string }>}
 */
export async function compressFeedbackImageFile(file) {
  if (!file || !String(file.type || '').startsWith('image/')) {
    throw new Error('Vybraný soubor není podporovaný obrázek.');
  }
  const rawUrl = await readFileAsDataUrl(file);
  const baseName = String(file.name || 'screenshot.jpg').slice(0, 120);
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { name: baseName, mimeType: file.type || 'image/jpeg', dataUrl: rawUrl };
  }
  try {
    const img = await loadImageElement(rawUrl);
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    const scale = Math.max(w, h) > MAX_IMAGE_DIM ? MAX_IMAGE_DIM / Math.max(w, h) : 1;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext?.('2d');
    if (!ctx || !w || !h) return { name: baseName, mimeType: file.type || 'image/jpeg', dataUrl: rawUrl };
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpegUrl = canvas.toDataURL('image/jpeg', 0.82);
    if (SAFE_DATA_IMG_RE.test(jpegUrl) && (jpegUrl.length <= rawUrl.length || scale < 1 || rawUrl.length > MAX_DATA_URL_LEN)) {
      return { name: `${baseName.replace(/\.[^.]+$/, '')}.jpg`, mimeType: 'image/jpeg', dataUrl: jpegUrl };
    }
  } catch {}
  return { name: baseName, mimeType: file.type || 'image/png', dataUrl: rawUrl };
}

/**
 * Adds up to 3 image files into feedbackDraftAttachments after client-side compression.
 * @param {FileList|Array<File|Blob>} fileList
 * @returns {Promise<number>}
 */
export async function addFeedbackDraftFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => String(f?.type || '').startsWith('image/'));
  if (!files.length) return 0;
  const current = Array.isArray(adminState.feedbackDraftAttachments) ? [...adminState.feedbackDraftAttachments] : [];
  let added = 0;
  for (const file of files) {
    if (current.length >= MAX_ATTACHMENTS) {
      showActionToast('Lze přiložit maximálně 3 obrázky.', 'error');
      break;
    }
    try {
      const item = await compressFeedbackImageFile(file);
      if (item.dataUrl.length > MAX_DATA_URL_LEN) {
        showActionToast(`Obrázek "${item.name}" je příliš velký i po kompresi.`, 'error');
        continue;
      }
      current.push(item);
      added++;
    } catch (err) {
      showActionToast(err.message || 'Zpracování obrázku selhalo.', 'error');
    }
  }
  updateAdminState({ feedbackDraftAttachments: current });
  renderFeedbackDraftAttachments();
  if (added > 0) showActionToast(`Přiloženo obrázků: ${added}`);
  return added;
}

/** Handles file picker selection inside the desktop feedback form. @param {Event} event */
export async function onFeedbackAttachmentInputChanged(event) {
  const input = event?.target;
  if (input?.files?.length) {
    await addFeedbackDraftFiles(input.files);
    input.value = '';
  }
}

/** Handles Ctrl+V image paste inside #desktopFeedbackWindow. @param {ClipboardEvent} event */
export async function onDesktopFeedbackPaste(event) {
  const files = Array.from(event?.clipboardData?.items || [])
    .filter((i) => String(i.type || '').startsWith('image/'))
    .map((i) => i.getAsFile?.())
    .filter(Boolean);
  if (!files.length) return;
  event.preventDefault?.();
  await addFeedbackDraftFiles(files);
}

/** Removes a pending image attachment at the given index from draft state. @param {number} index */
export function removeFeedbackDraftAttachment(index) {
  const current = Array.isArray(adminState.feedbackDraftAttachments) ? [...adminState.feedbackDraftAttachments] : [];
  current.splice(Number(index), 1);
  updateAdminState({ feedbackDraftAttachments: current });
  renderFeedbackDraftAttachments();
}

/** Renders draft attachment thumbnails inside #fbDraftAttachmentsBox. */
export function renderFeedbackDraftAttachments() {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('fbDraftAttachmentsBox');
  if (!box) return;
  saveFeedbackDraft();
  const list = Array.isArray(adminState.feedbackDraftAttachments) ? adminState.feedbackDraftAttachments : [];
  if (!list.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = list
    .map((att, idx) => `<div class="fb-thumb-item" title="${escapeHtml(att.name)}"><img src="${escapeHtml(sanitizeImgUrl(att.dataUrl))}" alt="${escapeHtml(att.name)}" data-fb-zoom="${idx}" style="cursor:zoom-in;"><button type="button" class="fb-thumb-remove" onclick="removeFeedbackDraftAttachment(${idx})" title="Odebrat přílohu">×</button></div>`)
    .join('');
  bindImageActionButtons(box, list);
}

/**
 * Submits a new feedback ticket via POST /api/admin/feedback.
 * @param {Event} [event]
 * @returns {Promise<object|null>}
 */
export async function submitDesktopFeedbackTicket(event) {
  event?.preventDefault?.();
  if (typeof document === 'undefined') return null;
  const subjEl = document.getElementById('fbInputSubject');
  const descEl = document.getElementById('fbInputDescription');
  const category = document.getElementById('fbInputCategory')?.value || 'idea';
  const subject = String(subjEl?.value || '').trim();
  const description = String(descEl?.value || '').trim();
  if (subject.length < 2) { showActionToast('Vyplňte předmět ticketu (alespoň 2 znaky).', 'error'); return null; }
  if (description.length < 3) { showActionToast('Vyplňte popis zpětné vazby.', 'error'); return null; }

  const context = {
    path: window.location?.pathname || '/admin',
    viewport: `${window.innerWidth || 0}x${window.innerHeight || 0}`,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
  };
  try {
    const res = await apiFetch('/api/admin/feedback', {
      method: 'POST',
      body: JSON.stringify({ category, subject, description, attachments: adminState.feedbackDraftAttachments || [], context })
    });
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Odeslání ticketu selhalo.', 'error'); return null; }
    if (subjEl) subjEl.value = '';
    if (descEl) descEl.value = '';
    updateAdminState({ feedbackDraftAttachments: [] });
    renderFeedbackDraftAttachments();
    showActionToast('Zpětná vazba byla odeslána správci.');
    await loadMyFeedbackTickets();
    if (hasServiceAccess(adminState.currentUser)) loadServiceFeedbackBadge();
    return data.ticket || null;
  } catch (err) {
    showActionToast(`Chyba odeslání ticketu: ${err.message}`, 'error');
    return null;
  }
}

/** Loads the current user's own feedback tickets from GET /api/admin/feedback/mine. @returns {Promise<Array<object>>} */
export async function loadMyFeedbackTickets() {
  try {
    const res = await apiFetch('/api/admin/feedback/mine');
    const data = await res.json();
    if (!res.ok) return [];
    const rows = Array.isArray(data.rows) ? data.rows : [];
    updateAdminState({ feedbackMyTickets: rows });
    renderMyFeedbackTickets();
    return rows;
  } catch { return []; }
}

/** Renders the current user's tickets into #fbMyTicketsList and updates #fbTabMineBtn count. */
export function renderMyFeedbackTickets() {
  if (typeof document === 'undefined') return;
  const rows = Array.isArray(adminState.feedbackMyTickets) ? adminState.feedbackMyTickets : [];
  const openRows = rows.filter(isOpenTicket);
  const tabBtn = document.getElementById('fbTabMineBtn');
  if (tabBtn) tabBtn.textContent = `📋 Moje tickety (${openRows.length})`;
  const chk = document.getElementById('fbShowResolvedChk');
  if (chk) chk.checked = Boolean(adminState.feedbackShowResolved);
  const listEl = document.getElementById('fbMyTicketsList');
  if (!listEl) return;
  if (!rows.length) {
    listEl.innerHTML = '<div style="padding:10px;color:#555;text-align:center;">Zatím jste neodeslal(a) žádný ticket.</div>';
    return;
  }
  const visible = adminState.feedbackShowResolved ? rows : openRows;
  if (!visible.length) {
    listEl.innerHTML = '<div style="padding:10px;color:#555;text-align:center;">Všechny vaše tickety jsou vyřešené.</div>';
    return;
  }
  const allImages = [];
  listEl.innerHTML = visible.map((t) => {
    const atts = Array.isArray(t.attachments) ? t.attachments : [];
    const thumbsHtml = atts.length ? `<div class="fb-thumb-grid">${atts.map((att) => `<div class="fb-thumb-item"><img src="${escapeHtml(sanitizeImgUrl(att.dataUrl))}" alt="${escapeHtml(att.name || 'Příloha')}" data-fb-zoom="${allImages.push(att) - 1}" style="cursor:zoom-in;"></div>`).join('')}</div>` : '';
    const noteHtml = t.admin_note ? `<div class="fb-admin-note-box">💬 Odpověď správce: ${escapeHtml(t.admin_note)}</div>` : '';
    return `<div class="fb-my-ticket-card"><div style="display:flex;justify-content:space-between;align-items:center;gap:4px;margin-bottom:3px;"><b>#${Number(t.id)} · ${escapeHtml(CATEGORY_LABELS[t.category] || t.category)}</b>${statusBadgeHtml(t.status)}</div><div style="font-weight:bold;margin-bottom:2px;">${escapeHtml(t.subject)}</div><div style="font-size:10px;color:#555;margin-bottom:4px;">${escapeHtml(fmtDate(t.created_at, { includeTime: true }))}</div><div style="white-space:pre-wrap;word-break:break-word;">${escapeHtml(t.description)}</div>${thumbsHtml}${noteHtml}</div>`;
  }).join('');
  bindImageActionButtons(listEl, allImages);
}

/** Toggles displaying resolved/rejected tickets in #fbMyTicketsList. @param {boolean} [show] */
export function toggleMyResolvedTickets(show) {
  updateAdminState({ feedbackShowResolved: show === undefined ? !adminState.feedbackShowResolved : Boolean(show) });
  renderMyFeedbackTickets();
}

/** Updates the new tickets counter badge on #srvTabTickets. @param {number} [newCount=0] */
export function updateServiceTicketsTabBadge(newCount = 0) {
  if (typeof document === 'undefined') return;
  const tabEl = document.getElementById('srvTabTickets');
  if (!tabEl) return;
  const count = Number(newCount) || 0;
  tabEl.textContent = count > 0 ? `🎫 Tickety (${count})` : '🎫 Tickety';
}

/** Fetches ticket summary in the background to keep the #srvTabTickets badge up to date. */
export async function loadServiceFeedbackBadge() {
  try {
    const res = await apiFetch('/api/admin/feedback');
    if (!res.ok) return;
    const data = await res.json();
    const summary = data.summary || { total: 0, newCount: 0, inProgressCount: 0, resolvedCount: 0, rejectedCount: 0 };
    updateAdminState({ serviceFeedbackSummary: summary });
    updateServiceTicketsTabBadge(summary.newCount || 0);
  } catch {}
}

/** Renders KPI summary counters inside #view-tickets. */
export function renderServiceFeedbackSummary() {
  if (typeof document === 'undefined') return;
  const s = adminState.serviceFeedbackSummary || {};
  const map = { srvFbKpiTotal: s.total, srvFbKpiNew: s.newCount, srvFbKpiInProgress: s.inProgressCount, srvFbKpiResolved: s.resolvedCount, srvFbKpiRejected: s.rejectedCount };
  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val || 0);
  }
}

/** Renders the list of feedback tickets into #srvFbTableBody. */
export function renderServiceFeedbackTable() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('srvFbTableBody');
  if (!tbody) return;
  const rows = Array.isArray(adminState.serviceFeedbackTickets) ? adminState.serviceFeedbackTickets : [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:18px;color:#555;">Žádné tickety pro zvolený filtr.</td></tr>';
    return;
  }
  const selectedId = Number(adminState.serviceFeedbackSelectedId || 0);
  tbody.innerHTML = rows.map((t) => {
    const author = t.author_name ? `${t.author_name} (${t.author_email})` : t.author_email;
    const attCount = Number(t.attachmentCount ?? t.attachments?.length ?? 0);
    return `<tr data-ticket-id="${Number(t.id)}" class="${Number(t.id) === selectedId ? 'selected' : ''}" onclick="selectServiceFeedbackTicket(${Number(t.id)})" style="cursor:pointer;">
      <td style="white-space:nowrap;font-weight:bold;">#${Number(t.id)}</td>
      <td style="white-space:nowrap;font-family:var(--w98-font-mono);font-size:10px;">${escapeHtml(fmtDate(t.created_at, { includeTime: true }))}</td>
      <td style="white-space:nowrap;">${escapeHtml(CATEGORY_LABELS[t.category] || t.category)}</td>
      <td style="white-space:nowrap;">${statusBadgeHtml(t.status)}</td>
      <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(t.subject)}">${escapeHtml(t.subject)}</td>
      <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;" title="${escapeHtml(author)}">${escapeHtml(author || '—')}</td>
      <td style="white-space:nowrap;text-align:center;">${attCount > 0 ? `📎 ${attCount}` : '—'}</td>
    </tr>`;
  }).join('');
}

/**
 * Loads filtered feedback tickets from GET /api/admin/feedback and refreshes the Service Tickets view.
 * @param {boolean} [showToastOnDone=false]
 * @returns {Promise<object|null>}
 */
export async function loadServiceFeedbackTickets(showToastOnDone = false) {
  const doc = typeof document !== 'undefined' ? document : null;
  const status = doc?.getElementById('srvFbFilterStatus')?.value ?? (adminState.serviceFeedbackStatus || 'open');
  const category = doc?.getElementById('srvFbFilterCategory')?.value ?? (adminState.serviceFeedbackCategory || 'all');
  const searchEl = doc?.getElementById('srvFbFilterSearch');
  const search = searchEl ? searchEl.value.trim() : adminState.serviceFeedbackSearch || '';
  const qs = new URLSearchParams();
  if (status && status !== 'all') qs.set('status', status);
  if (category && category !== 'all') qs.set('category', category);
  if (search) qs.set('q', search);

  try {
    const qStr = qs.toString();
    const res = await apiFetch(qStr ? `/api/admin/feedback?${qStr}` : '/api/admin/feedback');
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Nepodařilo se načíst tickety.', 'error'); return null; }
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const summary = data.summary || { total: rows.length, newCount: 0, inProgressCount: 0, resolvedCount: 0, rejectedCount: 0 };
    const selectedId = rows.some((r) => Number(r.id) === Number(adminState.serviceFeedbackSelectedId))
      ? adminState.serviceFeedbackSelectedId
      : rows[0]?.id ?? null;

    updateAdminState({
      serviceFeedbackTickets: rows, serviceFeedbackSummary: summary, serviceFeedbackSelectedId: selectedId,
      serviceFeedbackStatus: status, serviceFeedbackCategory: category, serviceFeedbackSearch: search
    });
    updateServiceTicketsTabBadge(summary.newCount || 0);
    renderServiceFeedbackSummary();
    renderServiceFeedbackTable();
    if (selectedId) await selectServiceFeedbackTicket(selectedId);
    else renderServiceFeedbackDetail(null);
    if (showToastOnDone) showActionToast('Tickety byly obnoveny.');
    return data;
  } catch (err) {
    showActionToast(`Chyba načtení ticketů: ${err.message}`, 'error');
    return null;
  }
}

/** Reloads feedback tickets when any Service filter changes. */
export function onServiceFeedbackFilterChange() {
  loadServiceFeedbackTickets(false);
}

/** Clears the search filter input in Service Tickets and reloads. */
export function clearServiceFeedbackSearch() {
  if (typeof document !== 'undefined') {
    const el = document.getElementById('srvFbFilterSearch');
    if (el) el.value = '';
  }
  loadServiceFeedbackTickets(false);
}

/** Selects a ticket row, fetches full detail + aiPrompt, and renders detail pane. @param {number} id */
export async function selectServiceFeedbackTicket(id) {
  const numId = Number(id);
  updateAdminState({ serviceFeedbackSelectedId: numId });
  const tbody = typeof document !== 'undefined' ? document.getElementById('srvFbTableBody') : null;
  const rows = tbody?.querySelectorAll?.('tr[data-ticket-id]');
  if (rows?.length) {
    rows.forEach((tr) => tr.classList?.toggle?.('selected', Number(tr.dataset?.ticketId) === numId));
  } else {
    renderServiceFeedbackTable();
  }
  try {
    const res = await apiFetch(`/api/admin/feedback/${numId}`);
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Nepodařilo se načíst detail ticketu.', 'error'); return; }
    renderServiceFeedbackDetail(data.ticket, data.aiPrompt || '');
  } catch (err) {
    showActionToast(`Chyba detailu ticketu: ${err.message}`, 'error');
  }
}

/**
 * Renders the selected ticket detail, management form, AI copy button, and attachments gallery into #srvFbDetailPane.
 * @param {object|null} ticket
 * @param {string} [aiPrompt='']
 */
export function renderServiceFeedbackDetail(ticket, aiPrompt = '') {
  if (typeof document === 'undefined') return;
  const pane = document.getElementById('srvFbDetailPane');
  if (!pane) return;
  if (!ticket) {
    pane.innerHTML = '<div style="color:#555;padding:8px;">Vyberte ticket v tabulce výše pro zobrazení detailu, úpravu stavu nebo kopírování pro AI.</div>';
    return;
  }
  const atts = Array.isArray(ticket.attachments) ? ticket.attachments : [];
  const ctx = ticket.context && typeof ticket.context === 'object' ? ticket.context : {};
  const ctxText = [ctx.path && `Cesta: ${ctx.path}`, ctx.viewport && `Okno: ${ctx.viewport}`, ctx.userAgent && `UA: ${ctx.userAgent}`].filter(Boolean).join(' · ');
  const galleryHtml = atts.length ? `<div style="margin-top:8px;"><div style="font-weight:bold;margin-bottom:4px;">📎 Přílohy (${atts.length}):</div><div class="fb-thumb-grid">${atts.map((att, idx) => {
    const safeUrl = sanitizeImgUrl(att.dataUrl);
    const safeName = escapeHtml(att.name || `priloha-${idx + 1}.jpg`);
    return `<div class="fb-detail-att-card"><img src="${escapeHtml(safeUrl)}" alt="${safeName}" data-fb-zoom="${idx}" style="max-width:110px;max-height:75px;cursor:zoom-in;display:block;margin-bottom:4px;"><div style="display:flex;gap:3px;flex-wrap:wrap;"><button type="button" class="win-btn" data-fb-zoom="${idx}" style="padding:1px 5px;font-size:10px;">🔍 Zvětšit</button><a class="win-btn" href="${escapeHtml(safeUrl || '#')}" download="${safeName}" style="padding:1px 5px;font-size:10px;text-decoration:none;color:inherit;">⬇️ Stáhnout</a><button type="button" class="win-btn" data-fb-copy-img="${idx}" style="padding:1px 5px;font-size:10px;">📋 Kopírovat obrázek</button></div></div>`;
  }).join('')}</div></div>` : '';
  const optsHtml = ['new', 'in_progress', 'resolved', 'rejected']
    .map((st) => `<option value="${st}"${ticket.status === st ? ' selected' : ''}>${escapeHtml(STATUS_LABELS[st])}</option>`)
    .join('');

  pane.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid #bbb;">
    <div>
      <div style="font-size:12px;font-weight:bold;">#${Number(ticket.id)} · ${escapeHtml(CATEGORY_LABELS[ticket.category] || ticket.category)} · ${escapeHtml(ticket.subject)}</div>
      <div style="font-size:10px;color:#444;">👤 ${escapeHtml(ticket.author_name || '—')} (${escapeHtml(ticket.author_email || '—')}) · 🕒 ${escapeHtml(fmtDate(ticket.created_at, { includeTime: true }))}${ticket.resolved_by ? ` · Vyřídil: ${escapeHtml(ticket.resolved_by)}` : ''}</div>
      ${ctxText ? `<div style="font-size:10px;color:#666;font-family:var(--w98-font-mono);">${escapeHtml(ctxText)}</div>` : ''}
    </div>
    <div style="display:flex;gap:5px;flex-wrap:wrap;">
      <button type="button" class="win-btn btn-default" onclick="copyServiceFeedbackTicketForAi(${Number(ticket.id)})" title="${aiPrompt ? 'Zkopíruje strukturované zadání pro AI' : 'Stáhne a zkopíruje zadání pro AI'}">📋 Kopírovat pro AI</button>
      <button type="button" class="win-btn" onclick="deleteServiceFeedbackTicket(${Number(ticket.id)})" style="color:#900000;">🗑️ Smazat ticket</button>
    </div>
  </div>
  <div class="border-sunken" style="background:#fff;padding:6px 8px;white-space:pre-wrap;word-break:break-word;margin-bottom:8px;">${escapeHtml(ticket.description)}</div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
    <div><label for="srvFbStatusSelect" style="display:block;font-weight:bold;font-size:10px;margin-bottom:2px;">Stav:</label><select id="srvFbStatusSelect" class="win-select" style="font-size:11px;">${optsHtml}</select></div>
    <div style="flex:1;min-width:220px;"><label for="srvFbAdminNoteInput" style="display:block;font-weight:bold;font-size:10px;margin-bottom:2px;">Odpověď / poznámka správce (uvidí i autor):</label><textarea id="srvFbAdminNoteInput" class="win-input" rows="2" style="width:100%;resize:vertical;">${escapeHtml(ticket.admin_note || '')}</textarea></div>
    <button type="button" class="win-btn btn-default" onclick="saveServiceFeedbackTicket(${Number(ticket.id)})">💾 Uložit stav a odpověď</button>
  </div>${galleryHtml}`;
  bindImageActionButtons(pane, atts);
}

/** Saves updated status and admin note via PATCH /api/admin/feedback/:id. @param {number} id @returns {Promise<object|null>} */
export async function saveServiceFeedbackTicket(id) {
  const status = typeof document !== 'undefined' ? document.getElementById('srvFbStatusSelect')?.value : undefined;
  const adminNote = typeof document !== 'undefined' ? document.getElementById('srvFbAdminNoteInput')?.value ?? '' : '';
  try {
    const res = await apiFetch(`/api/admin/feedback/${Number(id)}`, { method: 'PATCH', body: JSON.stringify({ status, adminNote }) });
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Uložení ticketu selhalo.', 'error'); return null; }
    showActionToast('Ticket byl uložen.');
    await loadServiceFeedbackTickets(false);
    return data.ticket || null;
  } catch (err) {
    showActionToast(`Chyba uložení ticketu: ${err.message}`, 'error');
    return null;
  }
}

/** Deletes a feedback ticket immediately (no blocking confirm) via DELETE /api/admin/feedback/:id. @param {number} id @returns {Promise<boolean>} */
export async function deleteServiceFeedbackTicket(id) {
  try {
    const res = await apiFetch(`/api/admin/feedback/${Number(id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Smazání ticketu selhalo.', 'error'); return false; }
    updateAdminState({ serviceFeedbackSelectedId: null });
    showActionToast('Ticket byl smazán.');
    await loadServiceFeedbackTickets(false);
    return true;
  } catch (err) {
    showActionToast(`Chyba mazání ticketu: ${err.message}`, 'error');
    return false;
  }
}

/** Fetches structured Markdown AI prompt for the ticket and copies it to clipboard. @param {number} id @returns {Promise<string>} */
export async function copyServiceFeedbackTicketForAi(id) {
  try {
    const res = await apiFetch(`/api/admin/feedback/${Number(id)}`);
    const data = await res.json();
    if (!res.ok) { showActionToast(data?.error || 'Nepodařilo se načíst zadání pro AI.', 'error'); return ''; }
    const aiPrompt = String(data.aiPrompt || '');
    const copied = await copyTextSafe(aiPrompt);
    showActionToast(copied ? 'Ticket byl zkopírován ve formátu pro AI!' : 'Nepodařilo se zkopírovat do schránky.', copied ? 'success' : 'error');
    return aiPrompt;
  } catch (err) {
    showActionToast(`Chyba kopírování pro AI: ${err.message}`, 'error');
    return '';
  }
}

/** Opens the lightbox modal #fbImageModalBackdrop showing an enlarged attachment image. @param {string} dataUrl @param {string} [name='Příloha'] */
export function openFeedbackImageModal(dataUrl, name = 'Příloha') {
  if (typeof document === 'undefined') return;
  const safeUrl = sanitizeImgUrl(dataUrl);
  if (!safeUrl) return;
  const backdrop = document.getElementById('fbImageModalBackdrop');
  const titleEl = document.getElementById('fbImageModalTitle');
  const imgEl = document.getElementById('fbImageModalImg');
  const dlEl = document.getElementById('fbImageModalDownload');
  if (titleEl) titleEl.textContent = name || 'Příloha';
  if (imgEl) imgEl.src = safeUrl;
  if (dlEl) { dlEl.href = safeUrl; dlEl.download = name || 'priloha.jpg'; }
  if (backdrop) openModal('fbImageModalBackdrop');
}

/** Closes the #fbImageModalBackdrop modal. */
export function closeFeedbackImageModal() {
  if (typeof document !== 'undefined') closeModal('fbImageModalBackdrop');
}

/** Copies a base64 data URL image to the system clipboard via ClipboardItem when supported. @param {string} dataUrl @returns {Promise<boolean>} */
export async function copyFeedbackImageToClipboard(dataUrl) {
  const safeUrl = sanitizeImgUrl(dataUrl);
  if (!safeUrl || typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    showActionToast('Kopírování obrázku do schránky není v tomto prohlížeči podporováno.', 'error');
    return false;
  }
  try {
    const [header, b64] = safeUrl.split(',');
    const mime = header.match(/^data:([^;]+);base64$/i)?.[1] || 'image/png';
    let blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime });
    if (mime !== 'image/png' && typeof document !== 'undefined' && typeof Image !== 'undefined') {
      const img = await loadImageElement(safeUrl);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);
      blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
    showActionToast('Obrázek byl zkopírován do schránky.');
    return true;
  } catch {
    showActionToast('Kopírování obrázku selhalo — použijte tlačítko Stáhnout.', 'error');
    return false;
  }
}

if (typeof window !== 'undefined') {
  Object.assign(window, {
    syncDesktopFeedbackWindow, switchDesktopFeedbackTab, compressFeedbackImageFile, addFeedbackDraftFiles, onFeedbackAttachmentInputChanged, onDesktopFeedbackPaste,
    removeFeedbackDraftAttachment, renderFeedbackDraftAttachments, submitDesktopFeedbackTicket, loadMyFeedbackTickets, renderMyFeedbackTickets, toggleMyResolvedTickets, updateServiceTicketsTabBadge,
    loadServiceFeedbackBadge, loadServiceFeedbackTickets, renderServiceFeedbackSummary, renderServiceFeedbackTable, onServiceFeedbackFilterChange, clearServiceFeedbackSearch,
    selectServiceFeedbackTicket, renderServiceFeedbackDetail, saveServiceFeedbackTicket, deleteServiceFeedbackTicket, copyServiceFeedbackTicketForAi, openFeedbackImageModal, closeFeedbackImageModal, copyFeedbackImageToClipboard
  });
}
