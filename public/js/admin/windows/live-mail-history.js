// =============================================================================
//  Win98 Admin Module: Live Mail History Sub-tab & Participant Live Mail Log Tab
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, onWindowLifecycle } from '../core/index.js';

export const liveMailHistoryState = {
  campaigns: [],
  selectedCampaignId: null,
  campaignDetail: null,
  recipientFilter: '',
  readFilter: 'all',
  sentMap: { byTemplate: {}, bySubject: {} },
};
let liveMailHistoryDetailLoadSeq = 0;
let isDeletingLiveMailHistory = false;

let liveMailEventSource = null;
let liveMailRefreshTimer = null;
let liveMailFallbackPollTimer = null;
let liveMailVisibilityBound = false;
let liveMailSyncWanted = false;

/** Title of a campaign or message; without the subject (hidden by column permissions) the template name. */
const messageTitle = (m) => m.subject || m.template_name || (m.kind === 'kiosk_single' ? 'Osobní vzkaz' : 'Live zpráva');

/**
 * Loads recorded Live Mail campaigns and already-sent lookup maps from the backend.
 * @returns {Promise<void>}
 */
export async function loadLiveMailHistoryCampaigns() {
  try {
    const res = await apiFetch('/api/admin/live-mail/history');
    if (!res.ok) return;
    const data = await res.json();
    liveMailHistoryState.campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
    liveMailHistoryState.sentMap = data.sentMap || { byTemplate: {}, bySubject: {} };

    renderLiveMailHistoryCampaignsList();

    if (liveMailHistoryState.campaigns.length > 0) {
      const stillExists = liveMailHistoryState.campaigns.some(
        (c) => Number(c.id) === Number(liveMailHistoryState.selectedCampaignId)
      );
      const targetId = stillExists
        ? liveMailHistoryState.selectedCampaignId
        : liveMailHistoryState.campaigns[0].id;
      await selectLiveMailHistoryCampaign(targetId);
    } else {
      liveMailHistoryState.selectedCampaignId = null;
      liveMailHistoryState.campaignDetail = null;
      renderLiveMailHistoryDetailPane();
    }

    if (typeof window !== 'undefined' && typeof window.updateLiveMailRecipientTargets === 'function') {
      window.updateLiveMailRecipientTargets();
    }
  } catch (err) {
    console.warn('loadLiveMailHistoryCampaigns error:', err);
  }
}

/**
 * Renders the Master list of sent Live Mail campaigns in #liveMailHistoryCampaignsList.
 */
export function renderLiveMailHistoryCampaignsList() {
  if (typeof document === 'undefined') return;
  const listEl = document.getElementById('liveMailHistoryCampaignsList');
  const countEl = document.getElementById('liveMailHistoryTotalCount');
  if (countEl) countEl.textContent = String(liveMailHistoryState.campaigns.length);
  if (!listEl) return;

  if (!liveMailHistoryState.campaigns.length) {
    listEl.innerHTML = '<div style="padding: 14px; color: #666; font-size: 11px; text-align: center;">Zatím nebyly odeslány žádné Live zprávy.</div>';
    return;
  }

  listEl.innerHTML = liveMailHistoryState.campaigns.map((c) => {
    const isActive = Number(c.id) === Number(liveMailHistoryState.selectedCampaignId);
    const kindIcon = c.kind === 'kiosk_single' ? '📣' : '📡';
    const totalCount = Number(c.recipient_count || 0);
    const readCount = Number(c.read_count || 0);
    const allRead = totalCount > 0 && readCount === totalCount;
    return `
      <div class="email-history-card ${isActive ? 'active' : ''}"
           tabindex="0"
           data-live-campaign-id="${c.id}"
           onclick="selectLiveMailHistoryCampaign(${c.id})">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 4px;">
          <b style="font-size: 11px; line-height: 1.25;">${kindIcon} ${escapeHtml(messageTitle(c))}</b>
        </div>
        <div style="font-size: 10px; margin-top: 3px; opacity: 0.85; display: flex; justify-content: space-between; gap: 6px;">
          <span>${escapeHtml(c.created_at || '')}</span>
          <span style="display: inline-flex; gap: 6px; align-items: center;">
            <span>✔ ${totalCount}</span>
            <span style="${allRead ? 'color: #007000; font-weight: bold;' : ''}">👁️ ${readCount}/${totalCount}</span>
          </span>
        </div>
        ${c.subject && c.template_name ? `<div style="font-size: 10px; opacity: 0.75; margin-top: 1px;">📋 ${escapeHtml(c.template_name)}</div>` : ''}
      </div>
    `;
  }).join('');
}

