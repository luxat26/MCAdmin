// =============================================================================
//  Win98 Admin Module: Formulář registrace (úprava a nová registrace)
// =============================================================================

import { apiFetch, showActionToast, openModal, closeModal, hideWinHoverTooltip, adminState, getColumnsForForm } from '../core/index.js';
import { loadFormFieldOptions } from './forms-manager.js';
import { renderParticipantEmailHistory } from './email-history.js';
import { renderParticipantLiveMailHistory } from './live-mail-history.js';
import { renderRecordForm, diffRecordValues, recordInputId, recordInputError } from './record-form-builder.js';

function getCurrentAdminFormObj() {
  const forms = adminState.adminForms || [];
  return forms.find((f) => f.id === Number(adminState.currentFormId)) || forms[0] || null;
}

/** Values of the rendered field inputs right after opening; saving sends only what differs. */
let initialFieldValues = {};
let renderedFieldKeys = [];
let renderedFormId = null;

function readFieldValues() {
  const values = {};
  for (const key of renderedFieldKeys) {
    const input = document.getElementById(recordInputId(key));
    if (!input) continue;
    values[key] = input.type === 'checkbox' ? (input.checked ? 'Ano' : 'Ne') : input.value.trim();
  }
  return values;
}

/** Renders tabs 1–6 of the record modal from the live SSOT columns (issue #164). */
function renderRecordFields(record, { canEdit, formId = adminState.currentFormId }) {
  document.querySelectorAll('#recordEditForm .modal-form-data-tab, #recordEditForm .modal-form-data-panel').forEach((el) => el.remove());
  const { tabsHtml, panelsHtml, fieldKeys } = renderRecordForm({
    columns: getColumnsForForm(formId),
    allowedKeys: adminState.availableColumns || [],
    groupLabels: adminState.metaGroups || {},
    record,
    canEdit,
  });
  document.getElementById('modalTabNotesMail')?.insertAdjacentHTML('beforebegin', tabsHtml);
  document.getElementById('modal-sec-notes-mail')?.insertAdjacentHTML('beforebegin', panelsHtml);
  renderedFieldKeys = fieldKeys;
  renderedFormId = formId;
  setFormError('');
  initialFieldValues = readFieldValues();
}

function switchModalTab(tab) {
  if (!tab) return;
  document.querySelectorAll('#modalFormTabs .win-tab').forEach((t) => t.classList.toggle('active', t === tab));
  document.querySelectorAll('#recordEditForm .modal-form-tab-panel').forEach((p) => (p.style.display = 'none'));
  const panel = document.getElementById(tab.dataset.modaltab);
  if (panel) panel.style.display = 'block';
}

export function initModalFormTabs() {
  // Delegated: tabs 1–6 are re-rendered on every open.
  document.getElementById('modalFormTabs')?.addEventListener('click', (e) => {
    const tab = e.target.closest('.win-tab');
    if (tab) switchModalTab(tab);
  });
}

export async function openNewRegistrationModal() {
  const form = document.getElementById('recordEditForm');
  if (form) form.reset();

  const curForm = getCurrentAdminFormObj();
  const targetFormId = Number(adminState.currentFormId || curForm?.id || adminState.currentEditionFormId || 1);
  if (!adminState.fieldOptionsByForm?.[targetFormId]) {
    await loadFormFieldOptions(targetFormId);
  }
  document.getElementById('editRecordId').value = '';
  document.getElementById('formModalTitle').textContent = `Formulář – Nová registrace účastníka [${curForm?.title || 'Hlavní registrace'}]`;
  document.getElementById('saveRecordBtn').innerHTML = '<span>➕ Vytvořit registraci</span>';
  const saveBtn = document.getElementById('saveRecordBtn');
  if (saveBtn) saveBtn.disabled = false;

  renderRecordFields({}, { canEdit: true, formId: targetFormId });
  const noteInput = document.getElementById('m_internal_note');
  if (noteInput) noteInput.disabled = false;

  renderParticipantEmailHistory([], false);
  renderParticipantLiveMailHistory([], false);
  switchModalTab(document.querySelector('#modalFormTabs .win-tab'));

  openModal('formModalBackdrop');

  const firstInput = document.querySelector('#recordEditForm .modal-form-data-panel input:not([type="checkbox"]), #recordEditForm .modal-form-data-panel select');
  if (firstInput) setTimeout(() => firstInput.focus(), 50);
}

