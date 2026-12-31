// =============================================================================
//  Win98 Admin Module: Email History Sub-tab & Participant Email Log Tab
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';

function isLecturerCampaign(campaign) {
  return String(campaign?.kind || '').startsWith('lecturer_');
}

function campaignTitle(c) {
  if (c?.subject) return c.subject;
  if (c?.template_name) return c.template_name;
  if (c?.kind === 'autoconfirm') return 'Automatické potvrzení';
  if (isLecturerCampaign(c)) return 'E-mail lektorovi';
  return 'Rozesílka';
}

function visibleRecipientColumns(recipients = [], campaign = null) {
  const perms = adminState?.currentUser?.permissions;
  const cols = new Set(perms?.columns || []);
  const isSuper = Boolean(perms?.superadmin);
  const canSeeLecturer = !isLecturerCampaign(campaign) || isSuper || Boolean(perms?.canCatalogs);
  const showName = (canSeeLecturer && (isSuper || cols.has('first_name') || cols.has('last_name')))
    || recipients.some((r) => 'recipient_name' in r);
  const showEmail = (canSeeLecturer && (isSuper || cols.has('email')))
    || recipients.some((r) => 'recipient_email' in r);
  return { showName, showEmail };
}

export const emailHistoryState = {
  campaigns: [],
  selectedCampaignId: null,
  campaignDetail: null,
  recipientFilter: '',
  sentMap: { byTemplate: {}, bySubject: {} },
};
let emailHistoryDetailLoadSeq = 0;
let isDeletingEmailHistory = false;

/**
 * Loads recorded email campaigns and already-sent lookup maps from the backend.
 * @returns {Promise<void>}
 */
export async function loadEmailHistoryCampaigns() {
  try {
    const res = await apiFetch('/api/admin/email/history');
    if (!res.ok) return;
    const data = await res.json();
    emailHistoryState.campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
    emailHistoryState.sentMap = data.sentMap || { byTemplate: {}, bySubject: {} };

    renderEmailHistoryCampaignsList();

    if (emailHistoryState.campaigns.length > 0) {
      const stillExists = emailHistoryState.campaigns.some(
        (c) => Number(c.id) === Number(emailHistoryState.selectedCampaignId)
      );
      const targetId = stillExists
        ? emailHistoryState.selectedCampaignId
        : emailHistoryState.campaigns[0].id;
      await selectEmailHistoryCampaign(targetId);
    } else {
      emailHistoryState.selectedCampaignId = null;
      emailHistoryState.campaignDetail = null;
      renderEmailHistoryDetailPane();
    }

    if (typeof window !== 'undefined' && typeof window.updateEmailRecipientTargets === 'function') {
      window.updateEmailRecipientTargets();
    }
  } catch (err) {
    console.warn('loadEmailHistoryCampaigns error:', err);
  }
}

/**
 * Renders the Master list of sent email campaigns in #emailHistoryCampaignsList.
 */
