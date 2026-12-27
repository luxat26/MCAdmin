// ==========================================================================
//  Form Studio: Ovládání okna studia, načtení konfigurace a formulářů, hlavička a výběr formuláře
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { loadInternalAccommodation } from './accommodation-studio.js';
import { renderFormBuilder } from './builder-fields.js';
import { setCatalogSourceFormId } from './catalog-source.js';
import { hasStudioManagePerm, studio } from './studio-state.js';
import { isLecturerPortalActive, hideLecturerPortalEditor, showLecturerPortalEditor, updateLecturerPortalHeader } from './lecturer-portal-studio.js';

// ------------------------------------------------------- Window Controls ----
export function focusApp() {
  const win = document.getElementById('appWindow');
  if (win) win.style.display = 'flex';
}

export function closeApp() {
  if (typeof window !== 'undefined' && window.location) window.location.href = '/';
}

export function minimizeApp() {
  closeApp();
}

export function toggleMaximizeApp() {
  // Permanently maximized
}

let shellLoadSeq = 0;
let effectiveFieldsSeq = 0;

// ------------------------------------ Load Config & Multi-Form History ----
export async function loadBaseConfig() {
  const res = await fetch(`/api/config?_t=${Date.now()}`);
  if (!res.ok) throw new Error('Nepodařilo se načíst konfiguraci formuláře.');
  const cfg = await res.json();
  studio.allSystemFields = cfg.fields || [];
  studio.allGroups = cfg.groups || {};
  studio.staticOptions = cfg.staticOptions || {};
}

export async function loadEffectiveFormFields(slug) {
  const seq = ++effectiveFieldsSeq;
  if (!slug) {
    studio.currentFormFieldsByKey = {};
    return {};
  }
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (seq !== effectiveFieldsSeq) return studio.currentFormFieldsByKey;
    if (!res.ok) {
      studio.currentFormFieldsByKey = {};
      return {};
    }
    const data = await res.json();
    if (seq !== effectiveFieldsSeq) return studio.currentFormFieldsByKey;
    const list = Array.isArray(data?.allFields) ? data.allFields : (Array.isArray(data?.fields) ? data.fields : []);
    const byKey = {};
    for (const f of list) {
      if (f?.key) byKey[f.key] = f;
    }
    studio.currentFormFieldsByKey = byKey;
    return byKey;
  } catch (e) {
    console.warn('loadEffectiveFormFields error:', e);
    if (seq !== effectiveFieldsSeq) return studio.currentFormFieldsByKey;
    studio.currentFormFieldsByKey = {};
    return {};
  }
}

/**
 * Vybere ročník, který Studio otevře: výslovný `?form=`, pak dosud zvolený, pak ⭐ aktuální ročník, nakonec první.
 * @param {object[]} forms
 * @param {{ wantedSlug?: string|null, keepId?: number|null }} [options={}]
 * @returns {object|null}
 */
export function pickStudioForm(forms, { wantedSlug = null, keepId = null } = {}) {
  const list = Array.isArray(forms) ? forms : [];
  return (wantedSlug && list.find((f) => f.slug === wantedSlug))
    || (keepId && list.find((f) => f.id === keepId))
    || list.find((f) => f.is_current_edition)
    || list[0]
    || null;
}

