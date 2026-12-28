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

/** Permission key → checkbox id in the permissions dialog. */
const PERM_CHECKBOX_IDS = {
  accessAdmin: 'permAccessAdmin',
  canCreate: 'permUserCanCreate',
  canEdit: 'permUserCanEdit',
  canDelete: 'permUserCanDelete',
  canExport: 'permUserCanExport',
  canStats: 'permUserCanStats',
  canEmail: 'permUserCanEmail',
  canLiveMail: 'permUserCanLiveMail',
  canPayments: 'permUserCanPayments',
  canPrint: 'permUserCanPrint',
  canService: 'permUserCanService',
  canSync: 'permUserCanSync',
  canBackups: 'permUserCanBackups',
  canAudit: 'permUserCanAudit',
  accessKiosk: 'permAccessKiosk',
  canEditKiosk: 'permCanEditKiosk',
  accessDatabases: 'permAccessDatabases',
  canManageDatabases: 'permCanManageDatabases',
  accessStudio: 'permAccessStudio',
  canManageStudio: 'permCanManageStudio',
  canCatalogs: 'permUserCanCatalogs',
};

/** Rights that only work inside a module; without the module they are saved as off. */
const MODULE_RIGHTS = {
  accessAdmin: ['canCreate', 'canEdit', 'canDelete', 'canExport', 'canStats', 'canEmail', 'canLiveMail', 'canPayments', 'canPrint'],
  accessKiosk: ['canEditKiosk'],
  accessDatabases: ['canManageDatabases'],
  accessStudio: ['canManageStudio'],
};

/** Rights implied by canService; without it they work on their own. */
const SERVICE_RIGHTS = ['canSync', 'canBackups', 'canAudit'];

/** Calls the users API and returns the parsed body; any failure ends as an Error with a Czech message. */
async function requestUsersApi(path, options, fallbackError) {
  let res;
  try {
    res = await apiFetch(`/api/admin/users${path}`, options);
  } catch (err) {
    throw err instanceof TypeError ? new Error('Server není dostupný, zkuste to znovu.') : err;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || fallbackError);
  return data;
}

