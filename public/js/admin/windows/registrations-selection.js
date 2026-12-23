// =============================================================================
//  Win98 Admin Module: Ruční výběr řádků tabulky registrací a hromadné akce (pošta, export, mazání)
// =============================================================================

import { apiFetch, showActionToast, adminState } from '../core/index.js';
import { updateEmailRecipientTargets, renderEmailPreview } from './email.js';
import { updateLiveMailRecipientTargets } from './live-mail.js';
import { switchToTab } from './auth-session.js';
import { loadRegistrations, renderTableRows } from './registrations-grid.js';

export function toggleRowSelection(id, isChecked, event) {
  const row = document.getElementById(`row-${id}`);

  // Shift-click pro výběr rozsahu
  if (event && event.shiftKey && adminState.lastCheckedIndex !== null) {
    const checkboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
    const currentIndex = checkboxes.findIndex((cb) => Number(cb.dataset.id) === Number(id));
    if (currentIndex !== -1) {
      const start = Math.min(adminState.lastCheckedIndex, currentIndex);
      const end = Math.max(adminState.lastCheckedIndex, currentIndex);
      for (let i = start; i <= end; i++) {
        const targetCb = checkboxes[i];
        const targetId = Number(targetCb.dataset.id);
        if (isChecked) {
          adminState.selectedRegistrationIds.add(targetId);
          targetCb.checked = true;
          document.getElementById(`row-${targetId}`)?.classList.add('row-selected');
        } else {
          adminState.selectedRegistrationIds.delete(targetId);
          targetCb.checked = false;
          document.getElementById(`row-${targetId}`)?.classList.remove('row-selected');
        }
      }
      updateManualSelectionUI();
      return;
    }
  }

  const checkboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
  const foundIdx = checkboxes.findIndex((cb) => Number(cb.dataset.id) === Number(id));
  if (foundIdx !== -1) adminState.lastCheckedIndex = foundIdx;

  if (isChecked) {
    adminState.selectedRegistrationIds.add(Number(id));
    row?.classList.add('row-selected');
  } else {
    adminState.selectedRegistrationIds.delete(Number(id));
    row?.classList.remove('row-selected');
  }

  updateManualSelectionUI();
}

export function toggleSelectAllVisibleRows(isChecked) {
  const checkboxes = document.querySelectorAll('.row-select-checkbox');
  checkboxes.forEach((cb) => {
    const id = Number(cb.dataset.id);
    cb.checked = isChecked;
    const row = document.getElementById(`row-${id}`);
    if (isChecked) {
      adminState.selectedRegistrationIds.add(id);
      row?.classList.add('row-selected');
    } else {
      adminState.selectedRegistrationIds.delete(id);
      row?.classList.remove('row-selected');
    }
  });

  updateManualSelectionUI();
}

/** Shows the table and the selection bar with nothing selected (state is cleared by the caller). */
export function resetManualSelectionUI() {
  const toggleBtn = document.getElementById('btnToggleOnlySelected');
  if (toggleBtn) {
    toggleBtn.textContent = '👁️ Zobrazit jen vybrané';
    toggleBtn.classList.remove('btn-default');
  }
  document.querySelectorAll('.row-select-checkbox').forEach((cb) => (cb.checked = false));
  document.querySelectorAll('.win-table tbody tr.row-selected').forEach((tr) => tr.classList.remove('row-selected'));
  const selectAll = document.getElementById('selectAllRowsCheckbox');
  if (selectAll) {
    selectAll.checked = false;
    selectAll.indeterminate = false;
  }
  updateManualSelectionUI();
}

export function clearManualSelection() {
  adminState.selectedRegistrationIds.clear();
  adminState.onlySelectedFilterActive = false;
  resetManualSelectionUI();
  if (adminState.currentRegistrations && adminState.currentRegistrations.length) {
    renderTableRows(adminState.currentRegistrations, adminState.selectedColumns);
  }
  showActionToast('Výběr řádků byl zrušen');
}

export function toggleOnlySelectedFilter() {
  if (!adminState.onlySelectedFilterActive && adminState.selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve zaškrtněte alespoň jednoho účastníka', 'error');
    return;
  }

  adminState.onlySelectedFilterActive = !adminState.onlySelectedFilterActive;
  const toggleBtn = document.getElementById('btnToggleOnlySelected');
  if (toggleBtn) {
    if (adminState.onlySelectedFilterActive) {
      toggleBtn.textContent = '👁️ Zobrazit všechny';
      toggleBtn.classList.add('btn-default');
    } else {
      toggleBtn.textContent = '👁️ Zobrazit jen vybrané';
      toggleBtn.classList.remove('btn-default');
    }
  }

  renderTableRows(adminState.currentRegistrations, adminState.selectedColumns);
}

