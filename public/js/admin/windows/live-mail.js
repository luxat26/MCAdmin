// =============================================================================
//  Win98 Admin Module: Live Mail Compose, Templates & Shared Table Variables
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import {
  initVariableFieldFocusTracking,
  insertVariableIntoField,
  insertEmailVariableSmart,
  insertLiveMailVariable,
  populateTableVariableSelects,
  onEmailTableVarSelect,
  onLiveMailTableVarSelect,
} from '../core/template-var-picker.js';
import {
  loadLiveMailHistoryCampaigns,
  countAlreadySentForLiveCompose,
  startLiveMailHistoryLiveSync,
  stopLiveMailHistoryLiveSync,
} from './live-mail-history.js';
import { knownRecipientIds, shownRecipientCount, countPairedNfc, sendToRecipients } from './mail-recipients.js';

export {
  initVariableFieldFocusTracking,
  insertVariableIntoField,
  insertEmailVariableSmart,
  insertLiveMailVariable,
  populateTableVariableSelects,
  onEmailTableVarSelect,
  onLiveMailTableVarSelect,
};

let liveMailTemplates = [];
let liveMailPreviewDebounce = null;
let currentEditingLiveTemplate = null;

/**
 * Initializes sub-tabs inside `#view-live-mail`.
 */
export function initLiveMailSubTabs() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('#liveMailSubTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#liveMailSubTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.livemailtab;
      document.querySelectorAll('.live-mail-subtab-panel').forEach((p) => (p.style.display = 'none'));
      const panel = document.getElementById(`live-mail-subtab-${target}`);
      if (panel) panel.style.display = 'flex';

      if (target === 'compose') {
        renderLiveMailPreview();
        updateLiveMailRecipientTargets();
        stopLiveMailHistoryLiveSync();
      } else if (target === 'templates') {
        renderLiveMailTemplatesList();
        stopLiveMailHistoryLiveSync();
      } else if (target === 'history') {
        loadLiveMailHistoryCampaigns();
        startLiveMailHistoryLiveSync();
      } else {
        stopLiveMailHistoryLiveSync();
      }
    });
  });
}

/**
 * Loads the Live Mail module (templates, history, variable selects, preview).
 * @returns {Promise<void>}
 */
export async function loadLiveMailModule() {
  try {
    initVariableFieldFocusTracking();
    populateTableVariableSelects();
    await Promise.all([loadLiveMailTemplates(), loadLiveMailHistoryCampaigns()]);
    updateLiveMailRecipientTargets();
    await renderLiveMailPreview();
    if (typeof document !== 'undefined') {
      const historyPanel = document.getElementById('live-mail-subtab-history');
      if (historyPanel && historyPanel.style.display !== 'none') {
        startLiveMailHistoryLiveSync();
      }
    }
  } catch (err) {
    console.error('loadLiveMailModule error:', err);
    showActionToast('Chyba načítání Pošty Live: ' + err.message, 'error');
  }
}

export async function loadLiveMailTemplates() {
  try {
    const res = await apiFetch('/api/admin/live-mail/templates');
    if (!res.ok) throw new Error('Nelze načíst Live šablony');
    const data = await res.json();
    liveMailTemplates = Array.isArray(data.templates) ? data.templates : [];

    const select = document.getElementById('liveMailTemplateSelect');
    if (select) {
      select.innerHTML = liveMailTemplates
        .map((t) => `<option value="${t.id}">${escapeHtml(t.name)} ${t.is_system ? '🔒' : ''}</option>`)
        .join('');
      if (liveMailTemplates.length) {
        onLiveMailTemplateSelect(liveMailTemplates[0].id);
      }
    }
    renderLiveMailTemplatesList();
  } catch (err) {
    console.error('loadLiveMailTemplates error:', err);
  }
}

export function onLiveMailTemplateSelect(id) {
  const tpl = liveMailTemplates.find((t) => String(t.id) === String(id));
  if (!tpl) return;
  const subjInput = document.getElementById('liveMailSubjectInput');
  const bodyInput = document.getElementById('liveMailBodyInput');
  if (subjInput) subjInput.value = tpl.subject || '';
  if (bodyInput) bodyInput.value = tpl.body || '';
  renderLiveMailPreview();
  updateLiveMailRecipientTargets();
}

export function onLiveMailContentChanged() {
  updateLiveMailRecipientTargets();
  clearTimeout(liveMailPreviewDebounce);
  liveMailPreviewDebounce = setTimeout(() => {
    renderLiveMailPreview();
  }, 300);
}

