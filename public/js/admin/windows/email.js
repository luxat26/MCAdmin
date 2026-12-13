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
            <b>Částka:</b> <span style="color:#008000; font-weight:bold;">${escapeHtml(String(data.preview.amount || '—'))} Kč</span>
          </div>
        </div>
        <div class="email-preview-rendered-body" style="background: #fdfdfd;">${sanitized}</div>
      `;
    }
  } catch (err) {
    previewBox.innerHTML = `<span style="color:#b00;">Chyba náhledu: ${escapeHtml(err.message)}</span>`;
  }
}

export function updateEmailRecipientTargets() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || (adminState.selectedRegistrationIds.size > 0 ? 'selected' : 'filtered');
  const filteredWithEmail = (adminState.currentRegistrations || []).filter((r) => r.email && r.email.trim());
  const btnCountBadge = document.getElementById('emailSendCountBadge');
  const bulkBtn = document.getElementById('emailSendBulkBtn');

  const filteredEl = document.getElementById('emailTargetFilteredCount');
  if (filteredEl) filteredEl.textContent = filteredWithEmail.length;

  const selectedCountEl = document.getElementById('emailTargetSelectedCount');
  if (selectedCountEl) selectedCountEl.textContent = adminState.selectedRegistrationIds.size;

  let count = 0;
  let candidateIds = [];
  if (mode === 'selected') {
    candidateIds = Array.from(adminState.selectedRegistrationIds);
    count = candidateIds.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu ručně vybraným (${count})`;
  } else if (mode === 'filtered') {
    candidateIds = filteredWithEmail.map((r) => r.id);
    count = candidateIds.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu vyfiltrovaným (${count})`;
  } else if (mode === 'all') {
    candidateIds = filteredWithEmail.map((r) => r.id);
    count = adminState.lastTotalMatchedRows || adminState.currentRegistrations.length;
    if (bulkBtn) bulkBtn.textContent = `🚀 Odeslat zprávu všem v databázi (${count})`;
  } else {
    count = 1;
    if (bulkBtn) bulkBtn.textContent = `✉️ Odeslat zkušební test (1)`;
  }

  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const activeTpl = emailTemplates.find((t) => String(t.id) === String(tplId));
  const subj = document.getElementById('emailSubjectInput')?.value || activeTpl?.subject || '';
  const alreadySentCount = mode === 'single'
    ? 0
    : countAlreadySentForCompose({ templateKey: activeTpl?.key || '', subject: subj, candidateIds });
  const hintEl = document.getElementById('emailSkippedCountHint');
  if (hintEl) {
    hintEl.textContent = alreadySentCount > 0 ? ` (${alreadySentCount} již dostalo)` : '';
  }

  if (btnCountBadge) btnCountBadge.textContent = count;
}

export async function sendTestEmailDirect() {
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
    const res = await apiFetch('/api/admin/email/test', {
      method: 'POST',
      body: JSON.stringify({
        targetEmail,
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        registrationId: activeReg ? activeReg.id : null
      })
    });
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

export async function triggerBulkSend() {
  const mode = document.querySelector('input[name="emailTargetMode"]:checked')?.value || 'filtered';
  if (mode === 'single') {
    return sendTestEmailDirect();
  }

  let recipientIds = [];
  if (mode === 'selected') {
    recipientIds = Array.from(adminState.selectedRegistrationIds);
  } else if (mode === 'filtered') {
    recipientIds = (adminState.currentRegistrations || [])
      .filter((r) => r.email && r.email.trim())
      .map((r) => r.id);
  } else {
    try {
      const formParam = adminState.currentFormId ? `&formId=${adminState.currentFormId}` : '';
      const res = await apiFetch(`/api/admin/registrations?pageSize=10000&columns=id,email${formParam}`);
      if (res.ok) {
        const d = await res.json();
        recipientIds = (d.rows || []).filter((r) => r.email && r.email.trim()).map((r) => r.id);
      }
    } catch {
      recipientIds = (adminState.currentRegistrations || []).filter((r) => r.email).map((r) => r.id);
    }
  }

  if (!recipientIds.length) {
    showActionToast('Žádní účastníci k odeslání e-mailu', 'error');
    return;
  }

  const subject = document.getElementById('emailSubjectInput')?.value || '';
  const body = document.getElementById('emailBodyInput')?.value || '';
  const tplId = document.getElementById('emailTemplateSelect')?.value;
  const skipAlreadySent = Boolean(document.getElementById('emailSkipAlreadySent')?.checked);

  const btn = document.getElementById('emailSendBulkBtn');
  const progBox = document.getElementById('emailSendingProgressBar');
  const progText = document.getElementById('emailProgressText');
  const progPct = document.getElementById('emailProgressPercent');
  const progInner = document.getElementById('emailProgressInner');

  if (btn) btn.disabled = true;
  if (progBox) progBox.style.display = 'block';
  if (progText) progText.textContent = `Odesílám e-maily příjemcům (${recipientIds.length})...`;
  if (progInner) progInner.style.width = '30%';
  if (progPct) progPct.textContent = '30 %';

  try {
    const res = await apiFetch('/api/admin/email/send-bulk', {
      method: 'POST',
      body: JSON.stringify({
        recipientIds,
        templateId: tplId,
        customSubject: subject,
        customBody: body,
        skipAlreadySent
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při hromadném odesílání');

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

    setTimeout(() => {
      if (progBox) progBox.style.display = 'none';
    }, 4000);
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
    if (progText) progText.textContent = 'Chyba: ' + err.message;
  } finally {
    if (btn) btn.disabled = false;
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
  const id = document.getElementById('editTplId')?.value || null;
  const name = document.getElementById('editTplName')?.value.trim();
  const key = document.getElementById('editTplKey')?.value.trim();
  const subject = document.getElementById('editTplSubject')?.value.trim();
  const body = document.getElementById('editTplBody')?.value || '';

  if (!name || !subject) {
    showActionToast('Vyplňte název i předmět šablony', 'error');
    return;
  }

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
  }
}

export async function deleteCurrentTpl() {
  const id = document.getElementById('editTplId')?.value;
  if (!id) return;
  try {
    const res = await apiFetch(`/api/admin/email/templates/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Nelze smazat šablonu');

    showActionToast('Šablona smazána');
    currentEditingTemplate = null;
    await loadEmailTemplates();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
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
