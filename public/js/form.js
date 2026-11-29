// ==========================================================================
//  Client logic for Internal Win98 Form Studio – composition root
//  (tabs, about modal, participant link, session check, mode switcher, boot,
//   window.* bridge). Feature modules live in ./form/.
// ==========================================================================

import { applyDesktopUserWindow } from './admin/core/api.js';
import { showActionToast } from './admin/core/toast.js';
import { onEditFieldSourceChange, onEditFieldCatalogChange, onEditFieldCatalogColumnChange, onCustomFieldSourceChange, onCustomFieldCatalogChange } from './form/catalog-source.js';
import { hasStudioAccessPerm, hasStudioManagePerm, hasDatabasesManagePerm, studio } from './form/studio-state.js';
import { focusApp, closeApp, minimizeApp, toggleMaximizeApp, loadPublicForms, updateFormHeaderInfo, onSelectPublicForm } from './form/studio-shell.js';
import { loadRecordById, clearEditRecord, submitForm } from './form/test-fill-mode.js';
import { loadInternalAccommodation, selectInternalHouse, selectInternalBed, clearInternalSelectedBed, toggleBuilderAccommodationMap, renderInternalAccommodationPicker } from './form/accommodation-studio.js';
import { filterBuilderByCategory, filterBuilderFields, renderFormBuilder, onBuilderRowToggle, builderToggleAllFields, saveFormBuilderConfig, openEditFieldModal, updateOptionsCounter, closeEditFieldModal, onEditFieldTypeChange, onModalDeleteFieldClick, submitEditFieldModal, deleteFieldFromBuilder } from './form/builder-fields.js';
import { openAddCustomFieldModal, closeAddCustomFieldModal, onCustomFieldTypeChange, submitAddCustomField, deleteCustomQuestion } from './form/custom-field-modal.js';
import { openPublicFormsManager, closePublicFormsManager, openPubRenameFormBox, closePubRenameFormBox, submitPubRenameForm, deletePublicForm, selectPublicFormFromModal, openPublicCreateFormDialog, closePublicCreateFormDialog, autoGenPubSlug, submitPublicCreateForm } from './form/forms-history-modal.js';

window.showActionToast = showActionToast;

// --------------------------------------------------- Property Sheet Tabs ----
function bindTabEvents() {
  document.querySelectorAll('#tabBar .win-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', (e) => {
      e.preventDefault();
      document.querySelectorAll('#tabBar .win-tab').forEach((b) => b.classList.remove('active'));
      tabBtn.classList.add('active');
      const target = tabBtn.dataset.tab;
      const sections = document.querySelectorAll('.tab-section');

      if (target === 'tab-all') {
        sections.forEach((sec) => (sec.style.display = 'block'));
      } else {
        sections.forEach((sec) => {
          sec.style.display = sec.dataset.section === target ? 'block' : 'none';
        });
      }
    });
  });
}

// ------------------------------------------------- Modal Dialog Helpers ----
function showModal({ title = 'Informace', text = '', icon = 'ℹ️', bigIcon = 'ℹ️' }) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalIcon').textContent = icon;
  document.getElementById('modalBigIcon').textContent = bigIcon;
  document.getElementById('modalBody').innerHTML = text;
  document.getElementById('modalBackdrop').style.display = 'flex';
  const okBtn = document.getElementById('modalOkBtn');
  if (okBtn) okBtn.focus();
}

function closeModal() {
  document.getElementById('modalBackdrop').style.display = 'none';
}

function showAboutDialog() {
  showModal({
    title: 'O programu Registrace',
    icon: '❓',
    bigIcon: '🪟',
    text: `<b>Interní studio formulářů &amp; Registrace MC 2026</b><br>
           Verze 2.0 (Windows 98 Retro Edition pro vedoucí)<br><br>
           Zde si s vedoucími připravíte, upravíte a otestujete registrační formuláře. Pro účastníky pak sdílíte čistý nezávislý web na adrese <code>/f/kod-akce</code>.<br><br>
           Pro správu dat přejděte do <a href="/admin" style="color:var(--w98-navy); font-weight:bold;">Administrativy</a>.`
  });
}