function renderEmailHistoryCampaignsList() {
  if (typeof document === 'undefined') return;
  const listEl = document.getElementById('emailHistoryCampaignsList');
  const countEl = document.getElementById('emailHistoryTotalCount');
  if (countEl) countEl.textContent = String(emailHistoryState.campaigns.length);
  if (!listEl) return;

  if (!emailHistoryState.campaigns.length) {
    listEl.innerHTML = '<div style="padding: 14px; color: #666; font-size: 11px; text-align: center;">Zatím nebyly odeslány žádné hromadné ani automatické e-maily.</div>';
    return;
  }

  listEl.innerHTML = emailHistoryState.campaigns.map((c) => {
    const isActive = Number(c.id) === Number(emailHistoryState.selectedCampaignId);
    const kindIcon = c.kind === 'autoconfirm' ? '🤖' : (isLecturerCampaign(c) ? '🎤' : '📨');
    const simBadge = c.simulated
      ? '<span class="email-history-sim-badge" title="Odesláno v režimu simulace">🧪 Simulace</span>'
      : '';
    return `
      <div class="email-history-card ${isActive ? 'active' : ''}"
           tabindex="0"
           data-campaign-id="${c.id}"
           onclick="selectEmailHistoryCampaign(${c.id})">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 4px;">
          <b style="font-size: 11px; line-height: 1.25;">${kindIcon} ${escapeHtml(campaignTitle(c))}</b>
          ${simBadge}
        </div>
        <div style="font-size: 10px; margin-top: 3px; opacity: 0.85; display: flex; justify-content: space-between; gap: 6px;">
          <span>${escapeHtml(c.created_at || '')}</span>
          <span>✔ ${Number(c.sent_count || 0)}/${Number(c.recipient_count || 0)}</span>
        </div>
        ${c.subject && c.template_name ? `<div style="font-size: 10px; opacity: 0.75; margin-top: 1px;">📋 ${escapeHtml(c.template_name)}</div>` : ''}
      </div>
    `;
  }).join('');
}

/**
 * Fetches and selects a single email campaign to display in the detail pane.
 * @param {number} campaignId
 * @returns {Promise<void>}
 */
export async function selectEmailHistoryCampaign(campaignId) {
  const detailLoadSeq = ++emailHistoryDetailLoadSeq;
  emailHistoryState.selectedCampaignId = Number(campaignId);
  renderEmailHistoryCampaignsList();
  try {
    const res = await apiFetch(`/api/admin/email/history/${campaignId}`);
    if (!res.ok) {
      emailHistoryState.campaignDetail = null;
      renderEmailHistoryDetailPane();
      return;
    }
    const data = await res.json();
    if (detailLoadSeq !== emailHistoryDetailLoadSeq) return;
    emailHistoryState.campaignDetail = { campaign: data.campaign, recipients: data.recipients || [] };
    renderEmailHistoryDetailPane();
  } catch (err) {
    console.warn('selectEmailHistoryCampaign error:', err);
  }
}

/**
 * Renders the Detail pane (campaign metadata, message text, and searchable recipients table).
 */