export function updateManualSelectionUI() {
  const count = adminState.selectedRegistrationIds.size;
  const countEl = document.getElementById('manualSelectedCount');
  if (countEl) countEl.textContent = count;

  document.querySelectorAll('.manualSelectedCountText').forEach((el) => {
    el.textContent = count;
  });

  const bar = document.getElementById('manualSelectionBar');
  if (bar) {
    bar.style.display = count > 0 ? 'flex' : 'none';
  }

  // Modulární oprávnění pro zobrazení akčních tlačítek nad vybranými účastníky
  const perms = adminState.currentUser?.permissions || {};
  const isSuper = !!perms.superadmin;
  const canDelete = isSuper || !!perms.canDelete;
  const canExport = isSuper || !!perms.canExport;
  const canEmail = isSuper || !!perms.canEmail;
  const canLiveMail = isSuper || !!perms.canLiveMail;

  const btnDelete = document.getElementById('btnDeleteSelected');
  if (btnDelete) btnDelete.style.display = canDelete ? 'inline-block' : 'none';

  const btnCsv = document.getElementById('btnExportSelectedCsv');
  if (btnCsv) btnCsv.style.display = canExport ? 'inline-block' : 'none';

  const btnXlsx = document.getElementById('btnExportSelectedXlsx');
  if (btnXlsx) btnXlsx.style.display = canExport ? 'inline-block' : 'none';

  const btnMail = document.getElementById('btnMailSelected');
  if (btnMail) btnMail.style.display = canEmail ? 'inline-block' : 'none';

  const btnLiveMail = document.getElementById('btnLiveMailSelected');
  if (btnLiveMail) btnLiveMail.style.display = canLiveMail ? 'inline-block' : 'none';

  // Update target radio count in Pošta & Pošta Live
  const emailSelectedCountEl = document.getElementById('emailTargetSelectedCount');
  if (emailSelectedCountEl) {
    emailSelectedCountEl.textContent = count;
  }
  updateLiveMailRecipientTargets();

  // Update selectAll checkbox state
  const visibleCheckboxes = Array.from(document.querySelectorAll('.row-select-checkbox'));
  const selectAll = document.getElementById('selectAllRowsCheckbox');
  if (selectAll && visibleCheckboxes.length > 0) {
    const checkedVisible = visibleCheckboxes.filter((cb) => cb.checked).length;
    if (checkedVisible === 0) {
      selectAll.checked = false;
      selectAll.indeterminate = false;
    } else if (checkedVisible === visibleCheckboxes.length) {
      selectAll.checked = true;
      selectAll.indeterminate = false;
    } else {
      selectAll.checked = false;
      selectAll.indeterminate = true;
    }
  }
}

export function openMailForSelected() {
  const canEmail = !!adminState.currentUser?.permissions?.superadmin || !!adminState.currentUser?.permissions?.canEmail;
  if (!canEmail) {
    showActionToast('Nemáte oprávnění k odesílání pošty', 'error');
    return;
  }

  if (adminState.selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte alespoň jednoho účastníka', 'error');
    return;
  }

  switchToTab('email');
  const radio = document.getElementById('emailTargetModeSelected');
  if (radio) {
    radio.checked = true;
    updateEmailRecipientTargets();
  }
  renderEmailPreview();
  showActionToast(`Pošta nastavena pro ${adminState.selectedRegistrationIds.size} ručně vybraných účastníků`);
}

export function exportSelectedData(format) {
  const canExport = !!adminState.currentUser?.permissions?.superadmin || !!adminState.currentUser?.permissions?.canExport;
  if (!canExport) {
    showActionToast('Nemáte oprávnění k exportu dat', 'error');
    return;
  }

  if (adminState.selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte alespoň jednoho účastníka', 'error');
    return;
  }

  const ids = Array.from(adminState.selectedRegistrationIds).join(',');
  const cols = adminState.selectedColumns.join(',');
  const formParam = adminState.currentFormId ? `&formId=${encodeURIComponent(adminState.currentFormId)}` : '';
  const url = `/api/admin/export?format=${format}&ids=${encodeURIComponent(ids)}&columns=${encodeURIComponent(cols)}&sort=${adminState.currentSort}&dir=${adminState.currentDir}${formParam}`;

  showActionToast(`Exportuji ${adminState.selectedRegistrationIds.size} vybraných do ${format.toUpperCase()}...`);
  const a = document.createElement('a');
  a.href = url;
  a.download = `registrace_vyber_${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function deleteSelectedRegistrations() {
  const canDelete = !!adminState.currentUser?.permissions?.superadmin || !!adminState.currentUser?.permissions?.canDelete;
  if (!canDelete) {
    showActionToast('Nemáte oprávnění k mazání registrací', 'error');
    return;
  }

  if (adminState.selectedRegistrationIds.size === 0) {
    showActionToast('Nejprve vyberte účastníky ke smazání', 'error');
    return;
  }

  const count = adminState.selectedRegistrationIds.size;
  const ids = Array.from(adminState.selectedRegistrationIds);

  try {
    const res = await apiFetch('/api/admin/registrations/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ ids })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání registrací');

    clearManualSelection();
    await loadRegistrations(true);
    showActionToast(`Smazáno ${data.count || count} účastníků (lze vrátit v Audit logu)`);
  } catch (err) {
    showActionToast('Chyba mazání: ' + err.message, 'error');
  }
}