export async function renderLiveMailPreview() {
  if (typeof document === 'undefined') return;
  const previewBox = document.getElementById('liveMailLivePreview');
  if (!previewBox) return;

  const subject = document.getElementById('liveMailSubjectInput')?.value || '';
  const body = document.getElementById('liveMailBodyInput')?.value || '';
  const tplId = document.getElementById('liveMailTemplateSelect')?.value || null;
  const regs = Array.isArray(adminState.currentRegistrations) ? adminState.currentRegistrations : [];
  const selectedIds = adminState.selectedRegistrationIds instanceof Set ? adminState.selectedRegistrationIds : new Set();
  const mode = document.querySelector('input[name="liveMailTargetMode"]:checked')?.value
    || (selectedIds.size > 0 ? 'selected' : 'filtered');

  let sampleReg = null;
  if (mode === 'selected' && selectedIds.size > 0) {
    const firstSelectedId = selectedIds.values().next().value;
    sampleReg = regs.find((r) => Number(r.id) === Number(firstSelectedId)) || { id: firstSelectedId };
  } else {
    sampleReg = regs[0] || null;
  }

  try {
    const res = await apiFetch('/api/admin/live-mail/preview', {
      method: 'POST',
      body: JSON.stringify({
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: sampleReg ? sampleReg.id : null,
      }),
    });
    if (!res.ok) throw new Error('Chyba kompilace náhledu');
    const data = await res.json();
    const p = data.preview;
    if (!p) return;

    previewBox.innerHTML = `
      <div class="live-mail-preview-meta">
        <span>👤 <b>Pro:</b> ${escapeHtml(p.recipientName || 'Jan Novák')} (#${escapeHtml(String(p.seqId || '1042'))})</span>
        <span>${p.hasNfc ? '🪪 NFC spárováno' : '⚪ Zatím bez NFC'}</span>
      </div>
      <div class="live-mail-mobile-card">
        <div class="live-mail-mobile-card-head">
          <span class="live-mail-mobile-card-title">📡 ${escapeHtml(p.subject || 'Osobní vzkaz od organizátorů')}</span>
          <span class="live-mail-mobile-card-time">🕒 ${escapeHtml(p.sentAt || '')}</span>
        </div>
        <div class="live-mail-mobile-card-body">${escapeHtml(p.body || '(Prázdný text zprávy)')}</div>
      </div>
    `;
  } catch (err) {
    previewBox.innerHTML = `<span style="color:#b00;">Chyba náhledu: ${escapeHtml(err.message)}</span>`;
  }
}

const LIVE_SEND_LABELS = {
  selected: 'Odeslat Live zprávu vybraným',
  filtered: 'Odeslat Live zprávu vyfiltrovaným',
  all: 'Odeslat Live zprávu všem v databázi',
};

/** Refreshes the recipient counts and the send button. */
export function updateLiveMailRecipientTargets() {
  if (typeof document === 'undefined') return;
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(text);
  };
  const mode = document.querySelector('input[name="liveMailTargetMode"]:checked')?.value
    || (adminState.selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  for (const [key, id] of [['selected', 'liveMailTargetSelectedCount'], ['filtered', 'liveMailTargetFilteredCount'], ['all', 'liveMailTargetAllCount']]) {
    setText(id, shownRecipientCount(key, knownRecipientIds(key).length));
  }

  const candidateIds = knownRecipientIds(mode);
  const tplId = document.getElementById('liveMailTemplateSelect')?.value;
  const activeTpl = liveMailTemplates.find((t) => String(t.id) === String(tplId));
  const subj = document.getElementById('liveMailSubjectInput')?.value || activeTpl?.subject || '';
  const alreadySentCount = countAlreadySentForLiveCompose({
    templateKey: activeTpl?.key || '',
    subject: subj,
    candidateIds,
  });
  setText('liveMailSkippedCountHint', alreadySentCount > 0 ? ` (${alreadySentCount} již dostalo)` : '');
  setText('liveMailNfcSummaryHint', candidateIds.length > 0 ? `(z toho s NFC: ${countPairedNfc(candidateIds)})` : '');

  const isSkipping = Boolean(document.getElementById('liveMailSkipAlreadySent')?.checked);
  setText('liveMailSendBulkLabel', LIVE_SEND_LABELS[mode]);
  setText('liveMailSendCountBadge', shownRecipientCount(mode, candidateIds.length - (isSkipping ? alreadySentCount : 0)));
}

let isLiveMailSending = false;
let liveMailProgressHideTimer = null;
let isLiveMailTemplateMutating = false;

