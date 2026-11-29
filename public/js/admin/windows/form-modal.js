// =============================================================================
//  Win98 Admin Module: Formulář registrace (úprava a nová registrace)
// =============================================================================

import { apiFetch, escapeHtml, showActionToast, openModal, closeModal, hideWinHoverTooltip, adminState } from '../core/index.js';
import { renderParticipantEmailHistory } from './email-history.js';
import { renderParticipantLiveMailHistory } from './live-mail-history.js';

function getCurrentAdminFormObj() {
  const forms = adminState.adminForms || [];
  return forms.find((f) => f.id === Number(adminState.currentFormId)) || forms[0] || null;
}

export function initModalFormTabs() {
  document.querySelectorAll('#modalFormTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#modalFormTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.modaltab;
      document.querySelectorAll('.modal-form-tab-panel').forEach((p) => (p.style.display = 'none'));
      const panel = document.getElementById(target);
      if (panel) panel.style.display = 'block';
    });
  });
}

export function openNewRegistrationModal() {
  const form = document.getElementById('recordEditForm');
  if (form) form.reset();

  const curForm = getCurrentAdminFormObj();
  document.getElementById('editRecordId').value = '';
  document.getElementById('formModalTitle').textContent = `Formulář – Nová registrace účastníka [${curForm?.title || 'Hlavní registrace'}]`;
  document.getElementById('saveRecordBtn').innerHTML = '<span>➕ Vytvořit registraci</span>';

  // Show all permitted fields
  document.querySelectorAll('#recordEditForm .form-group').forEach((fg) => {
    const col = fg.dataset.col;
    if (col && !adminState.availableColumns.includes(col)) {
      fg.style.display = 'none';
    } else {
      fg.style.display = 'flex';
      const input = fg.querySelector('input, select, textarea');
      if (input) input.disabled = false;
    }
  });

  // Switch to first tab in modal
  renderParticipantEmailHistory([], false);
  renderParticipantLiveMailHistory([], false);
  const firstTab = document.querySelector('#modalFormTabs .win-tab');
  if (firstTab) firstTab.click();

  openModal('formModalBackdrop');

  const firstInput = document.getElementById('m_first_name');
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

    // Populate fields
    for (const [key, val] of Object.entries(rec)) {
      const input = document.getElementById(`m_${key}`);
      if (input) {
        if (input.type === 'checkbox') input.checked = val === 'Ano' || val === true;
        else input.value = val ?? '';
      }
    }

    // Permissions: hide or disable fields not allowed for this admin
    const canEdit = Boolean(adminState.currentUser?.permissions?.canEdit || adminState.currentUser?.permissions?.superadmin);
    document.querySelectorAll('#recordEditForm .form-group').forEach((fg) => {
      const col = fg.dataset.col;
      const allowed = !col || adminState.availableColumns.includes(col);
      if (!allowed) {
        fg.style.display = 'none';
      } else {
        fg.style.display = 'flex';
        const input = fg.querySelector('input, select, textarea');
        if (input) input.disabled = !canEdit;
      }
    });

    const saveBtn = document.getElementById('saveRecordBtn');
    if (saveBtn) saveBtn.disabled = !canEdit;

    const canSeeEmailHistory = Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
    renderParticipantEmailHistory(rec.email_history || [], canSeeEmailHistory);
    const canSeeLiveMailHistory = Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
    renderParticipantLiveMailHistory(rec.live_mail_history || [], canSeeLiveMailHistory);

    const targetTab = initialTabId
      ? document.querySelector(`#modalFormTabs [data-modaltab="${initialTabId}"]`)
      : document.querySelector('#modalFormTabs .win-tab');
    if (targetTab) targetTab.click();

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

export async function saveRecordForm(e) {
  if (e) e.preventDefault();
  const recordId = document.getElementById('editRecordId').value;
  const isNew = !recordId;

  const data = {};
  for (const c of adminState.allMetaColumns) {
    if (!adminState.availableColumns.includes(c.key)) continue;
    const input = document.getElementById(`m_${c.key}`);
    if (input) {
      if (input.type === 'checkbox') data[c.key] = input.checked ? 'Ano' : 'Ne';
      else data[c.key] = input.value.trim();
    }
  }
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
        body: JSON.stringify({ data, formId: adminState.currentFormId || 1 }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (result.errors) throw new Error(Object.values(result.errors).join('\n'));
        throw new Error(result.error || 'Chyba při vytváření');
      }
      showSavedToast(`Registrace #${result.seq_id || result.id} vytvořena`, result.warnings);
    } else {
      const res = await apiFetch(`/api/admin/registrations/${recordId}`, {
        method: 'PATCH',
        body: JSON.stringify({ data }),
      });
      const result = await res.json();
      if (!res.ok) {
        if (result.errors) throw new Error(Object.values(result.errors).join('\n'));
        throw new Error(result.error || 'Chyba při ukládání');
      }
      showSavedToast(`Registrace #${result.registration?.seq_id || recordId} uložena`, result.warnings);
    }

    closeFormModal();
    await window.loadAdminForms?.();
    await window.loadRegistrations?.();
  } catch (err) {
    showActionToast('Chyba při ukládání: ' + err.message, 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

export function openInternalNoteModal(recordId) {
  hideWinHoverTooltip();
  return openRecordEditModal(recordId, 'modal-sec-notes-mail', { focusNote: true });
}

export function renderModalCustomFields() {
  const grid = document.getElementById('modalCustomFieldsGrid');
  if (!grid) return;
  const customCols = (adminState.allMetaColumns || []).filter((c) => c.isCustom);
  if (!customCols.length) {
    grid.innerHTML = '';
    return;
  }
  grid.innerHTML = customCols.map((c) => {
    if (c.type === 'bool') {
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}" style="grid-column: 1 / -1;">
          <label class="win-checkbox-label">
            <input type="checkbox" class="win-checkbox" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" value="Ano">
            <span>${escapeHtml(c.formLabel || c.label)}</span>
          </label>
        </div>
      `;
    }
    if (c.type === 'select') {
      const opts = (c.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}">
          <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
          <select class="win-select" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}">
            <option value="">-- Vyberte --</option>
            ${opts}
          </select>
        </div>
      `;
    }
    if (c.type === 'textarea') {
      return `
        <div class="form-group" data-col="${escapeHtml(c.key)}" style="grid-column: 1 / -1;">
          <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
          <textarea class="win-textarea" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" rows="2"></textarea>
        </div>
      `;
    }
    const tAttr = c.type === 'date' ? 'date' : c.type === 'number' ? 'number' : 'text';
    return `
      <div class="form-group" data-col="${escapeHtml(c.key)}">
        <label style="font-weight: bold; font-size: 11px;">${escapeHtml(c.label)}:</label>
        <input class="win-input" id="m_${escapeHtml(c.key)}" name="${escapeHtml(c.key)}" type="${tAttr}">
      </div>
    `;
  }).join('');
}
