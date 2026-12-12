// ==========================================================================
//  Client logic for Internal Win98 Form Studio – composition root
//  (about modal, participant link, session check, boot, window.* bridge).
//  Studio je jen editor formuláře (issue #170). Feature modules live in ./form/.
// ==========================================================================

import { applyDesktopUserWindow } from './admin/core/api.js';
import { showActionToast } from './admin/core/toast.js';
import { copyLinkWithLabel, copyLinkToast } from './admin/core/copy-link.js';
import { onEditFieldSourceChange, onEditFieldCatalogChange, onEditFieldCatalogColumnChange, onCustomFieldSourceChange, onCustomFieldCatalogChange } from './form/catalog-source.js';
import { hasStudioAccessPerm, hasStudioManagePerm, studio } from './form/studio-state.js';
import { focusApp, closeApp, minimizeApp, toggleMaximizeApp, loadPublicForms, updateFormHeaderInfo, onSelectPublicForm, onSelectStudioMode } from './form/studio-shell.js';
import { loadInternalAccommodation, selectInternalHouse, selectInternalBed, clearInternalSelectedBed, toggleBuilderAccommodationMap, renderInternalAccommodationPicker } from './form/accommodation-studio.js';
import { filterBuilderByCategory, filterBuilderFields, renderFormBuilder, onBuilderRowToggle, builderToggleAllFields, saveFormBuilderConfig, openEditFieldModal, updateOptionsCounter, closeEditFieldModal, onEditFieldTypeChange, onModalDeleteFieldClick, submitEditFieldModal, deleteFieldFromBuilder } from './form/builder-fields.js';
import { openAddCustomFieldModal, closeAddCustomFieldModal, onCustomFieldTypeChange, submitAddCustomField, deleteCustomQuestion } from './form/custom-field-modal.js';
import { initLecturerPortalStudio, isLecturerPortalActive, openLecturerPortalPreview, toggleLecturerPortalOpen } from './form/lecturer-portal-studio.js';

window.showActionToast = showActionToast;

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
           Zde s vedoucími připravíte a upravíte registrační formuláře. Pro účastníky pak sdílíte čistý nezávislý web na adrese <code>/f/kod-akce</code> (náhled přes tlačítko 👁️ Otevřít ↗).<br><br>
           Pro správu dat přejděte do <a href="/admin" style="color:var(--w98-navy); font-weight:bold;">Administrativy</a>.`
  });
}

// ----------------------------------------- Participant Link & Status Controls ----
function openParticipantPreview(customSlug) {
  if (isLecturerPortalActive()) return openLecturerPortalPreview();
  const slug = customSlug || studio.currentForm?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

/** Zkopíruje odkaz na účastnický formulář / lektorský portál jako klikací text do e-mailu. */
async function copyStudioShareLink() {
  const form = studio.currentForm;
  if (isLecturerPortalActive()) {
    const label = `🎤 Přihláška pro lektory${form?.is_current_edition ? ` – ${form.title}` : ''}`;
    showActionToast(copyLinkToast(await copyLinkWithLabel(`${window.location.origin}/lektori`, label), 'Odkaz pro lektory'));
    return;
  }
  const slug = form?.slug || 'hlavni-2026';
  const result = await copyLinkWithLabel(`${window.location.origin}/f/${encodeURIComponent(slug)}`, `📝 Přihláška – ${form?.title || slug}`);
  showActionToast(copyLinkToast(result, 'Odkaz pro účastníky'));
}

async function toggleFormActiveQuick() {
  if (isLecturerPortalActive()) return toggleLecturerPortalOpen();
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
    const sel = document.getElementById('builderIsActive');
    if (sel) sel.value = String(studio.currentForm.is_active ? 1 : 0);
    showActionToast(studio.currentForm.is_active ? 'Formulář otevřen pro veřejnost' : 'Formulář uzavřen pro veřejnost');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

// Check if current session is an admin; returns false when the studio must not load
async function checkAdminSession() {
  try {
    const res = await fetch(`/api/me?_t=${Date.now()}`);
    const data = await res.json();
    studio.currentUser = data.user;
    if (!studio.currentUser || studio.currentUser.status !== 'active' || !hasStudioAccessPerm()) {
      window.location.href = '/';
      return false;
    }
    if (!hasStudioManagePerm()) {
      // Studio je jen editor šablony – bez práva ji upravovat nemá uživatel co dělat (issue #170)
      showActionToast('Nemáte oprávnění upravovat formulář – přesměrovávám do Administrativy', 'error');
      setTimeout(() => { window.location.href = '/admin'; }, 1500);
      return false;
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

    const setIconVis = (id, show) => {
      const el = document.getElementById(id);
      if (el) el.style.display = show ? 'flex' : 'none';
    };
    setIconVis('studioDesktopIconDatabases', accessDatabases);
    setIconVis('studioDesktopIconAdmin', accessAdmin);
    setIconVis('studioDesktopIconKiosk', accessKiosk);
    setIconVis('studioDesktopIconService', canService);

    return true;
  } catch (e) {
    studio.currentUser = null;
    return true; // jako dřív: loadPublicForms() při 401/403 přesměruje na /
  }
}

// ------------------------------------------------ Boot Initialization ----
window.addEventListener('DOMContentLoaded', async () => {
  if (!(await checkAdminSession())) return;
  initLecturerPortalStudio();
  await loadPublicForms(); // vykreslí i editor (renderFormBuilder)
});

// Window Global Exports
window.focusApp = focusApp;
window.closeApp = closeApp;
window.minimizeApp = minimizeApp;
window.toggleMaximizeApp = toggleMaximizeApp;
window.showAboutDialog = showAboutDialog;
window.showModal = showModal;
window.closeModal = closeModal;
window.onSelectPublicForm = onSelectPublicForm;
window.onSelectStudioMode = onSelectStudioMode;
window.openParticipantPreview = openParticipantPreview;
window.copyStudioShareLink = copyStudioShareLink;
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
window.toggleBuilderAccommodationMap = toggleBuilderAccommodationMap;
window.selectInternalHouse = selectInternalHouse;
window.selectInternalBed = selectInternalBed;
window.clearInternalSelectedBed = clearInternalSelectedBed;
window.loadInternalAccommodation = loadInternalAccommodation;
window.renderInternalAccommodationPicker = renderInternalAccommodationPicker;