/**
 * Fetches and selects a single Live Mail campaign to display in the detail pane.
 * @param {number} campaignId
 * @returns {Promise<void>}
 */
export async function selectLiveMailHistoryCampaign(campaignId) {
  const detailLoadSeq = ++liveMailHistoryDetailLoadSeq;
  liveMailHistoryState.selectedCampaignId = Number(campaignId);
  renderLiveMailHistoryCampaignsList();
  try {
    const res = await apiFetch(`/api/admin/live-mail/history/${campaignId}`);
    if (!res.ok) {
      liveMailHistoryState.campaignDetail = null;
      renderLiveMailHistoryDetailPane();
      return;
    }
    const data = await res.json();
    if (detailLoadSeq !== liveMailHistoryDetailLoadSeq) return;
    liveMailHistoryState.campaignDetail = { campaign: data.campaign, recipients: data.recipients || [] };
    renderLiveMailHistoryDetailPane();
  } catch (err) {
    console.warn('selectLiveMailHistoryCampaign error:', err);
  }
}

/**
 * Renders the Detail pane for the selected Live Mail campaign.
 */
export function renderLiveMailHistoryDetailPane() {
  if (typeof document === 'undefined') return;
  const pane = document.getElementById('liveMailHistoryDetailPane');
  if (!pane) return;

  const detail = liveMailHistoryState.campaignDetail;
  if (!detail || !detail.campaign) {
    pane.innerHTML = '<div style="padding: 20px; color: #666; font-size: 11px; text-align: center;">Vyberte rozesílku ze seznamu vlevo pro zobrazení obsahu a příjemců.</div>';
    return;
  }

  const prevDetailsOpen = Boolean(document.getElementById('liveMailHistoryBodyDetails')?.open);
  const prevSearchEl = document.getElementById('liveMailHistoryRecipientSearch');
  const wasSearchFocused = Boolean(prevSearchEl && document.activeElement === prevSearchEl);
  const prevSelStart = wasSearchFocused ? prevSearchEl.selectionStart : null;
  const prevSelEnd = wasSearchFocused ? prevSearchEl.selectionEnd : null;

  const c = detail.campaign;
  const kindLabel = c.kind === 'kiosk_single' ? '📣 Kiosek vzkaz (1:1)' : '📡 Pošta Live';
  const totalCount = detail.recipients.length;
  const readCount = detail.recipients.filter((r) => r.is_read).length;
  const unreadCount = Math.max(0, totalCount - readCount);
  const readPct = totalCount > 0 ? Math.round((readCount / totalCount) * 100) : 0;
  const activeFilter = ['read', 'unread', 'all'].includes(liveMailHistoryState.readFilter)
    ? liveMailHistoryState.readFilter
    : 'all';
  const readSummaryStyle = readCount === totalCount && totalCount > 0
    ? ''
    : 'background: #eef4fb; color: #000080; border-color: #7b9ebd;';

  pane.innerHTML = `
    <div style="display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 8px;">
      <div style="background: #ece9d8; border: 1px solid #808080; padding: 8px; flex-shrink: 0;">
        <div class="email-history-detail-head" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
          <div>
            <div style="font-size: 12px; font-weight: bold; color: #000080;">${escapeHtml(messageTitle(c))}</div>
            <div style="font-size: 11px; color: #333; margin-top: 3px;">
              <b>Kdy:</b> ${escapeHtml(c.created_at || '—')} &nbsp;|&nbsp;
              <b>Odeslal:</b> ${escapeHtml(c.actor || '—')} &nbsp;|&nbsp;
              <b>Typ:</b> ${kindLabel}
              ${c.subject && c.template_name ? ` &nbsp;|&nbsp; <b>Šablona:</b> ${escapeHtml(c.template_name)}` : ''}
            </div>
            <div style="font-size: 11px; margin-top: 4px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
              <span class="badge-tag badge-green">📡 Doručeno na karty: <b>${Number(c.recipient_count || totalCount)}</b></span>
              <span id="liveMailHistoryReadSummaryBadge" class="badge-tag ${readCount === totalCount && totalCount > 0 ? 'badge-green' : ''}" style="${readSummaryStyle}">👁️ Přečteno: <b>${readCount} / ${totalCount}</b> (${readPct} %)</span>
            </div>
          </div>
          <button type="button" class="win-btn" style="color: #a00; padding: 2px 8px; font-size: 11px;" onclick="deleteLiveMailHistoryCampaign(${c.id})" title="Smazat tuto kampaň i zprávy z karet účastníků">🗑️ Smazat</button>
        </div>
      </div>

      ${typeof c.body === 'string' ? `
      <details id="liveMailHistoryBodyDetails" style="flex-shrink: 0; border: 1px solid #808080; background: #fff; padding: 4px 8px;">
        <summary style="cursor: pointer; font-size: 11px; font-weight: bold; color: #000080;">📄 Zobrazit text odeslané zprávy</summary>
        <pre style="margin: 6px 0 2px 0; padding: 6px; background: #fafafa; border: 1px inset #ddd; white-space: pre-wrap; font-family: monospace; font-size: 11px; max-height: 150px; overflow-y: auto;">${escapeHtml(c.body || '(Text šablony není uložen)')}</pre>
      </details>` : ''}

      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex-shrink: 0;">
        <label for="liveMailHistoryRecipientSearch" style="font-size: 11px; font-weight: bold;">🔍 Příjemci (${totalCount}):</label>
        <input type="text" id="liveMailHistoryRecipientSearch" class="win-input" style="flex: 1; min-width: 140px; font-size: 11px;" placeholder="Filtrovat podle jména nebo #ID..." value="${escapeHtml(liveMailHistoryState.recipientFilter)}" oninput="filterLiveMailHistoryRecipients(this.value)">
        <div style="display: flex; gap: 3px; align-items: center;">
          <button type="button" class="win-btn${activeFilter === 'all' ? ' active-preset' : ''}" data-live-read-filter="all" style="padding: 1px 6px; font-size: 10px;" onclick="setLiveMailHistoryReadFilter('all')">Všichni (${totalCount})</button>
          <button type="button" class="win-btn${activeFilter === 'read' ? ' active-preset' : ''}" data-live-read-filter="read" style="padding: 1px 6px; font-size: 10px;" onclick="setLiveMailHistoryReadFilter('read')">👁️ Přečteno (${readCount})</button>
          <button type="button" class="win-btn${activeFilter === 'unread' ? ' active-preset' : ''}" data-live-read-filter="unread" style="padding: 1px 6px; font-size: 10px;" onclick="setLiveMailHistoryReadFilter('unread')">⏳ Nepřečteno (${unreadCount})</button>
        </div>
      </div>

      <div class="win-table-container" style="flex: 1; min-height: 120px;">
        <table class="win-table">
          <thead>
            <tr>
              <th style="width: 45px; text-align: center;">ID</th>
              <th>Příjemce</th>
              <th style="width: 90px; text-align: center;">NFC</th>
              <th style="width: 115px; text-align: center;">Stav</th>
              <th style="width: 125px;">Odesláno</th>
              <th style="width: 65px; text-align: center;">Akce</th>
            </tr>
          </thead>
          <tbody id="liveMailHistoryRecipientsTbody"></tbody>
        </table>
      </div>
    </div>
  `;

  if (prevDetailsOpen) {
    const detailsEl = document.getElementById('liveMailHistoryBodyDetails');
    if (detailsEl) detailsEl.open = true;
  }

  renderLiveMailHistoryRecipientsTbody();

  if (wasSearchFocused) {
    const nextSearchEl = document.getElementById('liveMailHistoryRecipientSearch');
    if (nextSearchEl) {
      nextSearchEl.focus?.();
      if (prevSelStart !== null && prevSelEnd !== null && typeof nextSearchEl.setSelectionRange === 'function') {
        try { nextSearchEl.setSelectionRange(prevSelStart, prevSelEnd); } catch {}
      }
    }
  }
}