function renderEmailHistoryDetailPane() {
  if (typeof document === 'undefined') return;
  const pane = document.getElementById('emailHistoryDetailPane');
  if (!pane) return;

  const detail = emailHistoryState.campaignDetail;
  if (!detail || !detail.campaign) {
    pane.innerHTML = '<div style="padding: 20px; color: #666; font-size: 11px; text-align: center;">Vyberte rozesílku ze seznamu vlevo pro zobrazení obsahu a příjemců.</div>';
    return;
  }

  const c = detail.campaign;
  const simBadge = c.simulated
    ? '<span class="email-history-sim-badge">🧪 Simulace</span>'
    : '<span class="badge-tag badge-green">📡 Ostrý SMTP</span>';
  const kindLabel = c.kind === 'autoconfirm'
    ? '🤖 Automatické potvrzení'
    : (String(c.kind || '').startsWith('lecturer_reminder')
        ? '🎤 Upomínka lektorům'
        : (c.kind === 'lecturer_auto' || isLecturerCampaign(c) ? '🎤 Automatický e-mail lektorovi' : '📨 Hromadná pošta'));
  const { showName, showEmail } = visibleRecipientColumns(detail.recipients, c);
  const searchPlaceholder = showName || showEmail
    ? 'Filtrovat podle jména nebo e-mailu...'
    : 'Filtrovat podle ID...';

  pane.innerHTML = `
    <div style="display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 8px;">
      <div style="background: #ece9d8; border: 1px solid #808080; padding: 8px; flex-shrink: 0;">
        <div class="email-history-detail-head" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px;">
          <div>
            <div style="font-size: 12px; font-weight: bold; color: #000080;">${escapeHtml(campaignTitle(c))}</div>
            <div style="font-size: 11px; color: #333; margin-top: 3px;">
              <b>Kdy:</b> ${escapeHtml(c.created_at || '—')} &nbsp;|&nbsp;
              <b>Odeslal:</b> ${escapeHtml(c.actor || '—')} &nbsp;|&nbsp;
              <b>Typ:</b> ${kindLabel}
              ${c.subject && c.template_name ? ` &nbsp;|&nbsp; <b>Šablona:</b> ${escapeHtml(c.template_name)}` : ''}
            </div>
            <div style="font-size: 11px; margin-top: 4px; display: flex; gap: 8px; align-items: center;">
              ${simBadge}
              <span>${c.simulated ? '🧪 Simulováno (nic neodesláno)' : '✔ Odesláno'}: <b>${Number(c.sent_count || 0)}</b></span>
              ${Number(c.failed_count || 0) > 0 ? `<span style="color:#a00;">❌ Chyby: <b>${Number(c.failed_count)}</b></span>` : ''}
            </div>
          </div>
          <button type="button" class="win-btn" style="color: #a00; padding: 2px 8px; font-size: 11px;" onclick="deleteEmailHistoryCampaign(${c.id})" title="Smazat tuto kampaň z historie">🗑️ Smazat</button>
        </div>
      </div>

      ${typeof c.body === 'string' ? `
      <details style="flex-shrink: 0; border: 1px solid #808080; background: #fff; padding: 4px 8px;">
        <summary style="cursor: pointer; font-size: 11px; font-weight: bold; color: #000080;">📄 Zobrazit text odeslané zprávy</summary>
        <pre style="margin: 6px 0 2px 0; padding: 6px; background: #fafafa; border: 1px inset #ddd; white-space: pre-wrap; font-family: monospace; font-size: 11px; max-height: 150px; overflow-y: auto;">${escapeHtml(c.body || '(Text šablony není uložen)')}</pre>
      </details>` : ''}

      <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
        <label for="emailHistoryRecipientSearch" style="font-size: 11px; font-weight: bold;">🔍 Příjemci (${detail.recipients.length}):</label>
        <input type="text" id="emailHistoryRecipientSearch" class="win-input" style="flex: 1; font-size: 11px;" placeholder="${searchPlaceholder}" value="${escapeHtml(emailHistoryState.recipientFilter)}" oninput="filterEmailHistoryRecipients(this.value)">
      </div>

      <div class="win-table-container" style="flex: 1; min-height: 120px;">
        <table class="win-table">
          <thead>
            <tr>
              <th style="width: 45px; text-align: center;">ID</th>
              ${showName ? '<th>Příjemce</th>' : ''}
              ${showEmail ? '<th>E-mail</th>' : ''}
              <th style="width: 90px; text-align: center;">Stav</th>
              <th style="width: 125px;">Čas</th>
            </tr>
          </thead>
          <tbody id="emailHistoryRecipientsTbody"></tbody>
        </table>
      </div>
    </div>
  `;

  renderEmailHistoryRecipientsTbody();
}

/**
 * Filters the recipients table in the campaign detail pane without re-rendering the search input.
 * @param {string} query
 */
export function filterEmailHistoryRecipients(query) {
  emailHistoryState.recipientFilter = String(query || '');
  renderEmailHistoryRecipientsTbody();
}

