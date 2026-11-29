// ==========================================================================
//  Form Studio: Okno Databáze: výběr, přejmenování, smazání a založení formuláře
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { hasDatabasesManagePerm, studio } from './studio-state.js';
import { focusApp, loadPublicForms, onSelectPublicForm } from './studio-shell.js';

// ------------------------------------------------ History / Forms Modal ----
export function renderPublicFormsTable() {
  const tbody = document.getElementById('publicFormsTableBody');
  if (!tbody) return;
  if (!studio.availableForms || !studio.availableForms.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 12px; color: #666;">Žádné akce k dispozici.</td></tr>';
    return;
  }
  const canManageDb = hasDatabasesManagePerm();

  tbody.innerHTML = studio.availableForms.map((f) => {
    const cnt = f.registration_count ?? f.reg_count ?? 0;
    return `
      <tr style="${f.id === studio.currentForm?.id ? 'background: #ffffcc; font-weight: bold;' : ''}">
        <td style="text-align: center;">${f.id}</td>
        <td><b>${escapeHtml(f.title)}</b></td>
        <td><code>/f/${escapeHtml(f.slug)}</code></td>
        <td>📊 <code>${escapeHtml(f.sheet_tab)}</code></td>
        <td style="text-align: center;">
          <span class="badge-tag ${f.is_active ? 'badge-green' : 'badge-red'}">${f.is_active ? 'Otevřeno' : 'Uzavřeno'}</span>
        </td>
        <td style="text-align: center;"><span class="badge-tag badge-blue">${cnt}</span></td>
        <td style="text-align: center; white-space: nowrap;">
          <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" onclick="selectPublicFormFromModal('${escapeHtml(f.slug)}')">
            ${f.id === studio.currentForm?.id ? '✔ Aktivní' : 'Vybrat'}
          </button>
          ${canManageDb ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openPubRenameFormBox(${f.id})" title="Přejmenovat databázi, URL nebo list v Sheets">
              ✏️ Přejmenovat
            </button>
          ` : ''}
          ${canManageDb && f.id !== 1 ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px; color: #a00;" onclick="deletePublicForm(${f.id})" title="Smazat tuto databázi a její formulář">
              🗑️ Smazat
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

export async function openPublicFormsManager() {
  const modal = document.getElementById('publicFormsModalBackdrop');
  if (modal) modal.style.display = 'flex';

  const titleEl = document.getElementById('publicFormsManagerTitle');
  if (titleEl) {
    titleEl.textContent = 'Databáze';
  }

  const tbody = document.getElementById('publicFormsTableBody');
  if (tbody && (!studio.availableForms || !studio.availableForms.length)) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 12px; color: #666;">Načítám databáze...</td></tr>';
  }

  await loadPublicForms();
  renderPublicFormsTable();
}

export function closePublicFormsManager() {
  closePubRenameFormBox();
  document.getElementById('publicFormsModalBackdrop').style.display = 'none';
}

export function openPubRenameFormBox(formId) {
  const f = studio.availableForms.find((x) => x.id === Number(formId));
  if (!f) return;
  document.getElementById('pubRenameFormId').value = f.id;
  document.getElementById('pubRenameFormTitle').value = f.title || '';
  document.getElementById('pubRenameFormSlug').value = f.slug || '';
  document.getElementById('pubRenameFormSheetTab').value = f.sheet_tab || '';
  const box = document.getElementById('pubRenameFormBox');
  if (box) box.style.display = 'block';
  document.getElementById('pubRenameFormTitle')?.focus();
}

export function closePubRenameFormBox() {
  const box = document.getElementById('pubRenameFormBox');
  if (box) box.style.display = 'none';
}

export async function submitPubRenameForm() {
  const id = Number(document.getElementById('pubRenameFormId').value);
  const title = document.getElementById('pubRenameFormTitle').value.trim();
  const slug = document.getElementById('pubRenameFormSlug').value.trim();
  const sheetTab = document.getElementById('pubRenameFormSheetTab').value.trim();
  if (!id || !title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, URL kód i list v Sheets', 'error');
    return;
  }
  try {
    const res = await fetch(`/api/admin/forms/${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ title, slug, sheetTab }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při přejmenování databáze');
    closePubRenameFormBox();
    await loadPublicForms();
    renderPublicFormsTable();
    showActionToast(`Databáze „${data.form.title}“ upravena`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export async function deletePublicForm(formId) {
  const f = studio.availableForms.find((x) => x.id === Number(formId));
  if (!f) return;
  const cnt = f.registration_count ?? f.reg_count ?? 0;
  if (!confirm(`Opravdu chcete trvale smazat databázi a formulář „${f.title}“ (#${f.id}) včetně jejích ${cnt} registrací?`)) {
    return;
  }
  try {
    const res = await fetch(`/api/admin/forms/${f.id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání databáze');
    if (studio.currentForm?.id === f.id) {
      studio.currentForm = null;
    }
    closePubRenameFormBox();
    await loadPublicForms();
    renderPublicFormsTable();
    showActionToast(`Databáze „${f.title}“ byla smazána`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

export function selectPublicFormFromModal(slug) {
  onSelectPublicForm(slug);
  closePublicFormsManager();
  focusApp();
}

export function openPublicCreateFormDialog() {
  if (!hasDatabasesManagePerm()) {
    showActionToast('Nemáte oprávnění zakládat nové formuláře', 'error');
    return;
  }
  closePublicFormsManager();
  document.getElementById('publicCreateFormModalBackdrop').style.display = 'flex';
  const t = document.getElementById('pubNewFormTitle');
  if (t) {
    t.value = '';
    t.focus();
  }
  document.getElementById('pubNewFormSlug').value = '';
  document.getElementById('pubNewFormSheetTab').value = '';
  document.getElementById('pubNewFormDesc').value = '';
}

export function closePublicCreateFormDialog(reopenManager = true) {
  document.getElementById('publicCreateFormModalBackdrop').style.display = 'none';
  if (reopenManager) {
    openPublicFormsManager();
  }
}

export function autoGenPubSlug(title) {
  const slugInput = document.getElementById('pubNewFormSlug');
  const tabInput = document.getElementById('pubNewFormSheetTab');
  if (!slugInput || !tabInput) return;
  const slug = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  slugInput.value = slug;
  if (!tabInput.value) {
    tabInput.value = title.trim().slice(0, 30);
  }
}

export async function submitPublicCreateForm(e) {
  e.preventDefault();
  const title = document.getElementById('pubNewFormTitle').value.trim();
  const slug = document.getElementById('pubNewFormSlug').value.trim();
  const sheetTab = document.getElementById('pubNewFormSheetTab').value.trim();
  const layoutMode = 'steps';
  const description = document.getElementById('pubNewFormDesc').value.trim();

  if (!title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, kód a list v Google Sheets', 'error');
    return;
  }

  const btn = document.getElementById('pubSubmitCreateBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím databázi a Sheets list...';

  try {
    const res = await fetch('/api/admin/forms', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ title, slug, sheetTab, layoutMode, description }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření formuláře');

    showActionToast(`Formulář „${title}“ byl vytvořen`);
    closePublicCreateFormDialog(false);
    await loadPublicForms();
    onSelectPublicForm(data.form?.slug || slug);
    openPublicFormsManager();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit formulář & Sheets list';
  }
}