/**
 * Sets the read-receipt filter ('all' | 'read' | 'unread') and refreshes the recipients table.
 * @param {'all'|'read'|'unread'} filter
 */
export function setLiveMailHistoryReadFilter(filter) {
  const normalized = filter === 'read' || filter === 'unread' ? filter : 'all';
  liveMailHistoryState.readFilter = normalized;
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('[data-live-read-filter]').forEach((btn) => {
      btn.classList?.toggle?.('active-preset', btn.dataset?.liveReadFilter === normalized);
    });
  }
  renderLiveMailHistoryRecipientsTbody();
}

/**
 * Filters the recipients table in the Live Mail campaign detail pane.
 * @param {string} query
 */
export function filterLiveMailHistoryRecipients(query) {
  liveMailHistoryState.recipientFilter = String(query || '');
  renderLiveMailHistoryRecipientsTbody();
}

function renderLiveMailHistoryRecipientsTbody() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('liveMailHistoryRecipientsTbody');
  const recipients = liveMailHistoryState.campaignDetail?.recipients || [];
  if (!tbody) return;

  const readFilter = liveMailHistoryState.readFilter;
  const byReadState = readFilter === 'read'
    ? recipients.filter((r) => Boolean(r.is_read))
    : readFilter === 'unread'
      ? recipients.filter((r) => !r.is_read)
      : recipients;

  const needle = liveMailHistoryState.recipientFilter.trim().toLowerCase();
  const filtered = needle
    ? byReadState.filter((r) =>
        `${r.recipient_name || ''} ${r.reg_seq_id || r.registration_id || ''}`.toLowerCase().includes(needle)
      )
    : byReadState;

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding: 14px; color: #666;">Žádní příjemci neodpovídají hledání.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((r) => {
    const seqDisplay = r.reg_seq_id || r.registration_id || '—';
    const nfcBadge = r.has_nfc
      ? '<span class="badge-tag badge-green">🪪 Spárováno</span>'
      : '<span class="badge-tag" style="color: #666;">⚪ Čeká</span>';
    const readCell = r.is_read
      ? `<span class="badge-tag badge-green">👁️ Přečteno</span><div style="font-size: 9.5px; color: #333; margin-top: 1px;">${escapeHtml(r.read_at || '')}</div>`
      : '<span class="badge-tag" style="background: #fff8dc; color: #8a5a00; border-color: #d6b85a;">⏳ Nepřečteno</span>';
    const clickableName = r.registration_id
      ? `<a href="#" onclick="event.preventDefault(); openParticipantLiveMailHistoryTab(${Number(r.registration_id)})" style="color: #000080; text-decoration: underline;">${escapeHtml(r.recipient_name || 'Účastník')}</a>`
      : escapeHtml(r.recipient_name || '—');

    return `
      <tr data-reg-id="${r.registration_id ? Number(r.registration_id) : ''}">
        <td style="text-align: center; font-weight: bold;">${escapeHtml(String(seqDisplay))}</td>
        <td>${clickableName}</td>
        <td style="text-align: center;">${nfcBadge}</td>
        <td style="text-align: center;">${readCell}</td>
        <td style="font-size: 10px;">${escapeHtml(r.sent_at || '')}</td>
        <td style="text-align: center;">
          <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px; color: #a00;" onclick="deleteSingleLiveMailMessage(${Number(r.id)}, ${Number(r.registration_id || 0)})" title="Odebrat tuto zprávu účastníkovi">🗑️</button>
        </td>
      </tr>
    `;
  }).join('');
}

