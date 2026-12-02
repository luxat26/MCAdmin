// =============================================================================
//  Win98 Admin Module: Rychlé úpravy buněk tabulky registrací a smazání řádku
// =============================================================================

import { escapeHtml, apiFetch, showActionToast, adminState, getColumnsForForm } from '../core/index.js';
import { loadAdminForms } from './forms-manager.js';
import { loadRegistrations, formatCellValue } from './registrations-grid.js';

// ------------------------------------------------ Fast Cell Edit Mode ----
export function toggleFastEditMode() {
  if (!adminState.currentUser?.permissions?.canEdit && !adminState.currentUser?.permissions?.superadmin) {
    showActionToast('Nemáte oprávnění k úpravě buněk', 'error');
    return;
  }
  adminState.fastCellEditActive = !adminState.fastCellEditActive;
  const btn = document.getElementById('toggleFastEditBtn');
  const btnText = document.getElementById('fastEditStatusText');
  const tableContainer = document.getElementById('tableContainer');

  if (btnText) btnText.textContent = adminState.fastCellEditActive ? 'ZAP' : 'VYP';

  if (btn) {
    if (adminState.fastCellEditActive) {
      btn.classList.add('btn-fast-edit-active');
    } else {
      btn.classList.remove('btn-fast-edit-active');
    }
  }

  if (tableContainer) {
    const stEl = document.getElementById('adminStatusText');
    if (adminState.fastCellEditActive) {
      tableContainer.classList.add('edit-mode-active');
      if (stEl) stEl.textContent = '✏️ Režim rychlých úprav buněk je AKTIVNÍ. Kliknutím na libovolnou buňku ji můžete okamžitě upravit.';
    } else {
      tableContainer.classList.remove('edit-mode-active');
      if (stEl) stEl.textContent = 'Režim rychlých úprav vypnut.';
    }
  }

  showActionToast(adminState.fastCellEditActive ? 'Rychlé úpravy: ZAP' : 'Rychlé úpravy: VYP');

  // Update tooltips on existing cells
  document.querySelectorAll('#dataTable td.cell-editable').forEach((td) => {
    td.title = adminState.fastCellEditActive ? 'Kliknutím upravíte buňku' : '';
  });
}

// Inline Cell Editor
export function startInlineEdit(id, field, tdElement) {
  // Strictly require Fast Edit Mode to be ON and user to have edit permission
  if (!adminState.fastCellEditActive) return;
  if (!adminState.currentUser?.permissions?.canEdit && !adminState.currentUser?.permissions?.superadmin) return;
  if (!tdElement || tdElement.querySelector('input') || tdElement.querySelector('select')) return;

  const rec = adminState.currentRegistrations.find((r) => r.id === id);
  const currentVal = rec ? (rec[field] ?? '') : (tdElement.dataset.rawVal || tdElement.textContent.trim());

  const meta = getColumnsForForm(rec?.form_id || adminState.currentFormId).find((c) => c.key === field);

  // If boolean field, provide quick select or toggle
  let input;
  if (meta && meta.type === 'bool') {
    input = document.createElement('select');
    input.className = 'win-select inline-edit-input';
    input.innerHTML = `
      <option value="Ano" ${currentVal === 'Ano' ? 'selected' : ''}>Ano</option>
      <option value="Ne" ${currentVal === 'Ne' ? 'selected' : ''}>Ne</option>
    `;
  } else if (meta && meta.options && meta.options.length) {
    input = document.createElement('select');
    input.className = 'win-select inline-edit-input';
    input.innerHTML = meta.options.map((opt) => `
      <option value="${escapeHtml(opt)}" ${currentVal === opt ? 'selected' : ''}>${escapeHtml(opt)}</option>
    `).join('');
  } else {
    input = document.createElement('input');
    input.type = meta?.type === 'date' ? 'date' : 'text';
    input.className = 'inline-edit-input';
    input.value = currentVal;
  }

  let saved = false;
  const save = async () => {
    if (saved) return true;
    saved = true;
    const newVal = input.value.trim();
    if (newVal === currentVal) {
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
      return true;
    }
    try {
      const res = await apiFetch(`/api/admin/registrations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ field, value: newVal }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Chyba ukládání');
      if (rec) rec[field] = data.value;
      tdElement.innerHTML = formatCellValue(field, data.value);
      tdElement.dataset.rawVal = data.value;
      const stEl = document.getElementById('adminStatusText');
      if (stEl) stEl.textContent = `💾 Uloženo ID #${id}: ${field} = „${data.value}“ (odesláno do Google Sheets)`;
      if (data.warnings?.length) showActionToast(`Uloženo. ${data.warnings.join(' ')}`, 'warning');
      else showActionToast(`Buňka uložena: ${data.value}`);
      return true;
    } catch (err) {
      showActionToast('Chyba při ukládání: ' + err.message, 'error');
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
      return false;
    }
  };

  input.addEventListener('blur', save);
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      input.blur();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const ok = await save();
      if (!ok) return;
      const tr = tdElement.closest('tr');
      const table = tr?.closest('table');
      if (!table) return;
      const allCells = [...table.querySelectorAll('tbody tr[data-id] td.cell-editable')];
      const idx = allCells.indexOf(tdElement);
      const nextCell = idx >= 0 ? allCells[e.shiftKey ? idx - 1 : idx + 1] : null;
      const nextId = Number(nextCell?.closest('tr')?.dataset.id);
      if (nextCell && nextId && nextCell.dataset.field) {
        startInlineEdit(nextId, nextCell.dataset.field, nextCell);
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      saved = true;
      tdElement.innerHTML = formatCellValue(field, currentVal);
      tdElement.dataset.rawVal = currentVal;
      const tr = tdElement.closest('tr');
      if (tr) { tr.tabIndex = 0; tr.focus?.(); }
    }
  });

  tdElement.innerHTML = '';
  tdElement.appendChild(input);
  input.focus();
  if (input.select) input.select();
}

export async function deleteRow(id) {
  const rec = adminState.currentRegistrations.find((r) => r.id === id);
  const displayId = rec?.seq_id || id;
  try {
    const res = await apiFetch(`/api/admin/registrations/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání');
    }
    const stEl = document.getElementById('adminStatusText');
    if (stEl) stEl.textContent = `Registrace #${displayId} byla smazána. Smazání lze kdykoliv vrátit v záložce Audit log.`;
    showActionToast(`Registrace #${displayId} smazána (lze vrátit v Audit logu)`);
    await loadAdminForms();
    await loadRegistrations();
  } catch (err) {
    showActionToast('Chyba při mazání: ' + err.message, 'error');
  }
}