export async function triggerLiveMailBulkSend() {
  if (isLiveMailSending) return;
  const mode = document.querySelector('input[name="liveMailTargetMode"]:checked')?.value || 'filtered';
  const subject = document.getElementById('liveMailSubjectInput')?.value || '';
  const body = document.getElementById('liveMailBodyInput')?.value || '';
  const tplId = document.getElementById('liveMailTemplateSelect')?.value;
  const template = liveMailTemplates.find((t) => String(t.id) === String(tplId));
  const skipAlreadySent = Boolean(document.getElementById('liveMailSkipAlreadySent')?.checked);

  const btn = document.getElementById('liveMailSendBulkBtn');
  const progBox = document.getElementById('liveMailSendingProgressBar');
  const progText = document.getElementById('liveMailProgressText');
  const progPct = document.getElementById('liveMailProgressPercent');
  const progInner = document.getElementById('liveMailProgressInner');

  isLiveMailSending = true;
  if (btn) btn.disabled = true;
  if (progBox) progBox.style.display = 'block';
  if (progText) progText.textContent = 'Zjišťuji počet příjemců...';
  if (progInner) progInner.style.width = '10%';
  if (progPct) progPct.textContent = '10 %';

  try {
    const data = await sendToRecipients({
      mode,
      url: '/api/admin/live-mail/send-bulk',
      payload: { templateId: tplId, customSubject: subject, customBody: body, skipAlreadySent },
      message: { windowName: 'Pošta Live', templateName: template?.name, subject: subject.trim() || template?.subject || 'Zpráva z MC 2026' },
      onConfirmed: () => {
        if (progText) progText.textContent = 'Odesílám Live zprávy...';
        if (progInner) progInner.style.width = '40%';
        if (progPct) progPct.textContent = '40 %';
      },
    });
    if (!data || data.cancelled) {
      if (progBox) progBox.style.display = 'none';
      showActionToast(data ? 'Odeslání zrušeno, nic neodešlo' : 'Žádní účastníci k odeslání Live zprávy', data ? 'info' : 'error');
      window.loadRegistrations?.(false);
      return;
    }

    if (progInner) progInner.style.width = '100%';
    if (progPct) progPct.textContent = '100 %';

    const skippedNote = data.skipped ? ` (vynecháno ${data.skipped} duplicit)` : '';
    showActionToast(`Pošta Live: Odesláno ${data.sent} z ${data.total} účastníků${skippedNote}`);
    if (progText) progText.textContent = `Dokončeno: Odesláno ${data.sent} z ${data.total} Live zpráv${skippedNote}.`;

    await loadLiveMailHistoryCampaigns();
    window.loadRegistrations?.(false);

    clearTimeout(liveMailProgressHideTimer);
    liveMailProgressHideTimer = setTimeout(() => {
      if (progBox) progBox.style.display = 'none';
    }, 4000);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
    if (progText) progText.textContent = 'Chyba: ' + err.message;
  } finally {
    isLiveMailSending = false;
    if (btn) btn.disabled = false;
  }
}

export async function openLiveMailForSelected() {
  const perms = adminState.currentUser?.permissions || {};
  const canLiveMail = Boolean(perms.superadmin || perms.canLiveMail);
  if (!canLiveMail) {
    showActionToast('Nemáte oprávnění k modulu Pošta Live', 'error');
    return;
  }
  const selectedIds = adminState.selectedRegistrationIds instanceof Set ? adminState.selectedRegistrationIds : new Set();
  if (selectedIds.size === 0) {
    showActionToast('Nejprve vyberte alespoň jednoho účastníka', 'error');
    return;
  }

  await window.switchToTab?.('live-mail');
  const radio = document.getElementById('liveMailTargetModeSelected');
  if (radio) {
    radio.checked = true;
    updateLiveMailRecipientTargets();
  }
  renderLiveMailPreview();
  showActionToast(`Pošta Live nastavena pro ${selectedIds.size} ručně vybraných účastníků`);
}

export function renderLiveMailTemplatesList() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('liveMailTemplatesList');
  if (!container) return;

  if (!liveMailTemplates.length) {
    container.innerHTML = '<div style="padding: 10px; color: #666; font-size: 11px;">Žádné šablony.</div>';
    return;
  }

  container.innerHTML = liveMailTemplates.map((t) => `
    <div class="template-item-row ${currentEditingLiveTemplate?.id === t.id ? 'active' : ''}"
         style="padding: 5px 8px; cursor: pointer; border-bottom: 1px solid #ddd; font-size: 11px; display: flex; justify-content: space-between; align-items: center;"
         onclick="selectLiveTemplateForEdit(${t.id})">
      <div>
        <b>${escapeHtml(t.name)}</b>
        <div style="font-size: 10px; color: #666;">${escapeHtml(t.subject)}</div>
      </div>
      <div>${t.is_system ? '<span title="Systémová šablona" style="font-size: 10px;">🔒</span>' : ''}</div>
    </div>
  `).join('');

  if (!currentEditingLiveTemplate && liveMailTemplates.length) {
    selectLiveTemplateForEdit(liveMailTemplates[0].id);
  }
}

