// ==========================================================================
//  Form Studio: Modal přidání vlastní otázky a smazání vlastní otázky
// ==========================================================================

import { showActionToast } from '../admin/core/toast.js';
import { openModal, closeModal } from '../admin/core/window-manager.js';
import { setupNewCustomFieldCatalogUI, getNewCustomFieldCatalogSource } from './catalog-source.js';
import { hasStudioManagePerm, studio } from './studio-state.js';
import { loadPublicForms } from './studio-shell.js';

// ------------------------------------------------ Custom Fields Modal ----
export function openAddCustomFieldModal() {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění přidávat vlastní otázky', 'error');
    return;
  }
  document.getElementById('cfLabel').value = '';
  document.getElementById('cfType').value = 'text';
  document.getElementById('cfGroup').value = 'event';
  document.getElementById('cfOptions').value = '';
  document.getElementById('cfPlaceholder').value = '';
  document.getElementById('cfRequired').checked = false;
  document.getElementById('cfSensitive').checked = false;
  document.querySelectorAll('input[name="cfOptionsSource"]').forEach((r) => { r.checked = r.value === 'manual'; });
  setupNewCustomFieldCatalogUI({ formId: studio.currentForm?.id || null });
  document.getElementById('cfOptionsGroup').style.display = 'none';
  openModal('addCustomFieldModalBackdrop');
  document.getElementById('cfLabel').focus();
}

export function closeAddCustomFieldModal() {
  closeModal('addCustomFieldModalBackdrop');
}

export function onCustomFieldTypeChange(type) {
  const grp = document.getElementById('cfOptionsGroup');
  if (grp) grp.style.display = type === 'select' ? 'flex' : 'none';
  if (type === 'select') setupNewCustomFieldCatalogUI({ formId: studio.currentForm?.id || null });
}

let isSubmittingCustomField = false;

export async function submitAddCustomField(e) {
  e.preventDefault();
  if (isSubmittingCustomField) return;
  const label = document.getElementById('cfLabel').value.trim();
  const type = document.getElementById('cfType').value;
  const group = document.getElementById('cfGroup').value;
  const options = document.getElementById('cfOptions').value.trim();
  const placeholder = document.getElementById('cfPlaceholder').value.trim();
  const required = document.getElementById('cfRequired').checked;
  const sensitive = document.getElementById('cfSensitive').checked;
  const cfSource = document.querySelector('input[name="cfOptionsSource"]:checked')?.value === 'catalog' ? 'catalog' : 'manual';
  const fromCatalog = type === 'select' && cfSource === 'catalog';
  const catalogSource = fromCatalog ? getNewCustomFieldCatalogSource() : null;

  if (!label) {
    showActionToast('Zadejte název otázky', 'error');
    return;
  }
  if (fromCatalog && !catalogSource?.catalog) {
    showActionToast('Vyberte prosím tabulku číselníku', 'error');
    return;
  }
  if (type === 'select' && !fromCatalog && !options) {
    showActionToast('Zadejte možnosti výběru oddělené čárkou', 'error');
    return;
  }

  const btn = document.getElementById('cfSubmitBtn');
  isSubmittingCustomField = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Vytvářím sloupec...';
  }

  try {
    const res = await fetch('/api/admin/custom-fields', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        label,
        type,
        group,
        options: fromCatalog ? [] : options,
        ...(fromCatalog ? { catalogSource } : {}),
        ...(studio.currentForm?.id ? { formId: studio.currentForm.id } : {}),
        placeholder,
        required,
        sensitive,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření vlastní otázky');

    closeAddCustomFieldModal();
    await loadPublicForms();
    showActionToast(`Otázka „${label}“ přidána do DB i Sheets!`);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    isSubmittingCustomField = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '💾 Vytvořit otázku & sloupec';
    }
  }
}

let isDeletingCustomField = false;

export async function deleteCustomQuestion(key) {
  if (isDeletingCustomField) return;
  if (!confirm('Opravdu chcete odstranit tuto vlastní otázku z formulářů?')) return;
  isDeletingCustomField = true;
  try {
    const res = await fetch(`/api/admin/custom-fields/${encodeURIComponent(key)}?formId=${encodeURIComponent(studio.currentForm?.id || '')}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání otázky');
    await loadPublicForms();
    showActionToast('Vlastní otázka odstraněna');
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    isDeletingCustomField = false;
  }
}