export async function loadPublicForms() {
  const seq = ++shellLoadSeq;
  try {
    await loadBaseConfig();
    if (seq !== shellLoadSeq) return;
    const res = await fetch(`/api/admin/forms?_t=${Date.now()}`);
    if (seq !== shellLoadSeq) return;
    if (res.status === 403 || res.status === 401) {
      window.location.href = '/';
      return;
    }
    if (!res.ok) throw new Error('Nepodařilo se načíst seznam formulářů.');
    const forms = await res.json();
    if (seq !== shellLoadSeq) return;
    studio.availableForms = forms;

    const selector = document.getElementById('formSelector');
    if (!selector) return;

    const params = new URLSearchParams(window.location.search);
    studio.currentForm = pickStudioForm(studio.availableForms, { wantedSlug: params.get('form'), keepId: studio.currentForm?.id });
    setCatalogSourceFormId(studio.currentForm?.id || null);

    selector.innerHTML = studio.availableForms.map((f) => {
      const cnt = f.registration_count ?? f.reg_count ?? 0;
      const star = f.is_current_edition ? '⭐ ' : '';
      return `
        <option value="${escapeHtml(f.slug)}" ${f.id === studio.currentForm?.id ? 'selected' : ''}>
          ${star}${escapeHtml(f.title)} (${cnt} reg.) ${f.is_active ? '' : '[Uzavřeno]'}
        </option>
      `;
    }).join('');

    const portalBtn = document.getElementById('studioModePortalBtn');
    if (portalBtn) portalBtn.hidden = !hasStudioManagePerm();

    await loadEffectiveFormFields(studio.currentForm?.slug);
    if (seq !== shellLoadSeq) return;
    if (isLecturerPortalActive()) {
      updateLecturerPortalHeader();
    } else {
      updateFormHeaderInfo();
      await loadInternalAccommodation(studio.currentForm?.slug);
      if (seq !== shellLoadSeq) return;
      renderFormBuilder();
    }
  } catch (e) {
    console.error('loadPublicForms error:', e);
  }
}

export function updateFormHeaderInfo() {
  if (!studio.currentForm) return;

  const tabLabel = document.getElementById('activeSheetTabLabel');
  if (tabLabel) tabLabel.textContent = studio.currentForm.sheet_tab;

  const shareUrlEl = document.getElementById('participantShareUrl');
  if (shareUrlEl) {
    shareUrlEl.textContent = `${window.location.origin}/f/${studio.currentForm.slug}`;
  }

  const quickStatusBtn = document.getElementById('quickStatusToggleBtn');
  if (quickStatusBtn) {
    const isOpen = !!studio.currentForm.is_active;
    quickStatusBtn.textContent = isOpen ? '🟢 Otevřeno' : '🔴 Uzavřeno';
    quickStatusBtn.classList.toggle('is-open', isOpen);
    quickStatusBtn.classList.toggle('is-closed', !isOpen);
  }

  const titleEl = document.getElementById('windowTitle');
  if (titleEl) {
    titleEl.textContent = 'Formulář a studio';
  }
}

export async function onSelectStudioMode(mode) {
  const isPortal = mode === 'portal';
  const formBtn = document.getElementById('studioModeFormBtn');
  const portalBtn = document.getElementById('studioModePortalBtn');
  const seq = ++shellLoadSeq;
  if (isPortal) {
    if (!hasStudioManagePerm()) {
      showActionToast('Nemáte oprávnění spravovat formuláře', 'error');
      return;
    }
    const shown = await showLecturerPortalEditor();
    if (!shown || seq !== shellLoadSeq) return;
    if (formBtn) { formBtn.classList.remove('active'); formBtn.setAttribute('aria-pressed', 'false'); }
    if (portalBtn) { portalBtn.classList.add('active'); portalBtn.setAttribute('aria-pressed', 'true'); }
    return;
  }
  hideLecturerPortalEditor();
  if (formBtn) { formBtn.classList.add('active'); formBtn.setAttribute('aria-pressed', 'true'); }
  if (portalBtn) { portalBtn.classList.remove('active'); portalBtn.setAttribute('aria-pressed', 'false'); }
  updateFormHeaderInfo();
  await loadEffectiveFormFields(studio.currentForm?.slug);
  if (seq !== shellLoadSeq) return;
  await loadInternalAccommodation(studio.currentForm?.slug);
  if (seq !== shellLoadSeq) return;
  renderFormBuilder();
}

export async function onSelectPublicForm(slug) {
  const f = studio.availableForms.find((x) => x.slug === slug);
  if (!f) return;
  const seq = ++shellLoadSeq;
  studio.currentForm = f;
  setCatalogSourceFormId(f.id);
  if (isLecturerPortalActive()) {
    const shown = await showLecturerPortalEditor();
    if (!shown || seq !== shellLoadSeq) return;
    showActionToast(`Zvolen ročník: ${f.title}`);
    return;
  }
  updateFormHeaderInfo();
  await loadEffectiveFormFields(f.slug);
  if (seq !== shellLoadSeq) return;
  await loadInternalAccommodation(f.slug);
  if (seq !== shellLoadSeq) return;
  renderFormBuilder();
  showActionToast(`Zvolen formulář: ${f.title}`);
}
