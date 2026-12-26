// =============================================================================
//  Win98 Admin Module: Správa uživatelů a oprávnění (Service okno – záložka Uživatelé)
// =============================================================================

import {
  apiFetch,
  escapeHtml,
  showActionToast,
  isRootOwnerUser,
  isPinkUser,
  adminState,
  openModal,
  closeModal
} from '../core/index.js';

export async function loadUsers(isManual = false) {
  try {
    const res = await apiFetch('/api/admin/users');
    const users = await res.json();
    const tbody = document.getElementById('usersTableBody');
    if (!tbody) return;
    if (!res.ok) {
      showActionToast(users?.error || 'Nepodařilo se načíst uživatele.', 'error');
      return;
    }
    if (isManual) showActionToast('Seznam uživatelů obnoven');

    const actorIsRootOwner = isRootOwnerUser(adminState.currentUser);

    tbody.innerHTML = users.map((u) => {
      const isPending = u.status === 'pending';
      const targetIsRootOwner = isRootOwnerUser(u);
      const isTargetSuper = u.role === 'superadmin' || targetIsRootOwner;
      const isLockedForActor = targetIsRootOwner || (isTargetSuper && !actorIsRootOwner);
      const p = u.permissions || {};
      const hasAdminMod = isTargetSuper || (u.accessAdmin !== undefined ? !!u.accessAdmin : (p.accessAdmin !== undefined ? !!p.accessAdmin : true));
      const hasServiceMod = isTargetSuper || !!u.canService || !!p.canService;
      const hasKioskMod = isTargetSuper || (u.accessKiosk !== undefined ? !!u.accessKiosk : (p.accessKiosk !== undefined ? !!p.accessKiosk : true));
      const hasDbMod = isTargetSuper || (u.accessDatabases !== undefined ? !!u.accessDatabases : (p.accessDatabases !== undefined ? !!p.accessDatabases : true));
      const hasStudioMod = isTargetSuper || (u.accessStudio !== undefined ? !!u.accessStudio : (p.accessStudio !== undefined ? !!p.accessStudio : true));

      const canEditKiosk = isTargetSuper || (u.canEditKiosk !== undefined ? !!u.canEditKiosk : !!p.canEditKiosk);
      const canManageDb = isTargetSuper || (u.canManageDatabases !== undefined ? !!u.canManageDatabases : !!p.canManageDatabases);
      const canManageStudio = isTargetSuper || (u.canManageStudio !== undefined ? !!u.canManageStudio : !!p.canManageStudio);
      const canCatalogs = isTargetSuper || !!u.canCatalogs;

      const uid = Number(u.id) || 0;
      return `
        <tr data-user-id="${uid}" data-user-pending="${isPending ? '1' : '0'}" style="${isPending ? 'background: #fff8e0;' : ''}">
          <td style="font-weight: bold; text-align: center;">${uid}</td>
          <td>${targetIsRootOwner ? `<span class="root-owner-frame">👑 ${escapeHtml(u.name || u.email)}</span>` : isPinkUser(u) ? `<span class="pink-user-frame">🌸 ${escapeHtml(u.name || u.email)}</span>` : `<b>${escapeHtml(u.name || '—')}</b>`}</td>
          <td>${escapeHtml(u.email)}</td>
          <td><span class="badge-tag ${isTargetSuper ? 'badge-blue' : ''}">${escapeHtml(isTargetSuper ? 'superadmin' : u.role)}</span></td>
          <td>
            <span class="badge-tag ${u.status === 'active' ? 'badge-green' : isPending ? 'badge-yellow' : 'badge-red'}">
              ${isPending ? '⏳ Čeká na schválení' : escapeHtml(u.status)}
            </span>
          </td>
          <td style="font-size: 10px;">
            ${isTargetSuper ? '<i>Všechny (Superadmin)</i>' : hasAdminMod ? `<b>${u.rawColumns?.length || 0}</b> sloupců` : '<span style="color:#888;">—</span>'}
          </td>
          <td style="font-size: 11px;">
            ${isTargetSuper ? '<span class="badge-tag badge-blue">Plný přístup</span>' : `
              ${hasAdminMod && u.canCreate ? '<span class="badge-tag badge-blue" title="Může vytvářet nové registrace">➕ Nová</span> ' : ''}
              ${hasAdminMod && u.canEdit ? '<span class="badge-tag badge-green" title="Může upravovat data">✏️ Edit</span> ' : ''}
              ${hasAdminMod && u.canDelete ? '<span class="badge-tag badge-red" title="Může mazat záznamy">❌ Smazat</span> ' : ''}
              ${hasAdminMod && u.canExport ? '<span class="badge-tag" title="Může exportovat">📄 Export</span> ' : ''}
              ${hasAdminMod && u.canStats ? '<span class="badge-tag" title="Statistika">📈 Stat</span> ' : ''}
              ${hasAdminMod && u.canEmail ? '<span class="badge-tag" title="Pošta">✉️ Pošta</span> ' : ''}
              ${hasAdminMod && u.canLiveMail ? '<span class="badge-tag" title="Pošta Live">📡 Live</span> ' : ''}
              ${hasAdminMod && u.canPayments ? '<span class="badge-tag" title="Platby">💰 Platby</span> ' : ''}
              ${hasAdminMod && u.canPrint ? '<span class="badge-tag" title="Tiskárna">🖨️ Tisk</span> ' : ''}
              ${hasKioskMod && canEditKiosk ? '<span class="badge-tag" title="Párování NFC a Check-in">🪪 Edit Kiosek</span> ' : ''}
              ${hasDbMod && canManageDb ? '<span class="badge-tag" title="Zakládání a mazání databází">📁 Správa DB</span> ' : ''}
              ${hasStudioMod && canManageStudio ? '<span class="badge-tag" title="Úprava otázek ve studiu">📝 Edit Studio</span>' : ''}
              ${canCatalogs ? '<span class="badge-tag" title="Správa číselníků">📚 Číselníky</span>' : ''}
              ${(!hasAdminMod || (!u.canCreate && !u.canEdit && !u.canDelete && !u.canExport && !u.canStats && !u.canEmail && !u.canLiveMail && !u.canPayments && !u.canPrint)) && !(hasKioskMod && canEditKiosk) && !(hasDbMod && canManageDb) && !(hasStudioMod && canManageStudio) && !canCatalogs ? '<span style="color:#888;">Pouze čtení</span>' : ''}
            `}
          </td>
          <td style="font-size: 11px;">
            ${isTargetSuper ? '<span class="badge-tag badge-blue">Všechny moduly</span>' : `
              ${hasAdminMod ? '<span class="badge-tag badge-blue">🔐 Admin</span> ' : ''}
              ${hasServiceMod ? '<span class="badge-tag badge-green">🛠️ Servis</span> ' : ''}
              ${hasKioskMod ? '<span class="badge-tag">🪪 Kiosek</span> ' : ''}
              ${hasDbMod ? '<span class="badge-tag">📁 Databáze</span> ' : ''}
              ${hasStudioMod ? '<span class="badge-tag">📝 Studio</span>' : ''}
              ${!hasAdminMod && !hasServiceMod && !hasKioskMod && !hasDbMod && !hasStudioMod ? '<span style="color:#888;">Žádný modul</span>' : ''}
            `}
          </td>
          <td style="white-space: nowrap;">
            ${isLockedForActor ? `
              <span class="badge-tag" style="background:#eee;color:#555;border:1px solid #999;">🔒</span>
            ` : isPending ? `
              <button class="win-btn btn-default" style="padding: 1px 6px; font-weight: bold; background: #c6efce;" data-action="approve-user" data-user-id="${uid}" onclick="openUserPermModal(${uid}, true)">
                ✔ Schválit přístup
              </button>
              <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${uid}" onclick="deleteUser(${uid})" title="Zamítnout a smazat žádost">
                ❌ Zamítnout
              </button>
            ` : `
              <button class="win-btn" style="padding: 1px 6px;" data-action="edit-perm" data-user-id="${uid}" onclick="openUserPermModal(${uid}, false)">
                ⚙️ Nastavit práva
              </button>
              ${uid !== adminState.currentUser?.id ? `
                <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${uid}" onclick="deleteUser(${uid})" title="Smazat uživatele">
                  🗑️
                </button>
              ` : ''}
            `}
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('loadUsers error:', err);
  }
}

let cachedUserForPerm = null;
function setDetailContainerDisabled(boxId, disabled) {
  const box = document.getElementById(boxId);
  if (!box) return;
  box.style.opacity = disabled ? '0.45' : '1';
  box.querySelectorAll('input, button, select').forEach((el) => {
    el.disabled = Boolean(disabled);
  });
}

export function onModulePermToggle() {
  const roleVal = document.getElementById('permUserRole')?.value;
  const isSuperRole = roleVal === 'superadmin';
  const adminOn = isSuperRole || Boolean(document.getElementById('permAccessAdmin')?.checked);
  const kioskOn = isSuperRole || Boolean(document.getElementById('permAccessKiosk')?.checked);
  const dbOn = isSuperRole || Boolean(document.getElementById('permAccessDatabases')?.checked);
  const studioOn = isSuperRole || Boolean(document.getElementById('permAccessStudio')?.checked);

  if (isSuperRole) {
    for (const id of ['permAccessAdmin', 'permUserCanService', 'permAccessKiosk', 'permAccessDatabases', 'permAccessStudio']) {
      const el = document.getElementById(id);
      if (el) el.checked = true;
    }
  }

  setDetailContainerDisabled('permAdminDetailsBox', !adminOn || isSuperRole);
  setDetailContainerDisabled('permKioskDetailsBox', !kioskOn || isSuperRole);
  setDetailContainerDisabled('permDatabasesDetailsBox', !dbOn || isSuperRole);
  setDetailContainerDisabled('permStudioDetailsBox', !studioOn || isSuperRole);
}

export async function openUserPermModal(userId, isApproving = false) {
  try {
    const res = await apiFetch('/api/admin/users');
    const users = await res.json();
    const u = users.find((x) => x.id === userId);
    if (!u) {
      showActionToast('Uživatel s ID ' + userId + ' nebyl nalezen.', 'error');
      return;
    }

    const actorIsRootOwner = isRootOwnerUser(adminState.currentUser);
    if (isRootOwnerUser(u)) {
      showActionToast('Tento účet je chráněný a nelze jej upravovat.', 'error');
      return;
    }
    if (u.role === 'superadmin' && !actorIsRootOwner) {
      showActionToast('Pouze hlavní vlastník smí upravovat účty superadminů.', 'error');
      return;
    }

    cachedUserForPerm = u;
    const p = u.permissions || {};
    document.getElementById('permUserId').value = userId;
    document.getElementById('userPermModalTitle').textContent = isApproving
      ? `✔ Schválení administrátora: ${u.name || u.email}`
      : `⚙️ Oprávnění uživatele: ${u.name || u.email}`;

    const roleSel = document.getElementById('permUserRole');
    if (roleSel) {
      roleSel.value = u.role;
      const superOpt = roleSel.querySelector('option[value="superadmin"]');
      if (superOpt) superOpt.disabled = !actorIsRootOwner;
    }
    document.getElementById('permUserStatus').value = isApproving ? 'active' : u.status;

    const setChk = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(val);
    };

    const accessAdmin = isApproving ? true : (u.accessAdmin !== undefined ? !!u.accessAdmin : (p.accessAdmin !== undefined ? !!p.accessAdmin : true));
    const accessKiosk = isApproving ? true : (u.accessKiosk !== undefined ? !!u.accessKiosk : (p.accessKiosk !== undefined ? !!p.accessKiosk : true));
    const accessDatabases = isApproving ? true : (u.accessDatabases !== undefined ? !!u.accessDatabases : (p.accessDatabases !== undefined ? !!p.accessDatabases : true));
    const accessStudio = isApproving ? true : (u.accessStudio !== undefined ? !!u.accessStudio : (p.accessStudio !== undefined ? !!p.accessStudio : true));

    setChk('permAccessAdmin', accessAdmin);
    setChk('permUserCanCreate', isApproving ? true : !!u.canCreate);
    setChk('permUserCanEdit', isApproving ? true : !!u.canEdit);
    setChk('permUserCanDelete', !!u.canDelete);
    setChk('permUserCanExport', isApproving ? true : !!u.canExport);
    setChk('permUserCanStats', isApproving ? true : !!u.canStats);
    setChk('permUserCanEmail', isApproving ? true : !!u.canEmail);
    setChk('permUserCanLiveMail', isApproving ? true : !!u.canLiveMail);
    setChk('permUserCanPayments', isApproving ? true : !!u.canPayments);
    setChk('permUserCanPrint', !!u.canPrint);
    setChk('permUserCanService', !!u.canService);
    setChk('permUserCanCatalogs', !!u.canCatalogs);

    setChk('permAccessKiosk', accessKiosk);
    setChk('permCanEditKiosk', isApproving ? true : (u.canEditKiosk !== undefined ? !!u.canEditKiosk : (p.canEditKiosk !== undefined ? !!p.canEditKiosk : !!u.canEdit)));
    setChk('permAccessDatabases', accessDatabases);
    setChk('permCanManageDatabases', isApproving ? false : (u.canManageDatabases !== undefined ? !!u.canManageDatabases : !!p.canManageDatabases));
    setChk('permAccessStudio', accessStudio);
    setChk('permCanManageStudio', isApproving ? false : (u.canManageStudio !== undefined ? !!u.canManageStudio : !!p.canManageStudio));

    const rawCols = new Set(u.rawColumns || []);
    const grid = document.getElementById('permUserColsGrid');
    grid.innerHTML = adminState.allMetaColumns.map((c) => {
      const checked = isApproving
        ? (!c.sensitive && (!rawCols.size || rawCols.has(c.key)))
        : rawCols.has(c.key);
      return `
      <label class="win-checkbox-label" style="font-size: 11px;">
        <input type="checkbox" class="win-checkbox user-perm-col-check" value="${escapeHtml(c.key)}" ${checked ? 'checked' : ''}>
        <span>${escapeHtml(c.label)} ${c.sensitive ? '<span style="color:#b56500;">⚠</span>' : ''}</span>
      </label>
    `;
    }).join('');

    onModulePermToggle();
    openModal('userPermModalBackdrop');
  } catch (err) {
    showActionToast('Chyba při otevírání oprávnění: ' + err.message, 'error');
  }
}

export function closeUserPermModal() {
  closeModal('userPermModalBackdrop');
  cachedUserForPerm = null;
}

export function setUserColsPreset(preset, silent = false) {
  const checks = document.querySelectorAll('.user-perm-col-check');
  if (preset === 'all') {
    checks.forEach((cb) => (cb.checked = true));
  } else if (preset === 'none') {
    checks.forEach((cb) => (cb.checked = false));
  } else if (preset === 'contacts') {
    const contactsSet = new Set(['first_name', 'last_name', 'email', 'phone', 'city']);
    checks.forEach((cb) => (cb.checked = contactsSet.has(cb.value)));
  } else if (preset === 'logistics') {
    const logSet = new Set(['first_name', 'last_name', 'ticket_type', 'tshirt_size', 'diet', 'allergies', 'accommodation', 'transport']);
    checks.forEach((cb) => (cb.checked = logSet.has(cb.value)));
  }
  if (!silent) showActionToast('Předvolba sloupců nastavena');
}

export async function saveUserPermChanges() {
  const userId = document.getElementById('permUserId').value;
  if (!userId) return;

  const cols = [];
  document.querySelectorAll('.user-perm-col-check:checked').forEach((cb) => cols.push(cb.value));

  const accessAdmin = !!document.getElementById('permAccessAdmin')?.checked;
  const canService = !!document.getElementById('permUserCanService')?.checked;
  const accessKiosk = !!document.getElementById('permAccessKiosk')?.checked;
  const accessDatabases = !!document.getElementById('permAccessDatabases')?.checked;
  const accessStudio = !!document.getElementById('permAccessStudio')?.checked;

  const body = {
    role: document.getElementById('permUserRole').value,
    status: document.getElementById('permUserStatus').value,
    accessAdmin,
    canCreate: accessAdmin && !!document.getElementById('permUserCanCreate')?.checked,
    canEdit: accessAdmin && !!document.getElementById('permUserCanEdit')?.checked,
    canDelete: accessAdmin && !!document.getElementById('permUserCanDelete')?.checked,
    canExport: accessAdmin && !!document.getElementById('permUserCanExport')?.checked,
    canStats: accessAdmin && !!document.getElementById('permUserCanStats')?.checked,
    canEmail: accessAdmin && !!document.getElementById('permUserCanEmail')?.checked,
    canLiveMail: accessAdmin && !!document.getElementById('permUserCanLiveMail')?.checked,
    canPayments: accessAdmin && !!document.getElementById('permUserCanPayments')?.checked,
    canPrint: accessAdmin && !!document.getElementById('permUserCanPrint')?.checked,
    canService,
    canSync: canService,
    canBackups: canService,
    canAudit: canService,
    accessKiosk,
    canEditKiosk: accessKiosk && !!document.getElementById('permCanEditKiosk')?.checked,
    accessDatabases,
    canManageDatabases: accessDatabases && !!document.getElementById('permCanManageDatabases')?.checked,
    accessStudio,
    canManageStudio: accessStudio && !!document.getElementById('permCanManageStudio')?.checked,
    canCatalogs: !!document.getElementById('permUserCanCatalogs')?.checked,
    columns: cols,
  };

  try {
    const res = await apiFetch(`/api/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při ukládání');
    }
    showActionToast('Oprávnění uživatele uložena');
    closeUserPermModal();
    loadUsers();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  }
}

export async function deleteUser(userId) {
  if (!confirm('Opravdu si přejete smazat tohoto uživatele ze systému?')) return;
  try {
    const res = await apiFetch(`/api/admin/users/${userId}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Chyba při mazání');
    }
    showActionToast('Uživatel byl smazán');
    loadUsers();
  } catch (err) {
    showActionToast('Chyba při mazání: ' + err.message, 'error');
  }
}

if (typeof window !== 'undefined') {
  window.loadUsers = loadUsers;
  window.openUserPermModal = openUserPermModal;
  window.closeUserPermModal = closeUserPermModal;
  window.onModulePermToggle = onModulePermToggle;
  window.setUserColsPreset = setUserColsPreset;
  window.saveUserPermChanges = saveUserPermChanges;
  window.deleteUser = deleteUser;
}
