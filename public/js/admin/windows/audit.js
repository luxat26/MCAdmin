// =============================================================================
//  Win98 Admin Module: Audit log a návrat v čase (Time-Travel)
// =============================================================================

import {
  apiFetch,
  api,
  escapeHtml,
  showActionToast,
  adminState
} from '../core/index.js';

export async function loadAuditLog(isManual = false) {
  try {
    const res = await apiFetch('/api/admin/audit');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Nepodařilo se načíst audit log.');
    const tbody = document.getElementById('auditTableBody');
    if (!tbody) return;
    if (isManual) showActionToast('Audit log obnoven');

    const canAudit = !!adminState.currentUser?.permissions?.canAudit || !!adminState.currentUser?.permissions?.superadmin;
    const isSuper = !!adminState.currentUser?.permissions?.superadmin;
    const actionTh = document.getElementById('auditActionTh');
    if (actionTh) {
      actionTh.style.display = canAudit ? 'table-cell' : 'none';
      actionTh.style.width = '200px';
      actionTh.textContent = 'Akce & Návrat v čase';
    }

    const clearBtn = document.getElementById('clearAuditLogBtn');
    if (clearBtn) clearBtn.style.display = isSuper ? 'inline-block' : 'none';

    const colSpan = canAudit ? 9 : 8;

    if (!data.rows || !data.rows.length) {
      tbody.innerHTML = `<tr><td colspan="${colSpan}" style="text-align: center; color: #666; padding: 12px;">Audit log je prázdný.</td></tr>`;
      return;
    }

    if (!tbody.dataset.auditEventsBound) {
      tbody.dataset.auditEventsBound = '1';
      tbody.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-audit-action]');
        if (!btn) return;
        const id = Number(btn.dataset.auditId);
        if (!id) return;
        const action = btn.dataset.auditAction;
        if (action === 'revert') revertAuditEntry(id);
        else if (action === 'rollback') rollbackToAuditEntry(id, btn.dataset.auditTs || '');
        else if (action === 'delete') deleteAuditEntry(id);
      });
    }

    tbody.innerHTML = data.rows.map((a) => {
      const isReversible = ['delete', 'update', 'conflict', 'create'].includes(a.action);
      const isReverted = !!a.reverted_at;
      const auditId = Number(a.id) || 0;
      const regIdText = a.registration_id !== null && a.registration_id !== undefined && a.registration_id !== ''
        ? escapeHtml(String(a.registration_id))
        : '';
      const safeTs = escapeHtml(a.ts ?? '');
      const safeAction = escapeHtml(a.action ?? '');
      const safeRevertedAt = escapeHtml(a.reverted_at ?? '');
      const badgeClass = a.action === 'delete'
        ? 'badge-red'
        : a.action === 'create'
          ? 'badge-green'
          : a.action === 'revert' || a.action === 'rollback_point'
            ? 'badge-purple'
            : 'badge-blue';

      return `
        <tr data-reg-id="${regIdText}" style="${isReverted ? 'opacity: 0.65; background: #f9f9f9;' : ''}">
          <td style="white-space: nowrap;">${safeTs}</td>
          <td><b>${escapeHtml(a.actor)}</b></td>
          <td>
            <span class="badge-tag ${badgeClass}">${safeAction}</span>
            ${isReverted ? `<span class="badge-tag badge-green" style="font-size: 9px; margin-left: 2px;" title="Tato akce již byla vrácena ${safeRevertedAt} (${escapeHtml(a.reverted_by || '')})">✔ Vráceno</span>` : ''}
          </td>
          <td style="text-align: center; font-weight: bold;">${regIdText || '—'}</td>
          <td><code>${escapeHtml(a.field ?? '—')}</code></td>
          <td style="color:#777; max-width: 140px; word-break: break-all;">${escapeHtml(a.old_value ?? '—')}</td>
          <td style="font-weight: bold; max-width: 140px; word-break: break-all;">${escapeHtml(a.new_value ?? '—')}</td>
          <td style="font-size: 11px;">${escapeHtml(a.note ?? '')}</td>
          ${canAudit ? `
            <td style="text-align: center; white-space: nowrap;">
              ${isReversible && !isReverted ? `
                <button type="button" class="win-btn" style="padding: 1px 5px; font-size: 10px;" data-audit-action="revert" data-audit-id="${auditId}" title="Vrátit POUZE tuto konkrétní akci #${auditId} (obnoví smazaného účastníka nebo vrátí změnu pole)">
                  ↩ Vrátit
                </button>
                <button type="button" class="win-btn" style="padding: 1px 5px; font-size: 10px; margin-left: 2px; color: #004488;" data-audit-action="rollback" data-audit-id="${auditId}" data-audit-ts="${safeTs}" title="Vrátit stav zpět k tomuto bodu (vrátí tuto akci i všechny pozdější úpravy)">
                  ⏪ Návrat sem
                </button>
              ` : ''}
              ${isSuper ? `
                <button type="button" class="win-btn" style="padding: 1px 4px; font-size: 10px; color: #a00; margin-left: 2px;" data-audit-action="delete" data-audit-id="${auditId}" title="Smazat tento záznam audit logu">
                  🗑
                </button>
              ` : ''}
            </td>
          ` : ''}
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('loadAuditLog error:', err);
    showActionToast(`Chyba načtení auditu: ${err.message}`, 'error');
  }
}

export async function revertAuditEntry(id) {
  const button = document.querySelector(`[data-audit-action="revert"][data-audit-id="${id}"]`);
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/audit/${id}/revert`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chyba při vracení akce');

    showActionToast('Změna byla úspěšně vrácena');
    await loadAuditLog();
    await window.reloadAdminDataIfLoaded?.();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

export async function rollbackToAuditEntry(targetId, ts) {
  if (!confirm(`Opravdu si přejete provést hromadný návrat v čase k bodu #${targetId} (${ts})?\n\nVšechny úpravy, nově přidaní účastníci i smazání, které se staly od tohoto okamžiku po současnost, budou vráceny zpět.`)) {
    return;
  }
  const button = document.querySelector(`[data-audit-action="rollback"][data-audit-id="${targetId}"]`);
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/audit/${targetId}/rollback-to`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chyba při hromadném návratu v čase');

    const count = data.result?.count ?? 0;
    const skipped = data.result?.skipped ?? 0;
    showActionToast(`Návrat v čase dokončen (vráceno ${count} akcí${skipped ? `, přeskočeno ${skipped}` : ''})`);
    await loadAuditLog();
    await window.reloadAdminDataIfLoaded?.();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

export async function deleteAuditEntry(id) {
  if (!confirm(`Opravdu si přejete smazat auditní záznam #${id}?`)) return;
  const button = document.querySelector(`[data-audit-action="delete"][data-audit-id="${id}"]`);
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/audit/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Chyba při mazání záznamu');
    }
    showActionToast('Záznam byl smazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

export async function clearAllAuditLog() {
  if (!confirm('Opravdu si přejete smazat audit log? Zálohy smazaných účastníků zůstanou pro obnovu zachovány. Ostatní záznamy smažete nevratně.')) return;
  const button = document.getElementById('clearAuditLogBtn');
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    const res = await apiFetch('/api/admin/audit', { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Chyba při mazání audit logu');
    }
    showActionToast(data.kept ? `Audit log byl promazán (ponecháno ${data.kept} záloh smazaných účastníků)` : 'Audit log byl promazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

if (typeof window !== 'undefined') {
  window.loadAuditLog = loadAuditLog;
  window.revertAuditEntry = revertAuditEntry;
  window.rollbackToAuditEntry = rollbackToAuditEntry;
  window.deleteAuditEntry = deleteAuditEntry;
  window.clearAllAuditLog = clearAllAuditLog;
}