function renderEmailHistoryRecipientsTbody() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('emailHistoryRecipientsTbody');
  const recipients = emailHistoryState.campaignDetail?.recipients || [];
  if (!tbody) return;

  const { showName, showEmail } = visibleRecipientColumns(recipients, emailHistoryState.campaignDetail?.campaign);
  const colSpan = 3 + (showName ? 1 : 0) + (showEmail ? 1 : 0);

  const needle = emailHistoryState.recipientFilter.trim().toLowerCase();
  const filtered = needle
    ? recipients.filter((r) =>
        `${showName ? (r.recipient_name || '') : ''} ${showEmail ? (r.recipient_email || '') : ''} ${r.reg_seq_id || r.registration_id || ''}`
          .toLowerCase()
          .includes(needle)
      )
    : recipients;

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" style="text-align:center; padding: 14px; color: #666;">Žádní příjemci neodpovídají hledání.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((r) => {
    const seqDisplay = r.reg_seq_id || r.registration_id || '—';
    const statusBadge = r.status === 'sent'
      ? (r.simulated ? '<span class="email-history-sim-badge">🧪 Simulováno</span>' : '<span class="badge-tag badge-green">✔ Odesláno</span>')
      : `<span class="badge-tag badge-red" title="${escapeHtml(r.error || '')}">❌ Chyba</span>`;
    const idCellContent = !showName && r.registration_id
      ? `<a href="#" onclick="event.preventDefault(); openParticipantMailHistoryTab(${Number(r.registration_id)})" style="color: #000080; text-decoration: underline;">${escapeHtml(String(seqDisplay))}</a>`
      : escapeHtml(String(seqDisplay));
    const clickableName = r.registration_id
      ? `<a href="#" onclick="event.preventDefault(); openParticipantMailHistoryTab(${Number(r.registration_id)})" style="color: #000080; text-decoration: underline;">${escapeHtml(r.recipient_name || 'Účastník')}</a>`
      : escapeHtml(r.recipient_name || '—');

    return `
      <tr data-reg-id="${r.registration_id ? Number(r.registration_id) : ''}">
        <td style="text-align: center; font-weight: bold;">${idCellContent}</td>
        ${showName ? `<td>${clickableName}</td>` : ''}
        ${showEmail ? `<td>${escapeHtml(r.recipient_email || '—')}</td>` : ''}
        <td style="text-align: center;">${statusBadge}</td>
        <td style="font-size: 10px;">${escapeHtml(r.sent_at || '')}</td>
      </tr>
    `;
  }).join('');
}

/**
 * Deletes a single campaign from email history.
 * @param {number} campaignId
 */