// ----------------------------------------- Participant Link & Status Controls ----
async function copyParticipantLink(customSlug) {
  const slug = customSlug || studio.currentForm?.slug || 'hlavni-2026';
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

function openParticipantPreview(customSlug) {
  const slug = customSlug || studio.currentForm?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

async function toggleFormActiveQuick() {
  if (!studio.currentForm) return;
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění měnit stav formuláře', 'error');
    return;
  }
  const nextActive = studio.currentForm.is_active ? 0 : 1;
  try {
    const res = await fetch(`/api/admin/forms/${studio.currentForm.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ isActive: !!nextActive }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při změně stavu');
    studio.currentForm = data.form;
    const idx = studio.availableForms.findIndex((f) => f.id === studio.currentForm.id);
    if (idx >= 0) studio.availableForms[idx] = studio.currentForm;
    updateFormHeaderInfo();
    if (studio.currentMode === 'builder') {
      const sel = document.getElementById('builderIsActive');
      if (sel) sel.value = String(studio.currentForm.is_active ? 1 : 0);
    }
    showActionToast(studio.currentForm.is_active ? 'Formulář otevřen pro veřejnost' : 'Formulář uzavřen pro veřejnost');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

// Check if current session is an admin
async function checkAdminSession() {
  try {
    const res = await fetch(`/api/me?_t=${Date.now()}`);
    const data = await res.json();
    studio.currentUser = data.user;
    if (!studio.currentUser || studio.currentUser.status !== 'active' || !hasStudioAccessPerm()) {
      window.location.href = '/admin';
      return;
    }

    const titleEl = document.getElementById('windowTitle');
    if (titleEl) {
      titleEl.textContent = 'Formulář a studio';
    }

    const perms = studio.currentUser.permissions || {};
    const isSuper = !!perms.superadmin;
    applyDesktopUserWindow({
      winEl: document.getElementById('studioDesktopUserWindow'),
      badgeEl: document.getElementById('studioDesktopUserBadge'),
      roleEl: document.getElementById('studioDesktopUserRole'),
      user: studio.currentUser
    });
    const accessDatabases = isSuper || (perms.accessDatabases !== undefined ? !!perms.accessDatabases : true);
    const accessAdmin = isSuper || (perms.accessAdmin !== undefined ? !!perms.accessAdmin : true);
    const accessKiosk = isSuper || (perms.accessKiosk !== undefined ? !!perms.accessKiosk : true);
    const canService = isSuper || !!perms.canService;
    const canManageStudio = hasStudioManagePerm();
    const canManageDb = hasDatabasesManagePerm();
    const canEditRecords = isSuper || !!perms.canEdit;

    const setIconVis = (id, show) => {
      const el = document.getElementById(id);
      if (el) el.style.display = show ? 'flex' : 'none';
    };
    setIconVis('studioDesktopIconDatabases', accessDatabases);
    setIconVis('studioDesktopIconAdmin', accessAdmin);
    setIconVis('studioDesktopIconKiosk', accessKiosk);
    setIconVis('studioDesktopIconService', canService);

    const builderBtn = document.getElementById('modeBuilderBtn');
    if (builderBtn) {
      builderBtn.style.display = canManageStudio ? 'inline-flex' : 'none';
      builderBtn.disabled = !canManageStudio;
    }
    const editBtn = document.getElementById('modeEditBtn');
    if (editBtn) {
      editBtn.style.display = canEditRecords ? 'inline-flex' : 'none';
      editBtn.disabled = !canEditRecords;
    }
    const statusToggleBtn = document.getElementById('quickStatusToggleBtn');
    if (statusToggleBtn) statusToggleBtn.disabled = !canManageStudio;

    const newBtn = document.getElementById('publicNewFormBtn');
    if (newBtn) newBtn.style.display = canManageDb ? 'inline-block' : 'none';

    const modalNewBtn = document.getElementById('modalCreateNewFormBtn');
    if (modalNewBtn) modalNewBtn.style.display = canManageDb ? 'inline-block' : 'none';
  } catch (e) {
    studio.currentUser = null;
  }
}

// ---------------------------------------------------- Mode Switcher Logic ----
function switchFormMode(mode, { silent = false } = {}) {
  const fillBtn = document.getElementById('modeFillBtn');
  const builderBtn = document.getElementById('modeBuilderBtn');
  const editBtn = document.getElementById('modeEditBtn');

  const editBar = document.getElementById('editModeBar');
  const tabBar = document.getElementById('tabBar');
  const regForm = document.getElementById('regForm');
  const builderView = document.getElementById('builderModeView');
  const submitBtn = document.getElementById('submitBtn');

  if (mode === 'builder' && !hasStudioManagePerm()) {
    if (!silent) showActionToast('Nemáte oprávnění upravovat šablonu formuláře', 'error');
    if (studio.currentMode !== 'fill') switchFormMode('fill', { silent: true });
    return;
  }
  if (mode === 'edit' && (!studio.currentUser || (!studio.currentUser.permissions?.canEdit && !studio.currentUser.permissions?.superadmin))) {
    if (!silent) showActionToast('Nemáte oprávnění upravovat záznamy', 'error');
    return;
  }

  studio.currentMode = mode;

  [fillBtn, builderBtn, editBtn].forEach((b) => {
    if (!b) return;
    b.style.background = '';
    b.style.fontWeight = 'normal';
  });

  if (mode === 'builder') {
    if (builderBtn) {
      builderBtn.style.background = '#ffffaa';
      builderBtn.style.fontWeight = 'bold';
    }
    if (editBar) editBar.style.display = 'none';
    if (tabBar) tabBar.style.display = 'none';
    if (regForm) regForm.style.display = 'none';
    if (builderView) builderView.style.display = 'flex';
    renderFormBuilder();
    updateFormHeaderInfo();
    if (!silent) showActionToast('Editor formuláře aktivní');
  } else if (mode === 'edit') {
    if (editBtn) {
      editBtn.style.background = '#ffffaa';
      editBtn.style.fontWeight = 'bold';
    }
    if (builderView) builderView.style.display = 'none';
    if (tabBar) tabBar.style.display = 'flex';
    if (regForm) regForm.style.display = 'flex';
    if (editBar) editBar.style.display = 'flex';
    const idInput = document.getElementById('editRecordIdInput');
    if (idInput) idInput.focus();
    if (submitBtn) submitBtn.innerHTML = '<span>💾 Uložit úpravy záznamu</span>';
    updateFormHeaderInfo();
    if (!silent) showActionToast('Režim úprav záznamu aktivní');
  } else {
    // 'fill' mode
    if (fillBtn) {
      fillBtn.style.background = '#ffffaa';
      fillBtn.style.fontWeight = 'bold';
    }
    if (builderView) builderView.style.display = 'none';
    if (editBar) editBar.style.display = 'none';
    if (tabBar) tabBar.style.display = 'flex';
    if (regForm) regForm.style.display = 'flex';
    clearEditRecord(false);
    if (submitBtn) submitBtn.innerHTML = '<span>💾 Odeslat registraci</span>';
    updateFormHeaderInfo();
    if (!silent) showActionToast('Testovací vyplňovací mód');
  }
}

// ------------------------------------------------ Boot Initialization ----
window.addEventListener('DOMContentLoaded', async () => {
  bindTabEvents();
  await checkAdminSession();
  await loadPublicForms();

  const params = new URLSearchParams(window.location.search);
  const editId = params.get('edit');
  const modeParam = params.get('mode');
  const canEditRecords = Boolean(studio.currentUser?.permissions?.superadmin || studio.currentUser?.permissions?.canEdit);
  if (editId && canEditRecords) {
    switchFormMode('edit', { silent: true });
    const idInput = document.getElementById('editRecordIdInput');
    if (idInput) {
      idInput.value = editId;
      loadRecordById();
    }
  } else if (modeParam === 'fill' || !hasStudioManagePerm()) {
    switchFormMode('fill', { silent: true });
  } else {
    // Default to 'builder' as primary mode in Form Studio
    switchFormMode('builder', { silent: true });
  }
});

// Window Global Exports
window.focusApp = focusApp;
window.closeApp = closeApp;
window.minimizeApp = minimizeApp;
window.toggleMaximizeApp = toggleMaximizeApp;
window.showAboutDialog = showAboutDialog;
window.showModal = showModal;
window.closeModal = closeModal;
window.switchFormMode = switchFormMode;
window.onSelectPublicForm = onSelectPublicForm;
window.copyParticipantLink = copyParticipantLink;
window.openParticipantPreview = openParticipantPreview;
window.toggleFormActiveQuick = toggleFormActiveQuick;
window.onBuilderRowToggle = onBuilderRowToggle;
window.builderToggleAllFields = builderToggleAllFields;
window.filterBuilderByCategory = filterBuilderByCategory;
window.filterBuilderFields = filterBuilderFields;
window.saveFormBuilderConfig = saveFormBuilderConfig;
window.openAddCustomFieldModal = openAddCustomFieldModal;
window.closeAddCustomFieldModal = closeAddCustomFieldModal;
window.onCustomFieldTypeChange = onCustomFieldTypeChange;
window.onCustomFieldSourceChange = onCustomFieldSourceChange;
window.onCustomFieldCatalogChange = onCustomFieldCatalogChange;
window.submitAddCustomField = submitAddCustomField;
window.openEditFieldModal = openEditFieldModal;
window.closeEditFieldModal = closeEditFieldModal;
window.onEditFieldTypeChange = onEditFieldTypeChange;
window.onEditFieldSourceChange = onEditFieldSourceChange;
window.onEditFieldCatalogChange = onEditFieldCatalogChange;
window.onEditFieldCatalogColumnChange = onEditFieldCatalogColumnChange;
window.onModalDeleteFieldClick = onModalDeleteFieldClick;
window.submitEditFieldModal = submitEditFieldModal;
window.updateOptionsCounter = updateOptionsCounter;
window.deleteFieldFromBuilder = deleteFieldFromBuilder;
window.deleteCustomQuestion = deleteCustomQuestion;
window.loadRecordById = loadRecordById;
window.clearEditRecord = clearEditRecord;
window.toggleBuilderAccommodationMap = toggleBuilderAccommodationMap;
window.selectInternalHouse = selectInternalHouse;
window.selectInternalBed = selectInternalBed;
window.clearInternalSelectedBed = clearInternalSelectedBed;
window.loadInternalAccommodation = loadInternalAccommodation;
window.renderInternalAccommodationPicker = renderInternalAccommodationPicker;
window.openPublicFormsManager = openPublicFormsManager;
window.closePublicFormsManager = closePublicFormsManager;
window.openPubRenameFormBox = openPubRenameFormBox;
window.closePubRenameFormBox = closePubRenameFormBox;
window.submitPubRenameForm = submitPubRenameForm;
window.deletePublicForm = deletePublicForm;
window.selectPublicFormFromModal = selectPublicFormFromModal;
window.openPublicCreateFormDialog = openPublicCreateFormDialog;
window.closePublicCreateFormDialog = closePublicCreateFormDialog;
window.autoGenPubSlug = autoGenPubSlug;
window.submitPublicCreateForm = submitPublicCreateForm;
window.submitForm = submitForm;
