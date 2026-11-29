// ==========================================================================
//  Form Studio: Ovládání okna studia, načtení konfigurace a formulářů, hlavička a výběr formuláře
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { renderInternalDynamicForm, clearEditRecord } from './test-fill-mode.js';
import { loadInternalAccommodation } from './accommodation-studio.js';
import { renderFormBuilder } from './builder-fields.js';
import { studio } from './studio-state.js';

// ------------------------------------------------------- Window Controls ----
export function focusApp() {
  const win = document.getElementById('appWindow');
  if (win) win.style.display = 'flex';
}

export function closeApp() {
  const win = document.getElementById('appWindow');
  if (win) win.style.display = 'none';
}

export function minimizeApp() {
  closeApp();
}

export function toggleMaximizeApp() {
  // Permanently maximized
}

// ------------------------------------ Load Config & Multi-Form History ----
export async function loadBaseConfig() {
  const res = await fetch(`/api/config?_t=${Date.now()}`);
  const cfg = await res.json();
  studio.allSystemFields = cfg.fields || [];
  studio.allGroups = cfg.groups || {};
  studio.staticOptions = cfg.staticOptions || {};
}

export async function loadPublicForms() {
  try {
    await loadBaseConfig();
    const res = await fetch(`/api/forms?_t=${Date.now()}`);
    if (res.status === 403 || res.status === 401) {
      window.location.href = '/admin';
      return;
    }
    studio.availableForms = await res.json();

    const selector = document.getElementById('formSelector');
    if (!selector) return;

    const params = new URLSearchParams(window.location.search);
    const wantedSlug = params.get('form');
    let matched = wantedSlug ? studio.availableForms.find((f) => f.slug === wantedSlug) : null;
    if (!matched && studio.currentForm) matched = studio.availableForms.find((f) => f.id === studio.currentForm.id);
    if (!matched && studio.availableForms.length) matched = studio.availableForms[0];

    studio.currentForm = matched;

    selector.innerHTML = studio.availableForms.map((f) => {
      const cnt = f.registration_count ?? f.reg_count ?? 0;
      return `
        <option value="${escapeHtml(f.slug)}" ${f.id === studio.currentForm?.id ? 'selected' : ''}>
          ${escapeHtml(f.title)} (${cnt} reg.) ${f.is_active ? '' : '[Uzavřeno]'}
        </option>
      `;
    }).join('');

    updateFormHeaderInfo();
    await loadInternalAccommodation(studio.currentForm?.slug);
    renderInternalDynamicForm();
    if (studio.currentMode === 'builder') renderFormBuilder();
  } catch (e) {
    console.error('loadPublicForms error:', e);
  }
}

export function updateFormHeaderInfo() {
  if (!studio.currentForm) return;

  const tabLabel = document.getElementById('activeSheetTabLabel');
  if (tabLabel) tabLabel.textContent = studio.currentForm.sheet_tab;

  const hiddenId = document.getElementById('formIdHidden');
  if (hiddenId) hiddenId.value = studio.currentForm.id;

  const shareUrlEl = document.getElementById('participantShareUrl');
  if (shareUrlEl) {
    shareUrlEl.textContent = `${window.location.origin}/f/${studio.currentForm.slug}`;
  }

  const quickStatusBtn = document.getElementById('quickStatusToggleBtn');
  if (quickStatusBtn) {
    if (studio.currentForm.is_active) {
      quickStatusBtn.textContent = '🟢 Otevřeno';
      quickStatusBtn.style.background = '#d8f0d8';
    } else {
      quickStatusBtn.textContent = '🔴 Uzavřeno';
      quickStatusBtn.style.background = '#ffd8d8';
    }
  }

  const titleEl = document.getElementById('windowTitle');
  if (titleEl) {
    titleEl.textContent = 'Formulář a studio';
  }
}

export function onSelectPublicForm(slug) {
  const f = studio.availableForms.find((x) => x.slug === slug);
  if (!f) return;
  studio.currentForm = f;
  updateFormHeaderInfo();
  renderInternalDynamicForm();
  if (studio.currentMode === 'builder') renderFormBuilder();
  clearEditRecord(false);
  showActionToast(`Zvolen formulář: ${f.title}`);
}
