// =============================================================================
//  Win98 Admin Module: Přepínač databází a okno Databáze (vytvoření, přejmenování, smazání formuláře)
// =============================================================================

import { escapeHtml, apiFetch, showActionToast, openModal, closeModal, adminState } from '../core/index.js';
import { getUserPermissionsFlags, openAdminWorkspace, isAdminWorkspaceLoaded } from './auth-session.js';
import { loadRegistrations } from './registrations-grid.js';

// ------------------------------------------------ Form & Database Switcher ----
export async function loadAdminForms() {
  try {
    let forms = [];
    if (adminState.currentUser) {
      try {
        const res = await apiFetch('/api/admin/forms');
        if (res.ok) {
          forms = await res.json();
        }
      } catch (e) {
        console.warn('Admin forms fetch error, falling back:', e);
      }
    }
    if (!forms || !forms.length) {
      const pubRes = await fetch(`/api/forms?_t=${Date.now()}`);
      if (pubRes.ok) {
        forms = await pubRes.json();
      }
    }
    adminState.adminForms = Array.isArray(forms) ? forms : [];

    if (!adminState.currentFormId && adminState.adminForms.length) {
      const active = adminState.adminForms.find((f) => f.is_active) || adminState.adminForms[0];
      adminState.currentFormId = active ? active.id : null;
    }

    const select = document.getElementById('adminFormSelect');
    if (select && adminState.adminForms.length) {
      select.innerHTML = adminState.adminForms.map((f) => {
        const cnt = f.registration_count ?? f.reg_count ?? 0;
        return `
          <option value="${f.id}" ${f.id === adminState.currentFormId ? 'selected' : ''}>
            ${escapeHtml(f.title)} (${cnt} reg. ${f.is_active ? '🟢' : '🔴'})
          </option>
        `;
      }).join('');
    }

    renderFormsManagerTable();
  } catch (err) {
    console.error('loadAdminForms error:', err);
    renderFormsManagerTable();
  }
}

export function getCurrentAdminFormObj() {
  return adminState.adminForms.find((f) => f.id === Number(adminState.currentFormId)) || adminState.adminForms[0] || null;
}

export function openAdminFormStudio(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.location.href = `/studio?form=${encodeURIComponent(slug)}&mode=builder`;
}

export async function copyAdminParticipantLink(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  const url = `${window.location.origin}/f/${slug}`;
  try {
    await navigator.clipboard.writeText(url);
    showActionToast('Odkaz pro účastníky zkopírován!');
  } catch {
    const temp = document.createElement('input');
    temp.value = url;
    document.body.appendChild(temp);
    temp.select();
    document.execCommand('copy');
    document.body.removeChild(temp);
    showActionToast('Odkaz pro účastníky zkopírován!');
  }
}

