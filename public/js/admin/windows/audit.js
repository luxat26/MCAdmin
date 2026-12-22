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
    const data = await res.json();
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

    tbody.innerHTML = data.rows.map((a) => {
      const isReversible = ['delete', 'update', 'conflict', 'create'].includes(a.action);
      const isReverted = !!a.reverted_at;

      return `
        <tr data-reg-id="${a.registration_id ?? ''}" style="${isReverted ? 'opacity: 0.65; background: #f9f9f9;' : ''}">
          <td style="white-space: nowrap;">${a.ts}</td>
          <td><b>${escapeHtml(a.actor)}</b></td>
          <td>
            <span class="badge-tag ${a.action === 'delete' ? 'badge-red' : a.action === 'create' ? 'badge-green' : a.action === 'revert' || a.action === 'rollback_point' ? 'badge-purple' : 'badge-blue'}">${a.action}</span>
            ${isReverted ? `<span class="badge-tag badge-green" style="font-size: 9px; margin-left: 2px;" title="Tato akce již byla vrácena ${a.reverted_at} (${escapeHtml(a.reverted_by || '')})">✔ Vráceno</span>` : ''}
          </td>
          <td style="text-align: center; font-weight: bold;">${a.registration_id ?? '—'}</td>
          <td><code>${escapeHtml(a.field ?? '—')}</code></td>
          <td style="color:#777; max-width: 140px; word-break: break-all;">${escapeHtml(a.old_value ?? '—')}</td>
          <td style="font-weight: bold; max-width: 140px; word-break: break-all;">${escapeHtml(a.new_value ?? '—')}</td>
          <td style="font-size: 11px;">${escapeHtml(a.note ?? '')}</td>
          ${canAudit ? `
            <td style="text-align: center; white-space: nowrap;">
              ${isReversible && !isReverted ? `
                <button class="win-btn" style="padding: 1px 5px; font-size: 10px;" onclick="revertAuditEntry(${a.id})" title="Vrátit POUZE tuto konkrétní akci #${a.id} (obnoví smazaného účastníka nebo vrátí změnu pole)">
                  ↩ Vrátit
                </button>
                <button class="win-btn" style="padding: 1px 5px; font-size: 10px; margin-left: 2px; color: #004488;" onclick="rollbackToAuditEntry(${a.id}, '${escapeHtml(a.ts)}')" title="Vrátit stav zpět k tomuto bodu (vrátí tuto akci i všechny pozdější úpravy)">
                  ⏪ Návrat sem
                </button>
              ` : ''}
              ${isSuper ? `
                <button class="win-btn" style="padding: 1px 4px; font-size: 10px; color: #a00; margin-left: 2px;" onclick="deleteAuditEntry(${a.id})" title="Smazat tento záznam audit logu">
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
  }
}

export async function revertAuditEntry(id) {
  try {
    const res = await apiFetch(`/api/admin/audit/${id}/revert`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vracení akce');

    showActionToast('Změna byla úspěšně vrácena');
    await loadAuditLog();
    await window.reloadAdminDataIfLoaded?.();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export async function rollbackToAuditEntry(targetId, ts) {
  if (!confirm(`Opravdu si přejete provést hromadný návrat v čase k bodu #${targetId} (${ts})?\n\nVšechny úpravy, nově přidaní účastníci i smazání, které se staly od tohoto okamžiku po současnost, budou vráceny zpět.`)) {
    return;
  }
  try {
    const res = await apiFetch(`/api/admin/audit/${targetId}/rollback-to`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při hromadném návratu v čase');

    const count = data.result?.count ?? 0;
    const skipped = data.result?.skipped ?? 0;
    showActionToast(`Návrat v čase dokončen (vráceno ${count} akcí${skipped ? `, přeskočeno ${skipped}` : ''})`);
    await loadAuditLog();
    await window.reloadAdminDataIfLoaded?.();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export async function deleteAuditEntry(id) {
  if (!confirm(`Opravdu si přejete smazat auditní záznam #${id}?`)) return;
  try {
    const res = await apiFetch(`/api/admin/audit/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání záznamu');
    }
    showActionToast('Záznam byl smazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export async function clearAllAuditLog() {
  if (!confirm('Opravdu si přejete smazat audit log? Zálohy smazaných účastníků zůstanou pro obnovu zachovány. Ostatní záznamy smažete nevratně.')) return;
  try {
    const res = await apiFetch('/api/admin/audit', { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání audit logu');
    }
    const data = await res.json().catch(() => ({}));
    showActionToast(data.kept ? `Audit log byl promazán (ponecháno ${data.kept} záloh smazaných účastníků)` : 'Audit log byl promazán');
    loadAuditLog();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

if (typeof window !== 'undefined') {
  window.loadAuditLog = loadAuditLog;
  window.revertAuditEntry = revertAuditEntry;
  window.rollbackToAuditEntry = rollbackToAuditEntry;
  window.deleteAuditEntry = deleteAuditEntry;
  window.clearAllAuditLog = clearAllAuditLog;
}