export async function loadUsers(isManual = false) {
  try {
    const users = await requestUsersApi('', undefined, 'Nepodařilo se načíst uživatele.');
    const tbody = document.getElementById('usersTableBody');
    if (!tbody) return;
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
              ${!hasServiceMod && u.canSync ? '<span class="badge-tag" title="Synchronizace">🔄 Sync</span>' : ''}
              ${!hasServiceMod && u.canBackups ? '<span class="badge-tag" title="Zálohy">💾 Zálohy</span>' : ''}
              ${!hasServiceMod && u.canAudit ? '<span class="badge-tag" title="Audit">📜 Audit</span>' : ''}
              ${(!hasAdminMod || (!u.canCreate && !u.canEdit && !u.canDelete && !u.canExport && !u.canStats && !u.canEmail && !u.canLiveMail && !u.canPayments && !u.canPrint)) && !(hasKioskMod && canEditKiosk) && !(hasDbMod && canManageDb) && !(hasStudioMod && canManageStudio) && !canCatalogs && !u.canSync && !u.canBackups && !u.canAudit ? '<span style="color:#888;">Pouze čtení</span>' : ''}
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
              <button class="win-btn btn-default" style="padding: 1px 6px; font-weight: bold; background: #c6efce;" data-action="approve-user" data-user-id="${uid}">
                ✔ Schválit přístup
              </button>
              <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${uid}" title="Zamítnout a smazat žádost">
                ❌ Zamítnout
              </button>
            ` : `
              <button class="win-btn" style="padding: 1px 6px;" data-action="edit-perm" data-user-id="${uid}">
                ⚙️ Nastavit práva
              </button>
              ${uid !== adminState.currentUser?.id ? `
                <button class="win-btn" style="padding: 1px 5px; margin-left: 2px;" data-action="delete-user" data-user-id="${uid}" title="Smazat uživatele">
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
    showActionToast(err.message, 'error');
  }
}

function setDetailContainerDisabled(boxId, disabled) {
  const box = document.getElementById(boxId);
  if (!box) return;
  box.style.opacity = disabled ? '0.45' : '1';
  box.querySelectorAll('input, button, select').forEach((el) => {
    el.disabled = Boolean(disabled);
  });
}

const permCheckbox = (key) => document.getElementById(PERM_CHECKBOX_IDS[key]);
const permKeys = Object.keys(PERM_CHECKBOX_IDS);

function setPermChecks(checks) {
  for (const [key, value] of Object.entries(checks)) {
    const el = permCheckbox(key);
    if (el) el.checked = Boolean(value);
  }
}

/** Current state of the dialog: `{ checks: { [permissionKey]: boolean }, columns: string[] }`. */
function readPermForm() {
  return {
    checks: Object.fromEntries(permKeys.map((key) => [key, Boolean(permCheckbox(key)?.checked)])),
    columns: [...document.querySelectorAll('.user-perm-col-check')].filter((cb) => cb.checked).map((cb) => cb.value),
  };
}

function setPermColumns(isChecked) {
  document.querySelectorAll('.user-perm-col-check').forEach((cb) => {
    cb.checked = isChecked(cb.value);
  });
}

export function onModulePermToggle() {
  const edit = adminState.userPermEdit;
  const isSuperRole = document.getElementById('permUserRole')?.value === 'superadmin';
  const locked = isSuperRole || Boolean(edit?.isSelf);

  if (edit && isSuperRole && !edit.adminForm) {
    edit.adminForm = readPermForm();
    setPermChecks(Object.fromEntries(permKeys.map((key) => [key, true])));
    setPermColumns(() => true);
  } else if (edit?.adminForm && !isSuperRole) {
    const { checks, columns } = edit.adminForm;
    edit.adminForm = null;
    setPermChecks(checks);
    setPermColumns((key) => columns.includes(key));
  }

  const isOn = (key) => Boolean(permCheckbox(key)?.checked);
  const serviceOn = isOn('canService');
  if (edit && !isSuperRole) {
    if (serviceOn) {
      edit.withoutService ??= Object.fromEntries(SERVICE_RIGHTS.map((key) => [key, isOn(key)]));
      setPermChecks(Object.fromEntries(SERVICE_RIGHTS.map((key) => [key, true])));
    } else if (edit.withoutService) {
      setPermChecks(edit.withoutService);
      edit.withoutService = null;
    }
  }

  for (const key of [...Object.keys(MODULE_RIGHTS), 'canService', 'canCatalogs']) {
    const el = permCheckbox(key);
    if (el) el.disabled = locked;
    if (el?.parentElement) el.parentElement.style.opacity = locked ? '0.45' : '1';
  }
  setDetailContainerDisabled('permAdminDetailsBox', !isOn('accessAdmin') || locked);
  setDetailContainerDisabled('permServiceDetailsBox', serviceOn || locked);
  setDetailContainerDisabled('permKioskDetailsBox', !isOn('accessKiosk') || locked);
  setDetailContainerDisabled('permDatabasesDetailsBox', !isOn('accessDatabases') || locked);
  setDetailContainerDisabled('permStudioDetailsBox', !isOn('accessStudio') || locked);
}

/** Values to save. For the superadmin role the original rights stay stored, the role itself grants everything. */
function collectPermValues(edit) {
  const { checks, columns } = edit.adminForm || readPermForm();
  const rights = { ...checks };
  for (const [moduleKey, keys] of Object.entries(MODULE_RIGHTS)) {
    if (!rights[moduleKey]) for (const key of keys) rights[key] = false;
  }
  return {
    role: document.getElementById('permUserRole').value,
    status: document.getElementById('permUserStatus').value,
    rights,
    columns,
  };
}

/**
 * Body for PATCH: only what changed in the dialog since it was opened, so rights and columns
 * it does not show, or that another admin changed meanwhile, stay as they are.
 */
function buildPermChanges(before, after) {
  const body = {};
  if (after.role !== before.role) body.role = after.role;
  if (after.status !== before.status) body.status = after.status;
  const changed = new Set(permKeys.filter((key) => after.rights[key] !== before.rights[key]));
  // A switched module decides about its whole group.
  for (const [moduleKey, keys] of Object.entries({ ...MODULE_RIGHTS, canService: SERVICE_RIGHTS })) {
    if (changed.has(moduleKey)) keys.forEach((key) => changed.add(key));
  }
  if (after.rights.canService && !changed.has('canService')) SERVICE_RIGHTS.forEach((key) => changed.delete(key));
  for (const key of changed) body[key] = after.rights[key];
  const addColumns = after.columns.filter((key) => !before.columns.includes(key));
  const removeColumns = before.columns.filter((key) => !after.columns.includes(key));
  if (addColumns.length) body.addColumns = addColumns;
  if (removeColumns.length) body.removeColumns = removeColumns;
  return body;
}

export async function openUserPermModal(userId, approveRequested = false) {
  const edit = { userId, isSelf: userId === adminState.currentUser?.id, isApproving: false, adminForm: null, withoutService: null, saving: false };
  adminState.userPermEdit = edit;
  try {
    const users = await requestUsersApi('', undefined, 'Nepodařilo se načíst uživatele.');
    if (adminState.userPermEdit !== edit) return;
    const u = users.find((x) => x.id === userId);
    if (!u) {
      showActionToast('Uživatel s ID ' + userId + ' nebyl nalezen.', 'error');
      return;
    }
    // Someone else may have handled the request since the list was loaded.
    const isApproving = approveRequested && u.status === 'pending';
    edit.isApproving = isApproving;

    const actorIsRootOwner = isRootOwnerUser(adminState.currentUser);
    if (isRootOwnerUser(u)) {
      showActionToast('Tento účet je chráněný a nelze jej upravovat.', 'error');
      return;
    }
    if (u.role === 'superadmin' && !actorIsRootOwner) {
      showActionToast('Pouze hlavní vlastník smí upravovat účty superadminů.', 'error');
      return;
    }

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
      roleSel.disabled = edit.isSelf;
    }
    const statusSel = document.getElementById('permUserStatus');
    statusSel.value = isApproving ? 'active' : u.status;
    statusSel.disabled = edit.isSelf;
    const saveBtn = document.getElementById('permUserSaveBtn');
    if (saveBtn) saveBtn.disabled = edit.isSelf;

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
    setChk('permUserCanSync', !!u.canSync);
    setChk('permUserCanBackups', !!u.canBackups);
    setChk('permUserCanAudit', !!u.canAudit);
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

    // Rights stored next to canService only mirror it, so switching Servis off starts from none.
    if (u.canService) edit.withoutService = Object.fromEntries(SERVICE_RIGHTS.map((key) => [key, false]));
    edit.before = collectPermValues(edit);
    onModulePermToggle();
    openModal('userPermModalBackdrop');
  } catch (err) {
    showActionToast('Chyba při otevírání oprávnění: ' + err.message, 'error');
  }
}

export function closeUserPermModal() {
  closeModal('userPermModalBackdrop');
  adminState.userPermEdit = null;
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
  const edit = adminState.userPermEdit;
  if (!edit?.before || edit.saving || edit.isSelf) return;

  const after = collectPermValues(edit);
  const body = edit.isApproving
    ? { role: after.role, status: after.status, ...after.rights, columns: after.columns }
    : buildPermChanges(edit.before, after);
  if (!Object.keys(body).length) {
    showActionToast('Oprávnění beze změny');
    closeUserPermModal();
    return;
  }

  const saveBtn = document.getElementById('permUserSaveBtn');
  edit.saving = true;
  if (saveBtn) saveBtn.disabled = true;
  try {
    const approves = edit.isApproving && after.status === 'active';
    await requestUsersApi(`/${edit.userId}${approves ? '/approve' : ''}`, {
      method: approves ? 'POST' : 'PATCH',
      body: JSON.stringify(body),
    }, 'Oprávnění se nepodařilo uložit.');
    showActionToast('Oprávnění uživatele uložena');
    if (adminState.userPermEdit === edit) closeUserPermModal();
    loadUsers();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    edit.saving = false;
    if (saveBtn && (!adminState.userPermEdit || adminState.userPermEdit === edit)) saveBtn.disabled = false;
  }
}

export async function deleteUser(userId) {
  if (!confirm('Opravdu si přejete smazat tohoto uživatele ze systému?')) return;
  try {
    await requestUsersApi(`/${userId}`, { method: 'DELETE' }, 'Uživatele se nepodařilo smazat.');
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
