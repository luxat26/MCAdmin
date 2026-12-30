// =============================================================================
//  Win98 Admin Module: Pošta a e-maily (Compose, Šablony, Nastavení SMTP)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, adminState } from '../core/index.js';
import {
  populateTableVariableSelects,
  initVariableFieldFocusTracking,
  insertEmailVariableSmart,
} from '../core/template-var-picker.js';
import { loadEmailHistoryCampaigns, countAlreadySentForCompose } from './email-history.js';
import { emailSettingsState, updateEmailSimulationBadge, loadEmailSettingsForm } from './email-settings.js';
import { knownRecipientIds, shownRecipientCount, sendToRecipients, fetchOrExplain } from './mail-recipients.js';

let emailTemplates = [];
let emailPreviewDebounce = null;
let currentEditingTemplate = null;

export function initEmailSubTabs() {
  document.querySelectorAll('#emailSubTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#emailSubTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.emailtab;
      document.querySelectorAll('.email-subtab-panel').forEach((p) => (p.style.display = 'none'));
      const p = document.getElementById(`email-subtab-${target}`);
      if (p) p.style.display = 'flex';

      if (target === 'compose') {
        renderEmailPreview();
        updateEmailRecipientTargets();
      } else if (target === 'templates') {
        renderEmailTemplatesList();
      } else if (target === 'history') {
        loadEmailHistoryCampaigns();
      } else if (target === 'settings') {
        loadEmailSettingsForm();
      }
    });
  });
}

export async function loadEmailModule() {
  try {
    populateTableVariableSelects();
    initVariableFieldFocusTracking();
    const cfgRes = await apiFetch('/api/admin/email/config');
    if (cfgRes.ok) {
      const cfgData = await cfgRes.json();
      emailSettingsState.config = cfgData.config || {};
      updateEmailSimulationBadge();
      loadEmailSettingsForm();
    }

    await Promise.all([loadEmailTemplates(), loadEmailHistoryCampaigns()]);
    updateEmailRecipientTargets();

    const testInput = document.getElementById('emailTestTargetInput');
    if (testInput && !testInput.value && adminState.currentUser?.email) {
      testInput.value = adminState.currentUser.email;
    }

    await renderEmailPreview();
  } catch (err) {
    console.error('loadEmailModule error:', err);
    showActionToast('Chyba načítání pošty: ' + err.message, 'error');
  }
}

let pendingTemplateKey = '';
let emailProgressHideTimer = null;
let isEmailTemplateMutating = false;

async function loadEmailTemplates() {
  try {
    const res = await apiFetch('/api/admin/email/templates');
    if (!res.ok) throw new Error('Nelze načíst šablony');
    const data = await res.json();
    emailTemplates = data.templates || [];

    const select = document.getElementById('emailTemplateSelect');
    if (select) {
      const prevId = select.value;
      // Šablony e-mailů lektorům (upomínka, automatické e-maily) nepatří do hromadné pošty účastníkům.
      const offered = emailTemplates.filter((t) => !String(t.key || '').startsWith('lecturer_'));
      select.innerHTML = offered.map((t) => `
        <option value="${t.id}">${escapeHtml(t.name)} ${t.is_system ? '🔒' : ''}</option>
      `).join('');

      // Předvýběr z Plateb přežije souběžné načtení šablon; jinak zachovat dosavadní volbu.
      const pending = pendingTemplateKey ? emailTemplates.find((t) => t.key === pendingTemplateKey) : null;
      pendingTemplateKey = '';
      const chosen = pending || offered.find((t) => String(t.id) === String(prevId)) || offered[0];
      if (chosen) {
        select.value = String(chosen.id);
        onEmailTemplateSelect(chosen.id);
      }
    }

    renderEmailTemplatesList();
  } catch (err) {
    console.error('loadEmailTemplates error:', err);
  } finally {
    pendingTemplateKey = '';
  }
}