export function selectLiveTemplateForEdit(id) {
  const tpl = liveMailTemplates.find((t) => Number(t.id) === Number(id));
  if (!tpl) return;
  currentEditingLiveTemplate = tpl;

  const setVal = (elId, val) => {
    const el = document.getElementById(elId);
    if (el) el.value = val;
  };
  setVal('editLiveTplId', tpl.id);
  setVal('editLiveTplName', tpl.name || '');
  setVal('editLiveTplKey', tpl.key || '');
  setVal('editLiveTplSubject', tpl.subject || '');
  setVal('editLiveTplBody', tpl.body || '');

  const delBtn = document.getElementById('btnDeleteLiveTpl');
  if (delBtn) delBtn.style.display = tpl.is_system ? 'none' : 'inline-block';
  renderLiveMailTemplatesList();
}

export function newLiveMailTemplate() {
  currentEditingLiveTemplate = { id: '', key: '', name: 'Nová Live šablona', subject: '', body: '', is_system: 0 };
  const setVal = (elId, val) => {
    const el = document.getElementById(elId);
    if (el) el.value = val;
  };
  setVal('editLiveTplId', '');
  setVal('editLiveTplName', 'Nová Live šablona');
  setVal('editLiveTplKey', 'live_tpl_' + Date.now().toString(36));
  setVal('editLiveTplSubject', 'Aktuální informace');
  setVal('editLiveTplBody', 'Ahoj {{first_name}},\n\n...');

  const delBtn = document.getElementById('btnDeleteLiveTpl');
  if (delBtn) delBtn.style.display = 'none';
  document.getElementById('editLiveTplName')?.focus();
}

export async function saveCurrentLiveTpl() {
  if (isLiveMailTemplateMutating) return;
  const id = document.getElementById('editLiveTplId')?.value || null;
  const name = document.getElementById('editLiveTplName')?.value.trim();
  const key = document.getElementById('editLiveTplKey')?.value.trim();
  const subject = document.getElementById('editLiveTplSubject')?.value.trim();
  const body = document.getElementById('editLiveTplBody')?.value || '';

  if (!name || !subject) {
    showActionToast('Vyplňte název i předmět Live šablony', 'error');
    return;
  }

  isLiveMailTemplateMutating = true;
  try {
    const res = await apiFetch('/api/admin/live-mail/templates', {
      method: 'POST',
      body: JSON.stringify({ id: id ? Number(id) : undefined, key, name, subject, body }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání šablony');
    showActionToast('Live šablona uložena');
    await loadLiveMailTemplates();
    if (data.template) selectLiveTemplateForEdit(data.template.id);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isLiveMailTemplateMutating = false;
  }
}

export async function deleteCurrentLiveTpl() {
  const id = document.getElementById('editLiveTplId')?.value;
  if (!id) return;
  if (isLiveMailTemplateMutating) return;
  isLiveMailTemplateMutating = true;
  try {
    const res = await apiFetch(`/api/admin/live-mail/templates/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nelze smazat šablonu');
    showActionToast('Live šablona smazána');
    currentEditingLiveTemplate = null;
    await loadLiveMailTemplates();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isLiveMailTemplateMutating = false;
  }
}

if (typeof window !== 'undefined') {
  window.populateTableVariableSelects = populateTableVariableSelects;
  window.initVariableFieldFocusTracking = initVariableFieldFocusTracking;
  window.insertEmailVariableSmart = insertEmailVariableSmart;
  window.onEmailTableVarSelect = onEmailTableVarSelect;
  window.initLiveMailSubTabs = initLiveMailSubTabs;
  window.loadLiveMailModule = loadLiveMailModule;
  window.loadLiveMailTemplates = loadLiveMailTemplates;
  window.onLiveMailTemplateSelect = onLiveMailTemplateSelect;
  window.insertLiveMailVariable = insertLiveMailVariable;
  window.onLiveMailTableVarSelect = onLiveMailTableVarSelect;
  window.onLiveMailContentChanged = onLiveMailContentChanged;
  window.renderLiveMailPreview = renderLiveMailPreview;
  window.updateLiveMailRecipientTargets = updateLiveMailRecipientTargets;
  window.triggerLiveMailBulkSend = triggerLiveMailBulkSend;
  window.openLiveMailForSelected = openLiveMailForSelected;
  window.renderLiveMailTemplatesList = renderLiveMailTemplatesList;
  window.selectLiveTemplateForEdit = selectLiveTemplateForEdit;
  window.newLiveMailTemplate = newLiveMailTemplate;
  window.saveCurrentLiveTpl = saveCurrentLiveTpl;
  window.deleteCurrentLiveTpl = deleteCurrentLiveTpl;
}