async function refreshOpenParticipantModalIfMatching(registrationId) {
  if (typeof document === 'undefined' || !registrationId) return;
  const backdrop = document.getElementById('formModalBackdrop');
  const editIdEl = document.getElementById('editRecordId');
  if (!backdrop || backdrop.style.display === 'none' || !editIdEl) return;
  if (Number(editIdEl.value) !== Number(registrationId)) return;
  try {
    const res = await apiFetch(`/api/admin/registrations/${Number(registrationId)}`);
    if (!res.ok) return;
    const rec = await res.json();
    renderParticipantLiveMailHistory(rec.live_mail_history || [], true);
  } catch {}
}

/**
 * Deletes a Live Mail campaign and withdraws its messages from participant cards.
 * @param {number} campaignId
 */
export async function deleteLiveMailHistoryCampaign(campaignId) {
  if (isDeletingLiveMailHistory) return;
  isDeletingLiveMailHistory = true;
  try {
    const res = await apiFetch(`/api/admin/live-mail/history/${campaignId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se smazat kampaň');
    showActionToast('Live kampaň odstraněna');
    await loadLiveMailHistoryCampaigns();
    if (typeof window !== 'undefined' && typeof window.loadRegistrations === 'function') {
      window.loadRegistrations(false);
    }
    const openEditId = typeof document !== 'undefined' ? Number(document.getElementById('editRecordId')?.value || 0) : 0;
    if (openEditId) await refreshOpenParticipantModalIfMatching(openEditId);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isDeletingLiveMailHistory = false;
  }
}

/**
 * Deletes a single Live Mail message from a participant and updates history & table.
 * @param {number} messageId
 * @param {number} [registrationId=0]
 */
export async function deleteSingleLiveMailMessage(messageId, registrationId = 0) {
  if (isDeletingLiveMailHistory) return;
  isDeletingLiveMailHistory = true;
  try {
    const res = await apiFetch(`/api/admin/live-mail/messages/${messageId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se smazat zprávu');
    showActionToast('Live zpráva odstraněna');
    await loadLiveMailHistoryCampaigns();
    if (typeof window !== 'undefined' && typeof window.loadRegistrations === 'function') {
      window.loadRegistrations(false);
    }
    const targetRegId = Number(data.registrationId || registrationId || 0);
    if (targetRegId) await refreshOpenParticipantModalIfMatching(targetRegId);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isDeletingLiveMailHistory = false;
  }
}

/**
 * Renders a participant's personal Live Mail history on Tab 7 of the participant edit modal.
 * Strictly hidden when canLiveMail is false (ADR-003).
 * @param {Array<object>} liveMailHistory
 * @param {boolean} canLiveMail
 */
export function renderParticipantLiveMailHistory(liveMailHistory, canLiveMail) {
  if (typeof document === 'undefined') return;
  const section = document.getElementById('participantLiveMailHistorySection');
  const listEl = document.getElementById('participantLiveMailHistoryList');
  const countEl = document.getElementById('participantLiveMailHistoryCount');
  if (!section || !listEl) return;

  if (!canLiveMail) {
    section.style.display = 'none';
    listEl.innerHTML = '';
    if (countEl) countEl.textContent = '0';
    return;
  }

  section.style.display = 'block';
  const rows = Array.isArray(liveMailHistory) ? liveMailHistory : [];
  if (countEl) countEl.textContent = String(rows.length);

  if (!rows.length) {
    listEl.innerHTML = '<div style="padding: 10px; color: #666; font-size: 11px;">Tomuto účastníkovi zatím nebyla odeslána žádná Live zpráva.</div>';
    return;
  }

  listEl.innerHTML = rows.map((item) => {
    const kindLabel = item.kind === 'kiosk_single' ? '📣 Kiosek' : '📡 Pošta Live';
    return `
      <div class="participant-email-item">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;">
          <b style="font-size: 11px; color: #000080;">${escapeHtml(messageTitle(item))}</b>
          <div style="display: flex; align-items: center; gap: 4px;">
            <span class="badge-tag badge-green">📡 Na kartě</span>
            <button type="button" class="win-btn" style="padding: 0 5px; font-size: 10px; color: #a00;" onclick="deleteSingleLiveMailMessage(${Number(item.id)}, ${Number(item.registration_id || 0)})" title="Smazat tuto Live zprávu">🗑️</button>
          </div>
        </div>
        <div style="font-size: 10px; color: #555; margin-top: 2px;">
          ${kindLabel} &nbsp;|&nbsp; <b>Kdy:</b> ${escapeHtml(item.sent_at || '')}
          ${item.template_name ? ` &nbsp;|&nbsp; <b>Šablona:</b> ${escapeHtml(item.template_name)}` : ''}
          ${item.actor ? ` &nbsp;|&nbsp; <b>Odeslal:</b> ${escapeHtml(item.actor)}` : ''}
        </div>
        ${item.body ? `
          <details style="margin-top: 4px;">
            <summary style="cursor: pointer; font-size: 10px; color: #000080;">📄 Zobrazit text Live zprávy</summary>
            <pre style="margin: 4px 0 0 0; padding: 6px; background: #fff; border: 1px inset #ccc; white-space: pre-wrap; font-family: monospace; font-size: 10px; max-height: 160px; overflow-y: auto;">${escapeHtml(item.body)}</pre>
          </details>
        ` : ''}
      </div>
    `;
  }).join('');
}

/**
 * Computes how many candidate registration IDs already received the given Live template/subject.
 * @param {{ templateKey?: string, subject?: string, candidateIds?: number[] }} [params={}]
 * @returns {number}
 */
export function countAlreadySentForLiveCompose({ templateKey = '', subject = '', candidateIds = [] } = {}) {
  if (!Array.isArray(candidateIds) || !candidateIds.length) return 0;
  const key = String(templateKey || '').trim();
  const normSubj = String(subject || '').trim().toLowerCase();
  const map = liveMailHistoryState.sentMap || { byTemplate: {}, bySubject: {} };

  let sentIds = [];
  if (key && key !== 'custom' && key !== 'general_info') {
    sentIds = map.byTemplate?.[key] || [];
  } else if (normSubj) {
    sentIds = map.bySubject?.[normSubj] || [];
  }
  if (!sentIds.length) return 0;
  const sentSet = new Set(sentIds.map(Number));
  let hits = 0;
  for (const id of candidateIds) {
    if (sentSet.has(Number(id))) hits++;
  }
  return hits;
}

/**
 * Opens a participant's edit card directly on Tab 7 (Poznámka & Pošta).
 * @param {number} recordId
 */
export function openParticipantLiveMailHistoryTab(recordId) {
  if (typeof window !== 'undefined' && typeof window.openRecordEditModal === 'function') {
    window.openRecordEditModal(recordId, 'modal-sec-notes-mail');
  }
}

function isLiveMailHistoryVisible() {
  if (typeof document === 'undefined') return false;
  const winEl = document.getElementById('adminWindow');
  const viewEl = document.getElementById('view-live-mail');
  const subtabEl = document.getElementById('live-mail-subtab-history');
  return Boolean(
    winEl && winEl.style.display !== 'none' &&
    viewEl && viewEl.style.display !== 'none' &&
    subtabEl && subtabEl.style.display !== 'none'
  );
}

function scheduleLiveMailHistoryRefresh() {
  if (!isLiveMailHistoryVisible()) return;
  if (liveMailRefreshTimer) clearTimeout(liveMailRefreshTimer);
  liveMailRefreshTimer = setTimeout(() => {
    liveMailRefreshTimer = null;
    if (!isLiveMailHistoryVisible()) return;
    loadLiveMailHistoryCampaigns().catch(() => {});
  }, 200);
}

function onLiveMailVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isLiveMailHistoryVisible()) {
    scheduleLiveMailHistoryRefresh();
  }
}