export function onEmailTemplateSelect(id) {
  const tpl = emailTemplates.find((t) => String(t.id) === String(id));
  if (!tpl) return;
  const subjInput = document.getElementById('emailSubjectInput');
  const bodyInput = document.getElementById('emailBodyInput');
  if (subjInput) subjInput.value = tpl.subject || '';
  if (bodyInput) bodyInput.value = tpl.body || '';
  renderEmailPreview();
  updateEmailRecipientTargets();
}

/** Preselects the template with the given key (Platby → Do Pošty); returns false when it does not exist. */
export async function preselectEmailTemplateByKey(key) {
  if (!key) return false;
  // Případné právě běžící loadEmailTemplates() (přepnutí na záložku Pošta) šablonu použije také.
  pendingTemplateKey = key;
  if (!emailTemplates.length) await loadEmailTemplates();
  const tpl = emailTemplates.find((t) => t.key === key);
  const select = document.getElementById('emailTemplateSelect');
  if (!tpl || !select) return false;
  select.value = String(tpl.id);
  onEmailTemplateSelect(tpl.id);
  return true;
}

export function insertEmailVariable(varName) {
  insertEmailVariableSmart(varName);
}

export function onEmailContentChanged() {
  updateEmailRecipientTargets();
  clearTimeout(emailPreviewDebounce);
  emailPreviewDebounce = setTimeout(() => {
    renderEmailPreview();
  }, 300);
}

function extractEmailBodyForPreview(html) {
  if (!html) return '';
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return bodyMatch ? bodyMatch[1].trim() : html;
}