export function openAdminParticipantPreview(customSlug) {
  const f = customSlug ? adminState.adminForms.find((x) => x.slug === customSlug) : getCurrentAdminFormObj();
  const slug = customSlug || f?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

export function onAdminFormChange(formId) {
  adminState.currentFormId = formId ? Number(formId) : null;
  adminState.currentPage = 1;
  loadRegistrations();
  showActionToast('Databáze přepnuta');
}

export function openCreateFormModal() {
  closeFormsManagerModal();
  const tInput = document.getElementById('newFormTitle');
  const sInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  const dInput = document.getElementById('newFormDesc');
  if (tInput) tInput.value = '';
  if (sInput) sInput.value = '';
  if (tabInput) tabInput.value = '';
  if (dInput) dInput.value = '';
  openModal('createFormModalBackdrop');
  if (tInput) tInput.focus();
}

export function closeCreateFormModal(reopenManager = true) {
  closeModal('createFormModalBackdrop');
  if (reopenManager) {
    openFormsManagerModal();
  }
}

export function autoGenerateSlug(title) {
  const slugInput = document.getElementById('newFormSlug');
  const tabInput = document.getElementById('newFormSheetTab');
  if (!slugInput || !tabInput) return;
  const slug = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  slugInput.value = slug;
  if (!tabInput.value) {
    tabInput.value = title.trim();
  }
}

export async function submitCreateForm(e) {
  e.preventDefault();
  const title = document.getElementById('newFormTitle').value.trim();
  const slug = document.getElementById('newFormSlug').value.trim();
  const sheetTab = document.getElementById('newFormSheetTab').value.trim();
  const description = document.getElementById('newFormDesc').value.trim();

  if (!title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, kód a list v Google Sheets', 'error');
    return;
  }

  const btn = document.getElementById('submitCreateFormBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím DB a Sheets tab...';

  try {
    const res = await apiFetch('/api/admin/forms', {
      method: 'POST',
      body: JSON.stringify({ title, slug, sheetTab, description }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření formuláře');

    showActionToast(`Formulář „${title}“ byl vytvořen`);
    closeCreateFormModal(false);
    await loadAdminForms();
    adminState.currentFormId = data.form?.id || data.id;
    const select = document.getElementById('adminFormSelect');
    if (select) select.value = adminState.currentFormId;
    if (getUserPermissionsFlags().accessAdmin && isAdminWorkspaceLoaded()) {
      await loadRegistrations();
    }
    openFormsManagerModal();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit';
  }
}

export function openFormsManagerModal() {
  openModal('formsManagerModalBackdrop');

  const titleEl = document.getElementById('adminFormsManagerTitle');
  if (titleEl) titleEl.textContent = 'Databáze';

  const newBtn = document.getElementById('mgrNewFormBtn');
  if (newBtn) {
    newBtn.style.display = getUserPermissionsFlags().canManageDatabases ? 'inline-block' : 'none';
  }

  if (adminState.adminForms.length > 0) renderFormsManagerTable();
  loadAdminForms();
}

export function closeFormsManagerModal() {
  closeRenameFormBox();
  closeModal('formsManagerModalBackdrop');
}

function renderFormsManagerTable() {
  const tbody = document.getElementById('formsManagerTableBody');
  if (!tbody) return;
  if (!adminState.adminForms || !adminState.adminForms.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 14px; color: #666;">Žádné databáze k dispozici.</td></tr>';
    return;
  }
  const flags = getUserPermissionsFlags();
  const canManageDb = flags.canManageDatabases;
  const canSwitchToAdmin = flags.accessAdmin;

  tbody.innerHTML = adminState.adminForms.map((f) => {
    const cnt = f.registration_count ?? f.reg_count ?? 0;
    return `
      <tr data-form-id="${f.id}" style="${f.id === adminState.currentFormId ? 'background: #ffffcc; font-weight: bold;' : ''}">
        <td style="text-align: center;">${f.id}</td>
        <td><b>${escapeHtml(f.title)}</b></td>
        <td><code>/f/${escapeHtml(f.slug)}</code></td>
        <td>📊 <b>${escapeHtml(f.sheet_tab)}</b></td>
        <td style="text-align: center;"><span class="badge-tag badge-blue">${cnt}</span></td>
        <td style="text-align: center;">
          ${f.is_active ? '<span class="badge-tag badge-green">Otevřeno</span>' : '<span class="badge-tag badge-red">Uzavřeno</span>'}
        </td>
        <td style="white-space: nowrap; text-align: center;">
          ${canSwitchToAdmin ? `
            <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" onclick="selectFormFromManager(${f.id})">
              ${f.id === adminState.currentFormId ? '✔ Zvoleno' : 'Přepnout'}
            </button>
          ` : ''}
          ${canManageDb ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openRenameFormBox(${f.id})" title="Přejmenovat databázi, URL nebo list v Sheets">
              ✏️ Přejmenovat
            </button>
          ` : ''}
          ${canManageDb && f.id !== 1 ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px; color: #a00;" onclick="deleteAdminForm(${f.id})" title="Smazat tuto databázi a její formulář">
              🗑️ Smazat
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

export function openRenameFormBox(formId) {
  const f = adminState.adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  document.getElementById('renameFormId').value = f.id;
  document.getElementById('renameFormTitle').value = f.title || '';
  document.getElementById('renameFormSlug').value = f.slug || '';
  document.getElementById('renameFormSheetTab').value = f.sheet_tab || '';
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'block';
  document.getElementById('renameFormTitle')?.focus();
}

export function closeRenameFormBox() {
  const box = document.getElementById('renameFormBox');
  if (box) box.style.display = 'none';
}

export async function submitRenameForm() {
  const id = Number(document.getElementById('renameFormId').value);
  const title = document.getElementById('renameFormTitle').value.trim();
  const slug = document.getElementById('renameFormSlug').value.trim();
  const sheetTab = document.getElementById('renameFormSheetTab').value.trim();
  if (!id || !title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, URL kód i list v Sheets', 'error');
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/forms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title, slug, sheetTab }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při přejmenování databáze');
    closeRenameFormBox();
    await loadAdminForms();
    showActionToast(`Databáze „${data.form.title}“ upravena`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export async function deleteAdminForm(formId) {
  const f = adminState.adminForms.find((x) => x.id === Number(formId));
  if (!f) return;
  const cnt = f.registration_count ?? f.reg_count ?? 0;
  if (!confirm(`Opravdu chcete trvale smazat databázi a formulář „${f.title}“ (#${f.id}) včetně jejích ${cnt} registrací?`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/forms/${f.id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání databáze');
    if (adminState.currentFormId === f.id) {
      adminState.currentFormId = 1;
    }
    closeRenameFormBox();
    await loadAdminForms();
    if (getUserPermissionsFlags().accessAdmin && isAdminWorkspaceLoaded()) {
      await loadRegistrations();
    }
    showActionToast(`Databáze „${f.title}“ byla smazána`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export async function selectFormFromManager(formId) {
  adminState.currentFormId = formId;
  const select = document.getElementById('adminFormSelect');
  if (select) select.value = formId;
  closeFormsManagerModal();
  const wasLoaded = isAdminWorkspaceLoaded();
  const opened = await openAdminWorkspace();
  if (opened && wasLoaded) {
    adminState.currentPage = 1;
    await loadRegistrations();
  }
  showActionToast('Databáze přepnuta');
}