/**
 * Connects EventSource to `/api/admin/live-mail/events` for real-time read-receipt updates.
 * While the history is hidden nothing is opened; it connects once the Admin window is shown again.
 */
export function startLiveMailHistoryLiveSync() {
  if (typeof window === 'undefined') return;
  stopLiveMailHistoryLiveSync();
  liveMailSyncWanted = true;
  if (!isLiveMailHistoryVisible()) return;

  if (typeof window.EventSource === 'function') {
    try {
      const es = new window.EventSource('/api/admin/live-mail/events');
      es.addEventListener('live_mail_change', () => {
        scheduleLiveMailHistoryRefresh();
      });
      es.onerror = () => {};
      liveMailEventSource = es;
    } catch {}
  }

  if (typeof document !== 'undefined' && !liveMailVisibilityBound) {
    document.addEventListener('visibilitychange', onLiveMailVisibilityChange);
    liveMailVisibilityBound = true;
  }

  liveMailFallbackPollTimer = setInterval(() => {
    if (!isLiveMailHistoryVisible()) return;
    if (!liveMailEventSource || liveMailEventSource.readyState !== 1) {
      scheduleLiveMailHistoryRefresh();
    }
  }, 15000);
}

/**
 * Cleanly closes EventSource and clears timers when leaving Live Mail History.
 */