export async function openRecordEditModal(recordId, initialTabId = null, options = {}) {
  hideWinHoverTooltip();
  try {
    const res = await apiFetch(`/api/admin/registrations/${recordId}`);
    if (!res.ok) throw new Error('Nelze načíst záznam');
    const rec = await res.json();
    const displayId = rec.seq_id || recordId;

    document.getElementById('editRecordId').value = recordId;
    document.getElementById('formModalTitle').textContent = `Formulář – Úprava registrace #${displayId} [${rec.first_name || ''} ${rec.last_name || ''}]`;
    document.getElementById('saveRecordBtn').innerHTML = '<span>💾 Uložit změny do DB a Sheets</span>';

    const canEdit = Boolean(adminState.currentUser?.permissions?.canEdit || adminState.currentUser?.permissions?.superadmin);
    const targetFormId = Number(rec.form_id || adminState.currentFormId || adminState.currentEditionFormId || 1);
    if (!adminState.fieldOptionsByForm?.[targetFormId]) {
      await loadFormFieldOptions(targetFormId);
    }
    renderRecordFields(rec, { canEdit, formId: targetFormId });
    const noteInput = document.getElementById('m_internal_note');
    if (noteInput) {
      noteInput.value = rec.internal_note ?? '';
      noteInput.disabled = !canEdit;
    }

    const saveBtn = document.getElementById('saveRecordBtn');
    if (saveBtn) saveBtn.disabled = !canEdit;

    const canSeeEmailHistory = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
    renderParticipantEmailHistory(rec.email_history || [], canSeeEmailHistory);
    const canSeeLiveMailHistory = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
    renderParticipantLiveMailHistory(rec.live_mail_history || [], canSeeLiveMailHistory);

    const targetTab = initialTabId
      ? document.querySelector(`#modalFormTabs [data-modaltab="${initialTabId}"]`)
      : document.querySelector('#modalFormTabs .win-tab');
    switchModalTab(targetTab || document.querySelector('#modalFormTabs .win-tab'));

    openModal('formModalBackdrop');
    if (options?.focusNote && canEdit) {
      setTimeout(() => document.getElementById('m_internal_note')?.focus(), 40);
    }
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export function closeFormModal() {
  closeModal('formModalBackdrop');
}

/** Potvrzení uložení; varování serveru (např. termín nad kapacitu) zobrazí déle. */
function showSavedToast(text, warnings) {
  if (warnings?.length) showActionToast(`${text}. ${warnings.join(' ')}`, 'warning');
  else showActionToast(text);
}

/** Save error above the tab body: stays visible on every tab until the next save or open. */
function setFormError(text) {
  const box = document.getElementById('recordFormError');
  if (box) box.textContent = text;
}

/** Fields the browser cannot read (`{ key: message }`, same shape as the server errors). */
function readInputErrors() {
  const errors = {};
  for (const key of renderedFieldKeys) {
    const message = recordInputError(document.getElementById(recordInputId(key)));
    if (message) errors[key] = message;
  }
  return errors;
}

/** Shows field errors and opens the tab with the first of them. */
function showFieldErrors(errors) {
  setFormError(formatFieldErrors(errors));
  const firstKey = renderedFieldKeys.find((key) => errors[key]);
  const input = firstKey ? document.getElementById(recordInputId(firstKey)) : null;
  const panel = input?.closest('.modal-form-tab-panel');
  if (!panel) return;
  switchModalTab(document.querySelector(`#modalFormTabs [data-modaltab="${panel.id}"]`));
  input.focus({ preventScroll: true });
  input.scrollIntoView({ block: 'center' }); // not under the sticky error box on a phone
}

/** Field errors with field labels: the field may sit in a tab that is not visible. */
function formatFieldErrors(errors) {
  const cols = getColumnsForForm(renderedFormId);
  const labelOf = (key) => cols.find((c) => c.key === key)?.label || key;
  return Object.entries(errors).map(([key, msg]) => `${labelOf(key)}: ${msg}`).join('\n');
}

async function showSaveError(res) {
  const result = await res.json().catch(() => ({}));
  if (result.errors) showFieldErrors(result.errors);
  else setFormError(result.error || `Chyba při ukládání (${res.status}).`);
}

export async function saveRecordForm(e) {
  if (e) e.preventDefault();
  const recordId = document.getElementById('editRecordId').value;
  const isNew = !recordId;

  setFormError('');
  const inputErrors = readInputErrors();
  if (Object.keys(inputErrors).length) {
    showFieldErrors(inputErrors);
    return;
  }

  // New registration sends every field; an edit sends only the fields the admin changed.
  const values = readFieldValues();
  const data = isNew ? values : diffRecordValues(initialFieldValues, values);
  const noteInput = document.getElementById('m_internal_note');
  if (noteInput && !noteInput.disabled) {
    data.internal_note = noteInput.value.trim();
  }

  const saveBtn = document.getElementById('saveRecordBtn');
  if (saveBtn) saveBtn.disabled = true;

  try {
    if (isNew) {
      const res = await apiFetch('/api/admin/registrations', {
        method: 'POST',
        body: JSON.stringify({ data, formId: renderedFormId }),
      });
      if (!res.ok) return await showSaveError(res);
      const result = await res.json();
      showSavedToast(`Registrace #${result.seq_id || result.id} vytvořena`, result.warnings);
    } else {
      const res = await apiFetch(`/api/admin/registrations/${recordId}`, {
        method: 'PATCH',
        body: JSON.stringify({ data }),
      });
      if (!res.ok) return await showSaveError(res);
      const result = await res.json();
      showSavedToast(`Registrace #${result.registration?.seq_id || recordId} uložena`, result.warnings);
    }

    closeFormModal();
    await window.loadAdminForms?.();
    await window.loadRegistrations?.();
  } catch (err) {
    setFormError('Chyba při ukládání: ' + err.message);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

export function openInternalNoteModal(recordId) {
  hideWinHoverTooltip();
  return openRecordEditModal(recordId, 'modal-sec-notes-mail', { focusNote: true });
}