export async function deleteEmailHistoryCampaign(campaignId) {
  if (isDeletingEmailHistory) return;
  isDeletingEmailHistory = true;
  try {
    const res = await apiFetch(`/api/admin/email/history/${campaignId}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se smazat kampaň');
    showActionToast('Kampaň odstraněna z historie');
    await loadEmailHistoryCampaigns();
    if (typeof window !== 'undefined' && typeof window.loadRegistrations === 'function') {
      window.loadRegistrations(false);
    }
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isDeletingEmailHistory = false;
  }
}

/**
 * Clears all simulated email campaigns from history.
 */
export async function clearSimulatedEmailHistory() {
  if (isDeletingEmailHistory) return;
  isDeletingEmailHistory = true;
  try {
    const res = await apiFetch('/api/admin/email/history/clear-simulated', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se smazat simulované kampaně');
    const count = Number(data.deletedCount || 0);
    showActionToast(count > 0 ? `Odstraněno ${count} simulovaných kampaní` : 'Žádné simulované kampaně k odstranění');
    await loadEmailHistoryCampaigns();
    if (typeof window !== 'undefined' && typeof window.loadRegistrations === 'function') {
      window.loadRegistrations(false);
    }
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isDeletingEmailHistory = false;
  }
}

/**
 * Renders a participant's personal email history on Tab 7 of the participant edit modal.
 * Strictly hidden when canEmail is false (ADR-003).
 * @param {Array<object>} emailHistory
 * @param {boolean} canEmail
 */
export function renderParticipantEmailHistory(emailHistory, canEmail) {
  if (typeof document === 'undefined') return;
  const section = document.getElementById('participantEmailHistorySection');
  const listEl = document.getElementById('participantEmailHistoryList');
  const countEl = document.getElementById('participantEmailHistoryCount');
  if (!section || !listEl) return;

  if (!canEmail) {
    section.style.display = 'none';
    listEl.innerHTML = '';
    if (countEl) countEl.textContent = '0';
    return;
  }

  section.style.display = 'block';
  const rows = Array.isArray(emailHistory) ? emailHistory : [];
  if (countEl) countEl.textContent = String(rows.length);

  if (!rows.length) {
    listEl.innerHTML = '<div style="padding: 10px; color: #666; font-size: 11px;">Tomuto účastníkovi zatím nebyl odeslán žádný e-mail.</div>';
    return;
  }

  listEl.innerHTML = rows.map((item) => {
    const simBadge = item.simulated ? '<span class="email-history-sim-badge">🧪 Simulace</span>' : '';
    const statusBadge = item.status === 'sent'
      ? (item.simulated ? '' : '<span class="badge-tag badge-green">✔ Odesláno</span>')
      : `<span class="badge-tag badge-red" title="${escapeHtml(item.error || '')}">❌ Chyba</span>`;
    const kindLabel = item.kind === 'autoconfirm'
      ? '🤖 Auto-potvrzení'
      : (String(item.kind || '').startsWith('lecturer_') ? '🎤 E-mail lektorovi' : '📨 Pošta');

    return `
      <div class="participant-email-item">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap;">
          <b style="font-size: 11px; color: #000080;">${escapeHtml(item.subject || item.template_name || (item.kind === 'autoconfirm' ? 'Auto-potvrzení' : 'Pošta'))}</b>
          <div style="display: flex; align-items: center; gap: 4px;">
            ${simBadge}
            ${statusBadge}
          </div>
        </div>
        <div style="font-size: 10px; color: #555; margin-top: 2px;">
          ${kindLabel} &nbsp;|&nbsp; <b>Kdy:</b> ${escapeHtml(item.sent_at || '')}
          ${item.template_name ? ` &nbsp;|&nbsp; <b>Šablona:</b> ${escapeHtml(item.template_name)}` : ''}
          ${item.actor ? ` &nbsp;|&nbsp; <b>Odeslal:</b> ${escapeHtml(item.actor)}` : ''}
        </div>
        ${item.body ? `
          <details style="margin-top: 4px;">
            <summary style="cursor: pointer; font-size: 10px; color: #000080;">📄 Zobrazit text odeslaného e-mailu</summary>
            <pre style="margin: 4px 0 0 0; padding: 6px; background: #fff; border: 1px inset #ccc; white-space: pre-wrap; font-family: monospace; font-size: 10px; max-height: 160px; overflow-y: auto;">${escapeHtml(item.body)}</pre>
          </details>
        ` : ''}
      </div>
    `;
  }).join('');
}

/**
 * Computes how many candidate registration IDs have already received the given template/subject.
 * @param {{ templateKey?: string, subject?: string, candidateIds?: number[] }} [params={}]
 * @returns {number}
 */
export function countAlreadySentForCompose({ templateKey = '', subject = '', candidateIds = [] } = {}) {
  if (!Array.isArray(candidateIds) || !candidateIds.length) return 0;
  const key = String(templateKey || '').trim();
  const normSubj = String(subject || '').trim().toLowerCase();
  const map = emailHistoryState.sentMap || { byTemplate: {}, bySubject: {} };

  let sentIds = [];
  if (key && key !== 'custom') {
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
export function openParticipantMailHistoryTab(recordId) {
  if (typeof window !== 'undefined' && typeof window.openRecordEditModal === 'function') {
    window.openRecordEditModal(recordId, 'modal-sec-notes-mail');
  }
}

if (typeof window !== 'undefined') {
  window.loadEmailHistoryCampaigns = loadEmailHistoryCampaigns;
  window.selectEmailHistoryCampaign = selectEmailHistoryCampaign;
  window.filterEmailHistoryRecipients = filterEmailHistoryRecipients;
  window.deleteEmailHistoryCampaign = deleteEmailHistoryCampaign;
  window.clearSimulatedEmailHistory = clearSimulatedEmailHistory;
  window.openParticipantMailHistoryTab = openParticipantMailHistoryTab;
}