export function stopLiveMailHistoryLiveSync() {
  liveMailSyncWanted = false;
  pauseLiveMailHistoryLiveSync();
}

function pauseLiveMailHistoryLiveSync() {
  if (liveMailRefreshTimer) { clearTimeout(liveMailRefreshTimer); liveMailRefreshTimer = null; }
  if (liveMailFallbackPollTimer) { clearInterval(liveMailFallbackPollTimer); liveMailFallbackPollTimer = null; }
  if (liveMailEventSource) {
    try { liveMailEventSource.close(); } catch {}
    liveMailEventSource = null;
  }
  if (typeof document !== 'undefined' && liveMailVisibilityBound) {
    document.removeEventListener('visibilitychange', onLiveMailVisibilityChange);
    liveMailVisibilityBound = false;
  }
}

function resumeLiveMailHistoryLiveSync() {
  if (!liveMailSyncWanted || liveMailFallbackPollTimer || !isLiveMailHistoryVisible()) return;
  startLiveMailHistoryLiveSync();
  scheduleLiveMailHistoryRefresh();
}

onWindowLifecycle('adminWindow', { onHide: pauseLiveMailHistoryLiveSync, onShow: resumeLiveMailHistoryLiveSync });

if (typeof window !== 'undefined') {
  window.loadLiveMailHistoryCampaigns = loadLiveMailHistoryCampaigns;
  window.selectLiveMailHistoryCampaign = selectLiveMailHistoryCampaign;
  window.filterLiveMailHistoryRecipients = filterLiveMailHistoryRecipients;
  window.setLiveMailHistoryReadFilter = setLiveMailHistoryReadFilter;
  window.deleteLiveMailHistoryCampaign = deleteLiveMailHistoryCampaign;
  window.deleteSingleLiveMailMessage = deleteSingleLiveMailMessage;
  window.openParticipantLiveMailHistoryTab = openParticipantLiveMailHistoryTab;
  window.startLiveMailHistoryLiveSync = startLiveMailHistoryLiveSync;
  window.stopLiveMailHistoryLiveSync = stopLiveMailHistoryLiveSync;
}