export async function renderEmailPreview() {
  const previewBox = document.getElementById('emailLivePreview');
  if (!previewBox) return;

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const select = document.getElementById('emailTemplateSelect');
  const tplId = select ? select.value : null;

  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || (adminState.selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  let sampleReg = null;
  if (mode === 'selected' && adminState.selectedRegistrationIds.size > 0) {
    const firstSelectedId = adminState.selectedRegistrationIds.values().next().value;
    sampleReg = (adminState.currentRegistrations || []).find((r) => Number(r.id) === Number(firstSelectedId)) || { id: firstSelectedId };
  } else {
    sampleReg = (adminState.currentRegistrations || []).find((r) => r.email && r.email.trim());
  }

  try {
    const res = await apiFetch('/api/admin/email/preview', {
      method: 'POST',
      body: JSON.stringify({
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: sampleReg ? sampleReg.id : null
      })
    });
    if (!res.ok) throw new Error('Chyba kompilace náhledu');
    const data = await res.json();
    if (data.ok && data.preview) {
      const sanitized = extractEmailBodyForPreview(data.preview.html);
      previewBox.innerHTML = `
        <div style="border-bottom: 1px solid #ccc; padding-bottom: 6px; margin-bottom: 8px; flex-shrink: 0;">
          <div><b>Předmět:</b> ${escapeHtml(data.preview.subject)}</div>
          <div style="font-size: 11px; color: #666; margin-top: 3px;">
            <b>Pro:</b> ${escapeHtml(data.preview.to || 'jan.novak@example.cz')} &nbsp;|&nbsp;
            <b>Variabilní symbol:</b> <span style="color:#000080; font-weight:bold;">${escapeHtml(data.preview.vs || '—')}</span> &nbsp;|&nbsp;
            <b>Částka:</b> <span style="color:#008000; font-weight:bold;">${escapeHtml(String(data.preview.amount ?? '') || '—')} Kč</span>
          </div>
        </div>
        <div class="email-preview-rendered-body" style="background: #fdfdfd;">${sanitized}</div>
      `;
    }
  } catch (err) {
    previewBox.innerHTML = `<span style="color:#b00;">Chyba náhledu: ${escapeHtml(err.message)}</span>`;
  }
}

const SEND_LABELS = {
  selected: 'Odeslat zprávu ručně vybraným',
  filtered: 'Odeslat zprávu vyfiltrovaným',
  all: 'Odeslat zprávu všem v databázi',
  single: 'Odeslat zkušební test',
};

/** Refreshes the recipient counts and the send button. */
export function updateEmailRecipientTargets() {
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || (adminState.selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  setText('emailTargetSelectedCount', adminState.selectedRegistrationIds.size);
  setText('emailTargetFilteredCount', shownRecipientCount('filtered', knownRecipientIds('filtered', { needsEmail: true }).length));
  setText('emailTargetAllCount', shownRecipientCount('all', knownRecipientIds('all', { needsEmail: true }).length));

  const candidateIds = mode === 'single' ? [] : knownRecipientIds(mode, { needsEmail: true });
  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const activeTpl = emailTemplates.find((t) => String(t.id) === String(tplId));
  const subj = document.getElementById('emailSubjectInput')?.value || activeTpl?.subject || '';
  const alreadySentCount = countAlreadySentForCompose({ templateKey: activeTpl?.key || '', subject: subj, candidateIds });
  setText('emailSkippedCountHint', alreadySentCount > 0 ? ` (${alreadySentCount} již dostalo)` : '');

  const isSkipping = Boolean(document.getElementById('emailSkipAlreadySent')?.checked);
  const count = mode === 'single' ? 1 : shownRecipientCount(mode, candidateIds.length - (isSkipping ? alreadySentCount : 0));
  setText('emailSendBulkIcon', mode === 'single' ? '✉️' : '🚀');
  setText('emailSendBulkLabel', SEND_LABELS[mode]);
  setText('emailSendCountBadge', count);
}

let isEmailSending = false;

/** Runs one send at a time; both send buttons are locked before the first request leaves. */
async function withEmailSendLock(send) {
  if (isEmailSending) return;
  isEmailSending = true;
  const buttons = ['emailSendBulkBtn', 'emailTestSendBtn'].map((id) => document.getElementById(id)).filter(Boolean);
  buttons.forEach((btn) => (btn.disabled = true));
  try {
    await send();
  } finally {
    isEmailSending = false;
    buttons.forEach((btn) => (btn.disabled = false));
  }
}

export function sendTestEmailDirect() {
  return withEmailSendLock(sendTestEmail);
}

export async function triggerBulkSend() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || 'filtered';
  return withEmailSendLock(() => (mode === 'single' ? sendTestEmail() : sendBulkEmail(mode)));
}

async function sendTestEmail() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || 'filtered';
  const filteredWithEmail = (adminState.currentRegistrations || []).filter((r) => r.email && r.email.trim());
  let activeReg = null;

  if (mode === 'selected' && adminState.selectedRegistrationIds.size > 0) {
    const firstSelectedId = adminState.selectedRegistrationIds.values().next().value;
    activeReg = (adminState.currentRegistrations || []).find((r) => Number(r.id) === Number(firstSelectedId)) || { id: firstSelectedId };
  } else {
    activeReg = filteredWithEmail.length > 0 ? filteredWithEmail[0] : null;
  }

  const targetInput = document.getElementById('emailTestTargetInput');
  let targetEmail = targetInput?.value.trim();

  // Pokud je pole prázdné, zkusíme použít e-mail vybraného/vyfiltrovaného účastníka
  if (!targetEmail && activeReg?.email) {
    targetEmail = activeReg.email.trim();
    if (targetInput) targetInput.value = targetEmail;
  }

  if (!targetEmail || !targetEmail.includes('@')) {
    showActionToast('Zadejte platný testovací e-mail', 'error');
    targetInput?.focus();
    return;
  }

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const tplId = document.getElementById('emailTemplateSelect')?.value;

  showActionToast('Odesílám testovací e-mail...');

  try {
    const res = await fetchOrExplain('/api/admin/email/test', {
      method: 'POST',
      body: JSON.stringify({
        targetEmail,
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: activeReg ? activeReg.id : null
      })
    }, 'Server neodpověděl, zkušební e-mail možná neodešel');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při odesílání testu');

    showActionToast(data.simulated
      ? `Zkušební e-mail simulován pro ${targetEmail}`
      : `Zkušební e-mail úspěšně odeslán na ${targetEmail}!`
    );
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

async function sendBulkEmail(mode) {
  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const template = emailTemplates.find((t) => String(t.id) === String(tplId));
  const skipAlreadySent = Boolean(document.getElementById('emailSkipAlreadySent')?.checked);

  const progBox = document.getElementById('emailSendingProgressBar');
  const progText = document.getElementById('emailProgressText');
  const progPct = document.getElementById('emailProgressPercent');
  const progInner = document.getElementById('emailProgressInner');

  if (progBox) progBox.style.display = 'block';
  if (progText) progText.textContent = 'Zjišťuji počet příjemců...';
  if (progInner) progInner.style.width = '10%';
  if (progPct) progPct.textContent = '10 %';

  try {
    const data = await sendToRecipients({
      mode,
      needsEmail: true,
      url: '/api/admin/email/send-bulk',
      payload: { templateId: tplId, customSubject: subject, customBody: body, skipAlreadySent },
      message: { windowName: 'Pošta', templateName: template?.name, subject: subject || template?.subject || 'Zpráva z MC 2026' },
      onConfirmed: () => {
        if (progText) progText.textContent = 'Odesílám e-maily...';
        if (progInner) progInner.style.width = '30%';
        if (progPct) progPct.textContent = '30 %';
      },
    });
    if (!data || data.cancelled) {
      if (progBox) progBox.style.display = 'none';
      showActionToast(data ? 'Odeslání zrušeno, nic neodešlo' : 'Žádní účastníci k odeslání e-mailu', data ? 'info' : 'error');
      window.loadRegistrations?.(false);
      return;
    }

    if (progInner) progInner.style.width = '100%';
    if (progPct) progPct.textContent = '100 %';

    const skippedNote = data.skipped ? ` (vynecháno ${data.skipped} duplicit)` : '';
    const doneText = data.simulated
      ? `🧪 Simulace – nic neodesláno: simulováno ${data.sent} z ${data.total}`
      : `Odesláno ${data.sent} z ${data.total}`;
    showActionToast(`Hromadná pošta: ${doneText} příjemců${skippedNote}`);
    if (progText) progText.textContent = `Dokončeno: ${doneText} zpráv${skippedNote}.`;

    await loadEmailHistoryCampaigns();
    window.loadRegistrations?.(false);

      clearTimeout(emailProgressHideTimer);
      emailProgressHideTimer = setTimeout(() => {
      if (progBox) progBox.style.display = 'none';
    }, 4000);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
    if (progText) progText.textContent = 'Chyba: ' + err.message;
  }
}

export function renderEmailTemplatesList() {
  const container = document.getElementById('emailTemplatesList');
  if (!container) return;

  if (!emailTemplates.length) {
    container.innerHTML = '<div style="padding: 10px; color: #666; font-size: 11px;">Žádné šablony.</div>';
    return;
  }

  container.innerHTML = emailTemplates.map((t) => `
    <div class="template-item-row ${currentEditingTemplate?.id === t.id ? 'active' : ''}"
         style="padding: 5px 8px; cursor: pointer; border-bottom: 1px solid #ddd; font-size: 11px; display: flex; justify-content: space-between; align-items: center;"
         onclick="selectTemplateForEdit(${t.id})">
      <div>
        <b>${escapeHtml(t.name)}</b>
        <div style="font-size: 10px; color: #666;">${escapeHtml(t.subject)}</div>
      </div>
      <div>${t.is_system ? '<span title="Systémová šablona" style="font-size: 10px;">🔒</span>' : ''}</div>
    </div>
  `).join('');

  if (!currentEditingTemplate && emailTemplates.length) {
    selectTemplateForEdit(emailTemplates[0].id);
  }
}

export function selectTemplateForEdit(id) {
  const tpl = emailTemplates.find((t) => Number(t.id) === Number(id));
  if (!tpl) return;
  currentEditingTemplate = tpl;

  const idEl = document.getElementById('editTplId');
  const nameEl = document.getElementById('editTplName');
  const keyEl = document.getElementById('editTplKey');
  const subjEl = document.getElementById('editTplSubject');
  const bodyEl = document.getElementById('editTplBody');

  if (idEl) idEl.value = tpl.id;
  if (nameEl) nameEl.value = tpl.name || '';
  if (keyEl) keyEl.value = tpl.key || '';
  if (subjEl) subjEl.value = tpl.subject || '';
  if (bodyEl) bodyEl.value = tpl.body || '';

  const delBtn = document.getElementById('btnDeleteTpl');
  if (delBtn) {
    delBtn.style.display = tpl.is_system ? 'none' : 'inline-block';
  }

  document.querySelectorAll('#emailTemplatesList .template-item-row').forEach((r) => r.classList.remove('active'));
  document.querySelector(`#emailTemplatesList .template-item-row[onclick*="(${Number(id)})"]`)?.classList.add('active');
}

export function newEmailTemplate() {
  currentEditingTemplate = { id: '', key: '', name: 'Nová šablona', subject: '', body: '', is_system: 0 };
  const idEl = document.getElementById('editTplId');
  const nameEl = document.getElementById('editTplName');
  const keyEl = document.getElementById('editTplKey');
  const subjEl = document.getElementById('editTplSubject');
  const bodyEl = document.getElementById('editTplBody');

  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = 'Nová šablona';
  if (keyEl) keyEl.value = 'tpl_' + Date.now().toString(36);
  if (subjEl) subjEl.value = 'Předmět zprávy';
  if (bodyEl) bodyEl.value = 'Dobrý den {{first_name}},\n\n...';

  const delBtn = document.getElementById('btnDeleteTpl');
  if (delBtn) delBtn.style.display = 'none';
  document.getElementById('editTplName')?.focus();
}

export async function saveCurrentTpl() {
  if (isEmailTemplateMutating) return;
  const id = document.getElementById('editTplId')?.value || null;
  const name = document.getElementById('editTplName')?.value.trim();
  const key = document.getElementById('editTplKey')?.value.trim();
  const subject = document.getElementById('editTplSubject')?.value.trim();
  const body = document.getElementById('editTplBody')?.value || '';

  if (!name || !subject) {
    showActionToast('Vyplňte název i předmět šablony', 'error');
    return;
  }

  isEmailTemplateMutating = true;
  try {
    const res = await apiFetch('/api/admin/email/templates', {
      method: 'POST',
      body: JSON.stringify({ id: id ? Number(id) : undefined, key, name, subject, body })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání šablony');

    showActionToast('Šablona uložena');
    await loadEmailTemplates();
    if (data.template) selectTemplateForEdit(data.template.id);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isEmailTemplateMutating = false;
  }
}

export async function deleteCurrentTpl() {
  const id = document.getElementById('editTplId')?.value;
  if (!id) return;
  if (isEmailTemplateMutating) return;
  isEmailTemplateMutating = true;
  try {
    const res = await apiFetch(`/api/admin/email/templates/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nelze smazat šablonu');

    showActionToast('Šablona smazána');
    currentEditingTemplate = null;
    await loadEmailTemplates();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    isEmailTemplateMutating = false;
  }
}

if (typeof window !== 'undefined') {
  window.initEmailSubTabs = initEmailSubTabs;
  window.loadEmailModule = loadEmailModule;
  window.onEmailTemplateSelect = onEmailTemplateSelect;
  window.insertEmailVariable = insertEmailVariable;
  window.onEmailContentChanged = onEmailContentChanged;
  window.renderEmailPreview = renderEmailPreview;
  window.updateEmailRecipientTargets = updateEmailRecipientTargets;
  window.sendTestEmailDirect = sendTestEmailDirect;
  window.triggerBulkSend = triggerBulkSend;
  window.renderEmailTemplatesList = renderEmailTemplatesList;
  window.selectTemplateForEdit = selectTemplateForEdit;
  window.newEmailTemplate = newEmailTemplate;
  window.saveCurrentTpl = saveCurrentTpl;
  window.deleteCurrentTpl = deleteCurrentTpl;
}
