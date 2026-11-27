// ==========================================================================
//  Client logic for Internal Win98 Form Studio (Test Fill, Builder, Edit by ID)
// ==========================================================================

import { applyDesktopUserWindow, escapeHtml } from './admin/core/api.js';
import { showActionToast } from './admin/core/toast.js';
import {
  resolveStudioFieldOptions, setupCatalogSource, onEditFieldSourceChange,
  getSelectedOptionsSource, getManualOptionsList, getSelectedFullMode,
  getSelectedCustomCatalogSource, onEditFieldCatalogChange, onEditFieldCatalogColumnChange,
  setupNewCustomFieldCatalogUI, onCustomFieldSourceChange, onCustomFieldCatalogChange,
  getNewCustomFieldCatalogSource,
} from './form/catalog-source.js';
import { renderRulesEditor } from './form/rules-editor.js';

let availableForms = [];
let allSystemFields = [];
let allGroups = {};
let staticOptions = {};
let currentForm = null;
let currentMode = 'builder'; // 'builder' | 'fill' | 'edit'
let editModeId = null;
let currentUser = null;

window.showActionToast = showActionToast;

// ------------------------------------------------------- Window Controls ----
function focusApp() {
  const win = document.getElementById('appWindow');
  if (win) win.style.display = 'flex';
}

function closeApp() {
  const win = document.getElementById('appWindow');
  if (win) win.style.display = 'none';
}

function minimizeApp() {
  closeApp();
}

function toggleMaximizeApp() {
  // Permanently maximized
}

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

function clearErrors() {
  document.querySelectorAll('.field-error').forEach((el) => {
    el.style.display = 'none';
    el.textContent = '';
  });
  document.querySelectorAll('.win-input, .win-select, .win-textarea').forEach((el) => {
    el.style.border = '';
  });
}

function displayErrors(errors) {
  for (const [key, msg] of Object.entries(errors)) {
    const errEl = document.getElementById(`err-${key}`);
    const inputEl = document.getElementById(key);
    if (errEl) {
      errEl.textContent = msg;
      errEl.style.display = 'block';
    }
    if (inputEl) {
      inputEl.style.border = '1px solid #b00';
    }
  }
}

// ------------------------------------ Load Config & Multi-Form History ----
async function loadBaseConfig() {
  const res = await fetch(`/api/config?_t=${Date.now()}`);
  const cfg = await res.json();
  allSystemFields = cfg.fields || [];
  allGroups = cfg.groups || {};
  staticOptions = cfg.staticOptions || {};
}

async function loadPublicForms() {
  try {
    await loadBaseConfig();
    const res = await fetch(`/api/forms?_t=${Date.now()}`);
    if (res.status === 403 || res.status === 401) {
      window.location.href = '/admin';
      return;
    }
    availableForms = await res.json();

    const selector = document.getElementById('formSelector');
    if (!selector) return;

    const params = new URLSearchParams(window.location.search);
    const wantedSlug = params.get('form');
    let matched = wantedSlug ? availableForms.find((f) => f.slug === wantedSlug) : null;
    if (!matched && currentForm) matched = availableForms.find((f) => f.id === currentForm.id);
    if (!matched && availableForms.length) matched = availableForms[0];

    currentForm = matched;

    selector.innerHTML = availableForms.map((f) => {
      const cnt = f.registration_count ?? f.reg_count ?? 0;
      return `
        <option value="${escapeHtml(f.slug)}" ${f.id === currentForm?.id ? 'selected' : ''}>
          ${escapeHtml(f.title)} (${cnt} reg.) ${f.is_active ? '' : '[Uzavřeno]'}
        </option>
      `;
    }).join('');

    updateFormHeaderInfo();
    await loadInternalAccommodation(currentForm?.slug);
    renderInternalDynamicForm();
    if (currentMode === 'builder') renderFormBuilder();
  } catch (e) {
    console.error('loadPublicForms error:', e);
  }
}

const CATEGORY_ORDER = {
  personal: 10,
  address: 11,
  casd: 12,
  event: 13,
  accommodation: 20,
  logistics: 21,
  catering: 30,
  workshops: 40,
  groups: 41,
  finance: 50,
  discounts: 51,
  merch: 52,
  volunteer: 53,
  emergency: 60,
  other: 61,
};

function getEffectiveFieldsForCurrentForm() {
  const cfg = currentForm?.fieldsConfig || {};
  const fields = allSystemFields.map((f) => {
    const ov = cfg[f.key] || {};
    const deleted = !!ov.deleted;
    const enabled = deleted ? false : (ov.enabled !== undefined ? !!ov.enabled : true);
    const required = ov.required !== undefined ? !!ov.required : !!f.required;
    const label = ov.label && String(ov.label).trim() ? String(ov.label).trim() : f.label;
    const formLabel = ov.formLabel && String(ov.formLabel).trim()
      ? String(ov.formLabel).trim()
      : (ov.label && String(ov.label).trim() ? String(ov.label).trim() : (f.formLabel || f.label));
    const placeholder = ov.placeholder !== undefined ? String(ov.placeholder) : (f.placeholder || '');
    const group = ov.group && String(ov.group).trim() ? String(ov.group).trim() : f.group;
    const type = ov.type && String(ov.type).trim() ? String(ov.type).trim() : f.type;
    const options = resolveStudioFieldOptions(f, ov, staticOptions);
    return {
      ...f,
      label,
      formLabel,
      placeholder,
      group,
      type,
      options,
      required,
      enabled,
      deleted,
    };
  });

  fields.sort((a, b) => {
    const orderA = CATEGORY_ORDER[a.group] ?? 99;
    const orderB = CATEGORY_ORDER[b.group] ?? 99;
    if (orderA !== orderB) return orderA - orderB;
    return (a.order ?? 99) - (b.order ?? 99);
  });

  return fields;
}

function renderInternalFieldHtml(f) {
  const reqHtml = f.required ? '<span class="req">*</span>' : '';
  const sensHtml = f.sensitive ? ' <span class="sensitive-tag">⚠ Citlivé</span>' : '';
  const customBadge = f.isCustom ? ' <span style="font-size:9px; background:#e0f0ff; border:1px solid #7f9db9; padding:0 3px; color:#003366;">Vlastní</span>' : '';
  const fullWidth = f.type === 'textarea' || f.type === 'bool';

  if (f.type === 'bool') {
    return `
      <div class="form-group full-width" style="margin-top: 4px;">
        <label class="win-checkbox-label">
          <input type="checkbox" class="win-checkbox" id="${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" value="Ano">
          <span>${escapeHtml(f.formLabel || f.label)}${reqHtml}${customBadge}</span>
        </label>
        <div class="field-error" id="err-${escapeHtml(f.key)}"></div>
      </div>
    `;
  }

  let inputHtml = '';
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    inputHtml = `
      <select class="win-select" id="${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" ${f.required ? 'required' : ''}>
        <option value="">-- Vyberte ${f.required ? '' : '(nepovinné) '}--</option>
        ${opts}
      </select>
    `;
  } else if (f.type === 'textarea') {
    inputHtml = `
      <textarea class="win-textarea" id="${escapeHtml(f.key)}" name="${escapeHtml(f.key)}" rows="2"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}"></textarea>
    `;
  } else {
    const typeAttr =
      f.type === 'email' ? 'email' :
      f.type === 'tel' ? 'tel' :
      f.type === 'date' ? 'date' :
      f.type === 'number' ? 'number' : 'text';
    inputHtml = `
      <input class="win-input" id="${escapeHtml(f.key)}" name="${escapeHtml(f.key)}"
        type="${typeAttr}"
        ${f.max ? `maxlength="${f.max}"` : ''}
        ${f.required ? 'required' : ''}
        placeholder="${escapeHtml(f.placeholder || '')}">
    `;
  }

  return `
    <div class="form-group ${fullWidth ? 'full-width' : ''}">
      <label class="form-label" for="${escapeHtml(f.key)}">${escapeHtml(f.label)}${reqHtml}${sensHtml}${customBadge}</label>
      ${inputHtml}
      <div class="field-error" id="err-${escapeHtml(f.key)}"></div>
    </div>
  `;
}

function renderInternalDynamicForm() {
  const container = document.getElementById('dynamicFormBody');
  if (!container) return;

  const effective = getEffectiveFieldsForCurrentForm().filter((f) => f.enabled);

  const sections = [
    { tab: 'tab-personal', legend: '📋 1. Osobní údaje & CASD', groups: ['personal', 'address', 'casd', 'event'] },
    { tab: 'tab-accommodation', legend: '🛏️ 2. Ubytování & Pokoje', groups: ['accommodation', 'logistics'] },
    { tab: 'tab-catering', legend: '🍽️ 3. Strava & Jídelníček', groups: ['catering'] },
    { tab: 'tab-workshops', legend: '📚 4. Workshopy & Skupinky', groups: ['workshops', 'groups'] },
    { tab: 'tab-finance', legend: '💰 5. Finance, Slevy & Souhlasy', groups: ['merch', 'discounts', 'volunteer', 'finance', 'emergency', 'other'] },
  ];

  let html = '';
  for (const sec of sections) {
    const secFields = effective.filter((f) => sec.groups.includes(f.group || 'other'));
    const isFinish = sec.tab === 'tab-finance';
    const isAccommodation = sec.tab === 'tab-accommodation';
    if (!secFields.length && !isFinish && !isAccommodation) continue;

    html += `
      <fieldset class="win-fieldset tab-section" data-section="${sec.tab}">
        <legend class="win-legend">${sec.legend}</legend>
        ${isAccommodation ? `
          <div class="form-group full-width" style="margin-bottom: 10px;">
            <div id="internalAccommodationPickerRoot"></div>
          </div>
        ` : ''}
        <div class="form-grid">
          ${secFields.map(renderInternalFieldHtml).join('')}
          ${isFinish ? `
            <div class="form-group full-width" style="margin-top: 6px; padding-top: 6px; border-top: 1px dotted #808080;">
              <label class="win-checkbox-label" style="font-weight: bold;">
                <input type="checkbox" class="win-checkbox" id="gdpr_consent" name="gdpr_consent" value="Ano" required>
                <span>Souhlasím se zpracováním osobních údajů pro účely organizace akce (GDPR)<span class="req">*</span></span>
              </label>
              <div class="field-error" id="err-gdpr_consent"></div>
            </div>
          ` : ''}
        </div>
      </fieldset>
    `;
  }

  container.innerHTML = html;
  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);

  // Obnovit zobrazení podle aktivní záložky
  const activeTabBtn = document.querySelector('#tabBar .win-tab.active');
  const activeTarget = activeTabBtn?.dataset.tab || 'tab-all';
  const secElements = container.querySelectorAll('.tab-section');
  if (activeTarget === 'tab-all') {
    secElements.forEach((s) => (s.style.display = 'block'));
  } else {
    secElements.forEach((s) => {
      s.style.display = s.dataset.section === activeTarget ? 'block' : 'none';
    });
  }
}

function updateFormHeaderInfo() {
  if (!currentForm) return;

  const tabLabel = document.getElementById('activeSheetTabLabel');
  if (tabLabel) tabLabel.textContent = currentForm.sheet_tab;

  const hiddenId = document.getElementById('formIdHidden');
  if (hiddenId) hiddenId.value = currentForm.id;

  const shareUrlEl = document.getElementById('participantShareUrl');
  if (shareUrlEl) {
    shareUrlEl.textContent = `${window.location.origin}/f/${currentForm.slug}`;
  }

  const quickStatusBtn = document.getElementById('quickStatusToggleBtn');
  if (quickStatusBtn) {
    if (currentForm.is_active) {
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

function onSelectPublicForm(slug) {
  const f = availableForms.find((x) => x.slug === slug);
  if (!f) return;
  currentForm = f;
  updateFormHeaderInfo();
  renderInternalDynamicForm();
  if (currentMode === 'builder') renderFormBuilder();
  clearEditRecord(false);
  showActionToast(`Zvolen formulář: ${f.title}`);
}

// ----------------------------------------- Participant Link & Status Controls ----
async function copyParticipantLink(customSlug) {
  const slug = customSlug || currentForm?.slug || 'hlavni-2026';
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
  const slug = customSlug || currentForm?.slug || 'hlavni-2026';
  window.open(`/f/${encodeURIComponent(slug)}`, '_blank');
  showActionToast('Otevřen náhled účastnického webu');
}

async function toggleFormActiveQuick() {
  if (!currentForm) return;
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění měnit stav formuláře', 'error');
    return;
  }
  const nextActive = currentForm.is_active ? 0 : 1;
  try {
    const res = await fetch(`/api/admin/forms/${currentForm.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ isActive: !!nextActive }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při změně stavu');
    currentForm = data.form;
    const idx = availableForms.findIndex((f) => f.id === currentForm.id);
    if (idx >= 0) availableForms[idx] = currentForm;
    updateFormHeaderInfo();
    if (currentMode === 'builder') {
      const sel = document.getElementById('builderIsActive');
      if (sel) sel.value = String(currentForm.is_active ? 1 : 0);
    }
    showActionToast(currentForm.is_active ? 'Formulář otevřen pro veřejnost' : 'Formulář uzavřen pro veřejnost');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

function hasStudioAccessPerm() {
  const p = currentUser?.permissions || {};
  return Boolean(p.superadmin || (p.accessStudio !== undefined ? p.accessStudio : true));
}

function hasStudioManagePerm() {
  const p = currentUser?.permissions || {};
  return Boolean(p.superadmin || (p.canManageStudio !== undefined ? p.canManageStudio : (p.canCreate || p.canEdit)));
}

function hasDatabasesManagePerm() {
  const p = currentUser?.permissions || {};
  return Boolean(p.superadmin || (p.canManageDatabases !== undefined ? p.canManageDatabases : (p.canCreate || p.canEdit || p.canDelete)));
}

// Check if current session is an admin
async function checkAdminSession() {
  try {
    const res = await fetch(`/api/me?_t=${Date.now()}`);
    const data = await res.json();
    currentUser = data.user;
    if (!currentUser || currentUser.status !== 'active' || !hasStudioAccessPerm()) {
      window.location.href = '/admin';
      return;
    }

    const titleEl = document.getElementById('windowTitle');
    if (titleEl) {
      titleEl.textContent = 'Formulář a studio';
    }

    const perms = currentUser.permissions || {};
    const isSuper = !!perms.superadmin;
    applyDesktopUserWindow({
      winEl: document.getElementById('studioDesktopUserWindow'),
      badgeEl: document.getElementById('studioDesktopUserBadge'),
      roleEl: document.getElementById('studioDesktopUserRole'),
      user: currentUser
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
    currentUser = null;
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
    if (currentMode !== 'fill') switchFormMode('fill', { silent: true });
    return;
  }
  if (mode === 'edit' && (!currentUser || (!currentUser.permissions?.canEdit && !currentUser.permissions?.superadmin))) {
    if (!silent) showActionToast('Nemáte oprávnění upravovat záznamy', 'error');
    return;
  }

  currentMode = mode;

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

// ------------------------------------------------ Internal Accommodation Logic ----
let internalAccommodationHouses = [];
let selectedInternalHouseId = null;
let selectedInternalBed = null; // { houseName, bedLabel, roomName, priceCzk, priceEur }
let editOriginalBed = null; // { houseName, bedLabel, roomName } for edit mode

async function loadInternalAccommodation(slug) {
  const formSlug = slug || currentForm?.slug || 'hlavni-2026';
  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(formSlug)}/rooms?_t=${Date.now()}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.houses && Array.isArray(data.houses)) {
      internalAccommodationHouses = data.houses;
      if (!selectedInternalHouseId && internalAccommodationHouses.length > 0) {
        selectedInternalHouseId = internalAccommodationHouses[0].id;
      }
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
      renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
      updateBuilderAccBadge();
    }
  } catch (err) {
    console.warn('Chyba při stahování pokojů pro interní studio:', err);
  }
}

function updateBuilderAccBadge() {
  const badge = document.getElementById('builderAccStatsBadge');
  if (!badge || !internalAccommodationHouses.length) return;
  let totalBeds = 0;
  let freeBeds = 0;
  for (const h of internalAccommodationHouses) {
    if (!h.unlimited) {
      totalBeds += (h.totalBeds || 0);
      freeBeds += (h.freeBeds || 0);
    }
  }
  badge.textContent = `(${freeBeds} z ${totalBeds} lůžek volných)`;
}

function selectInternalHouse(houseId, targetRootId, isBuilderMode) {
  selectedInternalHouseId = houseId;
  renderInternalAccommodationPicker(targetRootId || (isBuilderMode ? 'builderAccommodationPickerRoot' : 'internalAccommodationPickerRoot'), isBuilderMode);
}

function selectInternalBed(houseName, bedLabel, priceCzk, priceEur, roomName, targetRootId, isBuilderMode) {
  selectedInternalBed = { houseName, bedLabel, roomName, priceCzk: Number(priceCzk || 0), priceEur: Number(priceEur || 0) };

  // If in internal fill/edit mode, synchronize form inputs
  const houseInput = document.getElementById('accommodation_house');
  const bedInput = document.getElementById('accommodation_bed');
  const accCb = document.getElementById('accommodation');

  if (houseInput) houseInput.value = houseName;
  if (bedInput) bedInput.value = bedLabel;
  if (accCb) accCb.checked = (houseName !== 'Nepotřebuji ubytování' && bedLabel !== 'Bez ubytování');

  // Render both views if present
  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);

  if (isBuilderMode) {
    showActionToast(`Lůžko ${bedLabel} vybráno (${houseName})`);
  }
}

function clearInternalSelectedBed(targetRootId, isBuilderMode) {
  selectedInternalBed = null;

  const houseInput = document.getElementById('accommodation_house');
  const bedInput = document.getElementById('accommodation_bed');
  const accCb = document.getElementById('accommodation');

  if (houseInput) houseInput.value = '';
  if (bedInput) bedInput.value = '';
  if (accCb) accCb.checked = false;

  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
}

function toggleBuilderAccommodationMap(forceState) {
  const box = document.getElementById('builderAccommodationBox');
  if (!box) return;
  const isHidden = box.style.display === 'none';
  const shouldShow = forceState !== undefined ? !!forceState : isHidden;
  box.style.display = shouldShow ? 'block' : 'none';
  const btn = document.getElementById('toggleBuilderMapBtn');
  if (btn) {
    btn.style.background = shouldShow ? '#ffffaa' : '#e8f0fe';
  }
  if (shouldShow) {
    renderInternalAccommodationPicker('builderAccommodationPickerRoot', true);
  }
}

function renderInternalAccommodationPicker(targetRootId = 'internalAccommodationPickerRoot', isBuilderMode = false) {
  const root = document.getElementById(targetRootId);
  if (!root) return;

  if (!internalAccommodationHouses.length) {
    root.innerHTML = `
      <div style="padding: 10px; text-align: center; color: #666; font-size: 11px;">
        Načítám přehled pokojů a lůžek...
      </div>
    `;
    return;
  }

  const curHouse = internalAccommodationHouses.find((h) => h.id === selectedInternalHouseId) || internalAccommodationHouses[0];

  // 1. Banner
  let selectionBannerHtml = '';
  if (selectedInternalBed) {
    selectionBannerHtml = `
      <div class="acc-selection-banner" style="margin-bottom: 8px;">
        <div class="acc-selection-info" style="font-size: 11px;">
          <span style="font-size: 16px;">🛏️</span>
          <div>
            <strong>${isBuilderMode ? 'Vyzkoušené lůžko:' : 'Vybráno:'}</strong> ${escapeHtml(selectedInternalBed.houseName)} &bull; ${escapeHtml(selectedInternalBed.bedLabel)}
            <span style="margin-left: 6px; font-weight: bold; color: #000080;">(${selectedInternalBed.priceCzk} Kč / ${selectedInternalBed.priceEur} €)</span>
          </div>
        </div>
        <button type="button" class="win-btn" style="padding: 1px 6px; font-size: 10px;" onclick="clearInternalSelectedBed('${targetRootId}', ${isBuilderMode})">Zrušit / Změnit</button>
      </div>
    `;
  } else {
    selectionBannerHtml = `
      <div class="acc-selection-banner" style="background: #fffbeb; border-color: #fde68a; margin-bottom: 8px;">
        <div class="acc-selection-info" style="color: #92400e; font-size: 11px;">
          <span style="font-size: 14px;">ℹ️</span>
          <span>${isBuilderMode ? 'Živá mapa obsazenosti pokojů. Kliknutím na volné lůžko (+) můžete vyzkoušet interakci.' : 'Zatím nemáte vybráno lůžko. Klikněte níže na volné lůžko (+) nebo zvolte vlastní ubytování.'}</span>
        </div>
      </div>
    `;
  }

  // 2. Záložky domů
  const houseTilesHtml = internalAccommodationHouses.map((h) => {
    const isActive = h.id === curHouse.id;
    const isSelectedInThisHouse = selectedInternalBed && selectedInternalBed.houseName === h.name;
    const priceText = h.priceCzk ? `${h.priceCzk} Kč / ${h.priceEur} €` : 'Zdarma';
    const capText = h.unlimited ? 'Neomezeno' : (h.freeBeds > 0 ? `${h.freeBeds} volných` : 'Vyprodáno');

    return `
      <div class="acc-house-tile ${isActive ? 'active' : ''}" onclick="selectInternalHouse('${escapeHtml(h.id)}', '${targetRootId}', ${isBuilderMode})" style="cursor: pointer;">
        <div>
          <div class="acc-house-tile-title" style="font-size: 11px;">
            ${escapeHtml(h.shortName || h.name)}
            ${isSelectedInThisHouse ? ' <span style="color:#059669; font-size:11px;">✓</span>' : ''}
          </div>
          <div class="acc-house-tile-sub" style="font-size: 10px;">${escapeHtml(h.subtitle || '')}</div>
        </div>
        <div class="acc-house-tile-meta" style="font-size: 10px;">
          <span class="acc-house-price">${priceText}</span>
          <span class="acc-house-cap">${capText}</span>
        </div>
      </div>
    `;
  }).join('');

  // 3. Canvas pokojů
  let canvasHtml = '';
  if (curHouse.unlimited) {
    const isChosen = selectedInternalBed && (selectedInternalBed.houseName === curHouse.name || selectedInternalBed.houseName === curHouse.shortName);
    canvasHtml = `
      <div class="acc-rooms-canvas">
        <div class="acc-room-card card-unlimited ${isChosen ? 'card-selected-red' : ''}" style="text-align: center; padding: 16px 12px; background: #fff;">
          <h3 style="margin: 0 0 6px 0; font-size: 13px; font-weight: bold; color: ${isChosen ? '#b30000' : '#1e293b'};">
            ${escapeHtml(curHouse.name)}
            ${isChosen ? ' <span class="acc-room-badge badge-selected-red" style="font-size:10px; vertical-align:middle;">📍 Označeno</span>' : ''}
          </h3>
          <p style="margin: 0 0 10px 0; font-size: 11px; color: #475569; max-width: 440px; margin-inline: auto;">
            ${escapeHtml(curHouse.subtitle || 'Pokud si účastník zajišťuje nocleh sám nebo na akci dojíždí, zvolí tuto možnost.')}
          </p>
          <button type="button" class="win-btn ${isChosen ? 'btn-default' : ''}" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${curHouse.id === 'nepotrebuji' ? 'Bez ubytování' : 'Vlastní ubytování'}', 0, 0, '${escapeHtml(curHouse.name)}', '${targetRootId}', ${isBuilderMode})">
            ${isChosen ? '✓ Tato možnost je vybrána' : `Zvolit ${escapeHtml(curHouse.shortName || curHouse.name)}`}
          </button>
        </div>
      </div>
    `;
  } else {
    const roomCardsHtml = (curHouse.rooms || []).map((r) => {
      let cardClass = 'acc-room-card';
      if (r.badgeColor === '#e53935') cardClass += ' card-female';
      else if (r.badgeColor === '#039be5') cardClass += ' card-male';
      else if (r.badgeColor === '#5e35b1') cardClass += ' card-family';

      // Zjistíme, zda je v tomto pokoji vybrané lůžko účastníka
      const isRoomSelected = !!(selectedInternalBed &&
        (selectedInternalBed.houseName === curHouse.name ||
         selectedInternalBed.houseName === curHouse.shortName ||
         selectedInternalBed.houseName === curHouse.id) &&
        (
          (selectedInternalBed.roomName && (selectedInternalBed.roomName === r.name || r.name.includes(selectedInternalBed.roomName) || selectedInternalBed.roomName.includes(r.name))) ||
          (selectedInternalBed.bedLabel && (selectedInternalBed.bedLabel.startsWith(r.name) || selectedInternalBed.bedLabel.includes(r.name) || r.name.includes(selectedInternalBed.bedLabel.split('/')[0]?.trim()))) ||
          (r.beds && r.beds.some((b) => b.bedLabel === selectedInternalBed.bedLabel || (selectedInternalBed.bedLabel && b.bedLabel.toLowerCase() === selectedInternalBed.bedLabel.toLowerCase())))
        )
      );

      if (isRoomSelected) {
        cardClass += ' card-selected-red';
      }

      const bedsHtml = (r.beds || []).map((b) => {
        const isThisSelected = selectedInternalBed &&
          (selectedInternalBed.houseName === curHouse.name || selectedInternalBed.houseName === curHouse.shortName) &&
          (selectedInternalBed.bedLabel && selectedInternalBed.bedLabel.toLowerCase() === b.bedLabel.toLowerCase());

        if (isThisSelected) {
          return `
            <div class="acc-bed-item" title="Aktuálně vybrané lůžko ${b.bedLabel}">
              <div class="acc-bed-arch selected selected-red" title="Aktuálně vybrané lůžko">
                <span class="acc-bed-check">✓</span>
              </div>
              <span class="acc-bed-label" style="font-weight: bold; color: #b30000;">Lůžko ${b.bedIndex}</span>
            </div>
          `;
        }

        // Původní lůžko účastníka v edit módu (pokud bylo opuštěno kvůli vyzkoušení jiného, umožníme se na něj vrátit)
        const isOwnOriginalBed = editOriginalBed &&
          (editOriginalBed.houseName === curHouse.name || editOriginalBed.houseName === curHouse.shortName) &&
          (editOriginalBed.bedLabel && editOriginalBed.bedLabel.toLowerCase() === b.bedLabel.toLowerCase());

        if (isOwnOriginalBed && !isThisSelected) {
          return `
            <div class="acc-bed-item" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${escapeHtml(b.bedLabel)}', ${r.priceCzk}, ${r.priceEur}, '${escapeHtml(r.name)}', '${targetRootId}', ${isBuilderMode})" title="Původní lůžko účastníka (kliknutím vrátit)">
              <div class="acc-bed-arch available" style="border-color: #cc0000; background: #ffe6e6;" title="Původní lůžko účastníka">
                <span class="acc-bed-plus" style="color: #cc0000;">↩</span>
              </div>
              <span class="acc-bed-label" style="color: #b30000; font-weight: bold;">Lůžko ${b.bedIndex}</span>
            </div>
          `;
        }

        if (b.isOccupied) {
          const genderIcon = b.gender === 'Žena' ? ' ♀' : (b.gender === 'Muž' ? ' ♂' : '');
          const tooltipText = `${b.occupant}${genderIcon}`;
          return `
            <div class="acc-bed-item is-occupied" title="${escapeHtml(tooltipText)} (${escapeHtml(b.bedLabel)})">
              <div class="acc-bed-arch occupied" title="${escapeHtml(tooltipText)}"></div>
              <span class="acc-bed-label">${escapeHtml(b.occupant)}</span>
            </div>
          `;
        }

        return `
          <div class="acc-bed-item" onclick="selectInternalBed('${escapeHtml(curHouse.name)}', '${escapeHtml(b.bedLabel)}', ${r.priceCzk}, ${r.priceEur}, '${escapeHtml(r.name)}', '${targetRootId}', ${isBuilderMode})" title="Kliknutím vybrat lůžko ${b.bedLabel}">
            <div class="acc-bed-arch available" title="Kliknutím vybrat lůžko">
              <span class="acc-bed-plus">+</span>
            </div>
            <span class="acc-bed-label">Lůžko ${b.bedIndex}</span>
          </div>
        `;
      }).join('');

      return `
        <div class="${cardClass}">
          <div class="acc-room-header">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="acc-room-title">${escapeHtml(r.name)}</span>
              ${isRoomSelected ? `<span class="acc-room-badge badge-selected-red">📍 Označený pokoj</span>` : ''}
              ${r.badge ? `<span class="acc-room-badge">${escapeHtml(r.badge)}</span>` : ''}
            </div>
            <span class="acc-room-price" style="font-size: 10px; color: ${isRoomSelected ? '#b30000' : '#555'}; font-weight: ${isRoomSelected ? 'bold' : 'normal'};">
              ${r.priceCzk} Kč &bull; ${r.freeCount} / ${r.bedsCount} volno
            </span>
          </div>
          <div class="acc-beds-row">
            ${bedsHtml}
          </div>
        </div>
      `;
    }).join('');

    canvasHtml = `
      <div class="acc-rooms-canvas">
        ${roomCardsHtml}
      </div>
    `;
  }

  root.innerHTML = `
    ${selectionBannerHtml}
    <div class="acc-house-selector" style="margin-bottom: 6px;">
      ${houseTilesHtml}
    </div>
    ${canvasHtml}
  `;

  // Auto-scroll ke zvolenému červenému pokoji, aby byl ihned v zorném poli
  const redCard = root.querySelector('.card-selected-red');
  if (redCard) {
    setTimeout(() => {
      redCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 40);
  }
}

// ------------------------------------------------ Form Builder Logic ----
const GROUP_LABELS = {
  personal: '1. Osobní údaje',
  address: '1. Adresa bydliště',
  casd: '1. Církev CASD',
  event: '1. Účast & Skupina',
  accommodation: '2. Ubytování & Pokoje',
  catering: '3. Strava & Jídelníček',
  groups: '4. Skupinky',
  workshops: '4. Workshopy',
  merch: '5. Tričko',
  volunteer: '5. Dobrovolnictví & Podpora',
  discounts: '5. Tým & Slevy',
  finance: '5. Finance & Platby',
  emergency: '6. Nouzový kontakt',
  other: '6. Ostatní / Doplňující',
};

const TYPE_LABELS = {
  text: 'Krátký text',
  textarea: 'Dlouhý text',
  email: 'E-mail',
  tel: 'Telefon',
  zip: 'PSČ',
  date: 'Datum',
  number: 'Číslo',
  select: 'Výběr z možností',
  bool: 'Ano / Ne',
};

let builderActiveCategory = 'all';

function filterBuilderByCategory(cat) {
  builderActiveCategory = cat;
  document.querySelectorAll('#builderCategoryTabs .win-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.bcategory === cat);
  });
  if (cat === 'accommodation') {
    toggleBuilderAccommodationMap(true);
  }
  filterBuilderFields();
}

function filterBuilderFields() {
  const query = (document.getElementById('builderSearchInput')?.value || '').trim().toLowerCase();
  const rows = document.querySelectorAll('#builderFieldsTableBody tr');

  const catMap = {
    personal: ['personal', 'address', 'casd', 'event'],
    accommodation: ['accommodation', 'logistics'],
    catering: ['catering'],
    workshops: ['workshops', 'groups'],
    finance: ['merch', 'discounts', 'volunteer', 'finance'],
    other: ['emergency', 'other'],
  };

  rows.forEach((tr) => {
    const grp = tr.dataset.fieldGroup || 'other';
    const label = tr.dataset.fieldLabel || '';
    const key = tr.dataset.fieldKey || '';

    let catMatch = true;
    if (builderActiveCategory !== 'all') {
      const allowed = catMap[builderActiveCategory] || [];
      catMatch = allowed.includes(grp);
    }

    let queryMatch = true;
    if (query) {
      queryMatch = label.includes(query) || key.includes(query) || grp.includes(query);
    }

    tr.style.display = (catMatch && queryMatch) ? '' : 'none';
  });
}

function renderFormBuilder() {
  if (!currentForm) return;
  const badge = document.getElementById('builderActiveFormBadge');
  if (badge) badge.textContent = `[${currentForm.title} (#${currentForm.id}) – List: ${currentForm.sheet_tab || 'Registrace'}]`;

  const titleInput = document.getElementById('builderFormTitle');
  if (titleInput) titleInput.value = currentForm.title || '';
  const descInput = document.getElementById('builderFormDesc');
  if (descInput) descInput.value = currentForm.description || '';
  const layoutInput = document.getElementById('builderLayoutMode');
  if (layoutInput) layoutInput.value = 'steps';
  const activeInput = document.getElementById('builderIsActive');
  if (activeInput) activeInput.value = String(currentForm.is_active ? 1 : 0);

  const tbody = document.getElementById('builderFieldsTableBody');
  const effectiveFields = getEffectiveFieldsForCurrentForm().filter((f) => !f.deleted);
  renderRulesEditor({ form: currentForm, fields: effectiveFields, canEdit: hasStudioManagePerm() });

  tbody.innerHTML = effectiveFields.map((f) => {
    const isAlwaysOn = f.key === 'first_name' || f.key === 'last_name' || f.key === 'email';
    return `
      <tr data-field-key="${escapeHtml(f.key)}" data-field-group="${escapeHtml(f.group || 'other')}" data-field-label="${escapeHtml(f.label || '').toLowerCase()}" style="${!f.enabled ? 'opacity: 0.6; background: #f2f2f2;' : ''}" ondblclick="openEditFieldModal('${escapeHtml(f.key)}')">
        <td style="text-align: center;">
          <input type="checkbox" class="win-checkbox b-enabled" ${f.enabled ? 'checked' : ''} ${isAlwaysOn ? 'disabled title="Základní identifikační pole je vždy zapnuté"' : ''} onchange="onBuilderRowToggle(this)">
        </td>
        <td style="text-align: center;">
          <input type="checkbox" class="win-checkbox b-required" ${f.required ? 'checked' : ''} ${!f.enabled ? 'disabled' : ''}>
        </td>
        <td style="font-size: 11px;">${escapeHtml(GROUP_LABELS[f.group] || f.group)}</td>
        <td>
          <span class="badge-tag ${f.isCustom ? 'badge-blue' : ''}">${escapeHtml(TYPE_LABELS[f.type] || f.type)}</span>
        </td>
        <td>
          <input type="text" class="win-input b-label" value="${escapeHtml(f.type === 'bool' ? (f.formLabel || f.label) : f.label)}" style="width: 100%; font-size: 11px;">
        </td>
        <td>
          ${f.type === 'select'
            ? `<span style="font-size:10px; color:#555;" title="${escapeHtml((f.options || []).join(', '))}">Možnosti: ${escapeHtml((f.options || []).join(', '))}</span>`
            : `<input type="text" class="win-input b-placeholder" value="${escapeHtml(f.placeholder || '')}" placeholder="Volitelná nápověda..." style="width: 100%; font-size: 11px;">`
          }
        </td>
        <td style="text-align: center; white-space: nowrap;">
          <button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-right: 3px;" onclick="openEditFieldModal('${escapeHtml(f.key)}')" title="Upravit otázku a nastavení">✏️</button>
          ${isAlwaysOn
            ? `<button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; opacity: 0.4;" disabled title="Základní identifikační pole nelze smazat">🗑️</button>`
            : `<button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; color: #a00;" onclick="deleteFieldFromBuilder('${escapeHtml(f.key)}')" title="Smazat tuto otázku z formuláře">🗑️</button>`
          }
        </td>
      </tr>
    `;
  }).join('');

  filterBuilderFields();
}

function onBuilderRowToggle(cb) {
  const tr = cb.closest('tr');
  if (!tr) return;
  const reqCb = tr.querySelector('.b-required');
  if (!cb.checked) {
    tr.style.opacity = '0.6';
    tr.style.background = '#f2f2f2';
    if (reqCb) {
      reqCb.checked = false;
      reqCb.disabled = true;
    }
  } else {
    tr.style.opacity = '1';
    tr.style.background = '';
    if (reqCb) reqCb.disabled = false;
  }
}

function builderToggleAllFields(state) {
  document.querySelectorAll('#builderFieldsTableBody tr').forEach((tr) => {
    const cb = tr.querySelector('.b-enabled');
    if (cb && !cb.disabled) {
      cb.checked = !!state;
      onBuilderRowToggle(cb);
    }
  });
  showActionToast(state ? 'Všechna pole zapnuta' : 'Volitelná pole vypnuta');
}

async function saveFormBuilderConfig() {
  if (!currentForm) return;
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění upravovat šablonu formuláře', 'error');
    return;
  }
  const title = document.getElementById('builderFormTitle')?.value.trim();
  const description = document.getElementById('builderFormDesc')?.value.trim() || '';
  const layoutMode = 'steps';
  const isActive = document.getElementById('builderIsActive')?.value === '1';

  if (!title) {
    showActionToast('Zadejte prosím název formuláře', 'error');
    return;
  }

  const fieldsConfig = { ...(currentForm.fieldsConfig || {}) };
  document.querySelectorAll('#builderFieldsTableBody tr').forEach((tr) => {
    const key = tr.dataset.fieldKey;
    const baseField = allSystemFields.find((x) => x.key === key);
    if (!key || !baseField) return;

    const existingCfg = fieldsConfig[key] || {};
    const enabled = !!tr.querySelector('.b-enabled')?.checked;
    const required = enabled ? !!tr.querySelector('.b-required')?.checked : false;
    const labelVal = tr.querySelector('.b-label')?.value.trim() || existingCfg.label || baseField.label;
    const placeholderEl = tr.querySelector('.b-placeholder');
    const placeholderVal = placeholderEl ? placeholderEl.value.trim() : (existingCfg.placeholder !== undefined ? existingCfg.placeholder : (baseField.placeholder || ''));

    fieldsConfig[key] = {
      ...existingCfg,
      enabled,
      required,
      label: baseField.type === 'bool' ? (existingCfg.label || baseField.label) : labelVal,
      formLabel: baseField.type === 'bool' ? labelVal : existingCfg.formLabel,
      placeholder: placeholderVal,
      deleted: !!existingCfg.deleted,
    };
  });

  try {
    const res = await fetch(`/api/admin/forms/${currentForm.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        title,
        description,
        layoutMode,
        isActive,
        fieldsConfig,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání nastavení formuláře');

    currentForm = data.form;
    const idx = availableForms.findIndex((f) => f.id === currentForm.id);
    if (idx >= 0) availableForms[idx] = currentForm;

    await loadPublicForms();
    showActionToast('Nastavení formuláře uloženo!');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

// ------------------------------------------------ Edit Field Modal & Delete ----
function openEditFieldModal(key) {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění upravovat otázky formuláře', 'error');
    return;
  }
  const fields = getEffectiveFieldsForCurrentForm();
  const f = fields.find((x) => x.key === key);
  if (!f) return;

  const keyInput = document.getElementById('editFieldKey');
  if (keyInput) keyInput.value = f.key;
  const keyBadge = document.getElementById('editFieldKeyBadge');
  if (keyBadge) keyBadge.textContent = f.key;

  const originBadge = document.getElementById('editFieldOriginBadge');
  if (originBadge) {
    originBadge.textContent = f.isCustom ? 'Vlastní otázka' : 'Standardní pole';
    originBadge.className = `badge-tag ${f.isCustom ? 'badge-blue' : ''}`;
  }

  const labelInput = document.getElementById('editFieldLabel');
  if (labelInput) labelInput.value = f.type === 'bool' ? (f.formLabel || f.label) : f.label;

  let grp = f.group || 'other';
  if (['personal', 'address', 'casd', 'event'].includes(grp)) grp = 'personal';
  else if (grp === 'accommodation') grp = 'accommodation';
  else if (grp === 'catering') grp = 'catering';
  else if (['workshops', 'groups'].includes(grp)) grp = 'workshops';
  else if (['finance', 'discounts', 'merch', 'volunteer'].includes(grp)) grp = 'finance';
  else grp = 'other';

  const groupSelect = document.getElementById('editFieldGroup');
  if (groupSelect) groupSelect.value = grp;

  const typeEl = document.getElementById('editFieldType');
  const validTypes = ['text', 'textarea', 'select', 'bool', 'date', 'number'];
  if (typeEl) {
    typeEl.value = validTypes.includes(f.type) ? f.type : 'text';
    onEditFieldTypeChange(typeEl.value);
  }

  const optsEl = document.getElementById('editFieldOptions');
  if (optsEl) {
    optsEl.value = (f.options || []).join('\n');
    updateOptionsCounter(optsEl.value);
  }
  setupCatalogSource(allSystemFields.find((x) => x.key === key), currentForm?.fieldsConfig?.[key], { formSlug: currentForm?.slug || '', staticOptions });

  const phInput = document.getElementById('editFieldPlaceholder');
  if (phInput) phInput.value = f.placeholder || '';

  const enCb = document.getElementById('editFieldEnabled');
  if (enCb) enCb.checked = !!f.enabled;

  const reqCb = document.getElementById('editFieldRequired');
  if (reqCb) reqCb.checked = !!f.required;

  const isCore = ['first_name', 'last_name', 'email'].includes(f.key);
  const delBtn = document.getElementById('editFieldDeleteBtn');
  if (delBtn) {
    delBtn.disabled = isCore;
    delBtn.title = isCore ? 'Základní identifikační pole nelze smazat' : 'Smazat tuto otázku z formuláře';
    delBtn.style.opacity = isCore ? '0.4' : '1';
    delBtn.style.cursor = isCore ? 'not-allowed' : 'pointer';
  }
  if (enCb) enCb.disabled = isCore;
  if (reqCb) reqCb.disabled = isCore;

  const modal = document.getElementById('editFieldModalBackdrop');
  if (modal) modal.style.display = 'flex';
  if (labelInput) labelInput.focus();
}

function updateOptionsCounter(val = '') {
  const counterEl = document.getElementById('editFieldOptionsCount');
  if (!counterEl) return;
  const lines = String(val).includes('\n') ? String(val).split('\n') : String(val).split(',');
  const count = lines.map((x) => x.trim()).filter(Boolean).length;
  let word = 'možností';
  if (count === 1) word = 'možnost';
  else if (count >= 2 && count <= 4) word = 'možnosti';
  counterEl.textContent = `${count} ${word}`;
}

function closeEditFieldModal() {
  const modal = document.getElementById('editFieldModalBackdrop');
  if (modal) modal.style.display = 'none';
}

function onEditFieldTypeChange(type) {
  const grp = document.getElementById('editFieldOptionsGroup');
  if (grp) {
    grp.style.display = type === 'select' ? 'block' : 'none';
    if (type === 'select') {
      const optsEl = document.getElementById('editFieldOptions');
      updateOptionsCounter(optsEl?.value || '');
    }
  }
  onEditFieldSourceChange();
}

function onModalDeleteFieldClick() {
  const key = document.getElementById('editFieldKey')?.value;
  if (key) deleteFieldFromBuilder(key);
}

async function submitEditFieldModal(e) {
  e.preventDefault();
  const key = document.getElementById('editFieldKey')?.value;
  if (!key) return;

  const label = document.getElementById('editFieldLabel')?.value.trim();
  const group = document.getElementById('editFieldGroup')?.value || 'other';
  const type = document.getElementById('editFieldType')?.value || 'text';
  const placeholder = document.getElementById('editFieldPlaceholder')?.value.trim() || '';
  const enabled = !!document.getElementById('editFieldEnabled')?.checked;
  const required = enabled ? !!document.getElementById('editFieldRequired')?.checked : false;
  const rawOpts = document.getElementById('editFieldOptions')?.value || '';
  const optionsSource = type === 'select' ? getSelectedOptionsSource() : null;
  const fromCatalog = optionsSource === 'catalog';
  const options = type !== 'select' ? []
    : fromCatalog ? getManualOptionsList()
      : (rawOpts.includes('\n') ? rawOpts.split('\n') : rawOpts.split(',')).map((x) => x.trim()).filter(Boolean);

  if (!label) {
    showActionToast('Zadejte prosím popisek otázky', 'error');
    return;
  }
  if (type === 'select' && options.length === 0 && !fromCatalog) {
    showActionToast('Zadejte alespoň jednu možnost výběru', 'error');
    return;
  }

  const baseField = allSystemFields.find((x) => x.key === key);
  if (baseField?.isCustom) {
    const catalogSource = (type === 'select' && fromCatalog) ? getSelectedCustomCatalogSource() : null;
    if (type === 'select' && fromCatalog && !catalogSource?.catalog) {
      showActionToast('Vyberte prosím tabulku číselníku', 'error');
      return;
    }
    try {
      const res = await fetch(`/api/admin/custom-fields/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({
          type,
          options,
          catalogSource: (type === 'select' && fromCatalog) ? catalogSource : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showActionToast(data.error || 'Chyba při ukládání vlastní otázky', 'error');
        return;
      }
    } catch (err) {
      showActionToast(err.message || 'Chyba při ukládání vlastní otázky', 'error');
      return;
    }
  }

  if (!currentForm.fieldsConfig) currentForm.fieldsConfig = {};
  currentForm.fieldsConfig[key] = {
    ...(currentForm.fieldsConfig[key] || {}),
    label,
    formLabel: type === 'bool' ? label : undefined,
    group,
    type,
    options,
    ...(optionsSource ? { optionsSource, fullMode: getSelectedFullMode() } : {}),
    placeholder,
    enabled,
    required,
    deleted: false,
  };

  closeEditFieldModal();
  renderFormBuilder();
  await saveFormBuilderConfig();
  showActionToast(`Otázka „${label}“ byla upravena.`);
}

async function deleteFieldFromBuilder(key) {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění mazat otázky formuláře', 'error');
    return;
  }
  if (['first_name', 'last_name', 'email'].includes(key)) {
    showActionToast('Základní identifikační pole nelze smazat', 'error');
    return;
  }
  const f = getEffectiveFieldsForCurrentForm().find((x) => x.key === key);
  const label = f?.label || key;

  if (f?.isCustom) {
    try {
      const res = await fetch(`/api/admin/custom-fields/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'fetch' },
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Chyba při mazání vlastní otázky');
      }
    } catch (err) {
      showActionToast(err.message, 'error');
      return;
    }
  }

  if (!currentForm.fieldsConfig) currentForm.fieldsConfig = {};
  currentForm.fieldsConfig[key] = {
    ...(currentForm.fieldsConfig[key] || {}),
    deleted: true,
    enabled: false,
  };

  closeEditFieldModal();
  renderFormBuilder();
  await saveFormBuilderConfig();
}

// ------------------------------------------------ Custom Fields Modal ----
function openAddCustomFieldModal() {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění přidávat vlastní otázky', 'error');
    return;
  }
  document.getElementById('cfLabel').value = '';
  document.getElementById('cfType').value = 'text';
  document.getElementById('cfGroup').value = 'event';
  document.getElementById('cfOptions').value = '';
  document.getElementById('cfPlaceholder').value = '';
  document.getElementById('cfRequired').checked = false;
  document.getElementById('cfSensitive').checked = false;
  document.querySelectorAll('input[name="cfOptionsSource"]').forEach((r) => { r.checked = r.value === 'manual'; });
  setupNewCustomFieldCatalogUI();
  document.getElementById('cfOptionsGroup').style.display = 'none';
  document.getElementById('addCustomFieldModalBackdrop').style.display = 'flex';
  document.getElementById('cfLabel').focus();
}

function closeAddCustomFieldModal() {
  document.getElementById('addCustomFieldModalBackdrop').style.display = 'none';
}

function onCustomFieldTypeChange(type) {
  const grp = document.getElementById('cfOptionsGroup');
  if (grp) grp.style.display = type === 'select' ? 'flex' : 'none';
  if (type === 'select') setupNewCustomFieldCatalogUI();
}

async function submitAddCustomField(e) {
  e.preventDefault();
  const label = document.getElementById('cfLabel').value.trim();
  const type = document.getElementById('cfType').value;
  const group = document.getElementById('cfGroup').value;
  const options = document.getElementById('cfOptions').value.trim();
  const placeholder = document.getElementById('cfPlaceholder').value.trim();
  const required = document.getElementById('cfRequired').checked;
  const sensitive = document.getElementById('cfSensitive').checked;
  const cfSource = document.querySelector('input[name="cfOptionsSource"]:checked')?.value === 'catalog' ? 'catalog' : 'manual';
  const fromCatalog = type === 'select' && cfSource === 'catalog';
  const catalogSource = fromCatalog ? getNewCustomFieldCatalogSource() : null;

  if (!label) {
    showActionToast('Zadejte název otázky', 'error');
    return;
  }
  if (fromCatalog && !catalogSource?.catalog) {
    showActionToast('Vyberte prosím tabulku číselníku', 'error');
    return;
  }
  if (type === 'select' && !fromCatalog && !options) {
    showActionToast('Zadejte možnosti výběru oddělené čárkou', 'error');
    return;
  }

  const btn = document.getElementById('cfSubmitBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím sloupec...';

  try {
    const res = await fetch('/api/admin/custom-fields', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        label,
        type,
        group,
        options: fromCatalog ? [] : options,
        ...(fromCatalog ? { catalogSource } : {}),
        placeholder,
        required,
        sensitive,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření vlastní otázky');

    closeAddCustomFieldModal();
    await loadPublicForms();
    showActionToast(`Otázka „${label}“ přidána do DB i Sheets!`);
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit otázku & sloupec';
  }
}

async function deleteCustomQuestion(key) {
  if (!confirm('Opravdu chcete odstranit tuto vlastní otázku z formulářů?')) return;
  try {
    const res = await fetch(`/api/admin/custom-fields/${encodeURIComponent(key)}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání otázky');
    await loadPublicForms();
    showActionToast('Vlastní otázka odstraněna');
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

// ------------------------------------------------ Edit Record by ID Logic ----
async function loadRecordById() {
  const idInput = document.getElementById('editRecordIdInput');
  const id = idInput ? Number(idInput.value.trim()) : null;
  if (!id) {
    showActionToast('Zadejte platné ID záznamu', 'error');
    return;
  }

  const statusEl = document.getElementById('editModeStatus');
  if (statusEl) statusEl.textContent = `Načítám záznam #${id}...`;

  try {
    const formIdParam = currentForm?.id ? `&formId=${currentForm.id}` : '';
    const res = await fetch(`/api/admin/registrations/${id}?_t=${Date.now()}${formIdParam}`, {
      headers: { 'X-Requested-With': 'fetch' }
    });
    if (!res.ok) {
      throw new Error(`Záznam #${id} nebyl nalezen nebo k němu nemáte přístup.`);
    }
    const rec = await res.json();
    editModeId = rec.id;
    const displayId = rec.seq_id || rec.id;

    const form = document.getElementById('regForm');
    for (const [k, v] of Object.entries(rec)) {
      const el = form.elements[k];
      if (el) {
        if (el.type === 'checkbox') el.checked = v === 'Ano' || v === true;
        else el.value = v ?? '';
      }
    }

    if (rec.accommodation_house || rec.accommodation_bed) {
      const hStr = String(rec.accommodation_house || '').trim().toLowerCase();
      const matchHouse = internalAccommodationHouses.find((h) =>
        h.name.toLowerCase() === hStr ||
        (h.shortName && h.shortName.toLowerCase() === hStr) ||
        h.id.toLowerCase() === hStr ||
        h.name.toLowerCase().includes(hStr) ||
        hStr.includes(h.name.toLowerCase())
      );

      let roomName = '';
      if (rec.accommodation_bed) {
        const parts = rec.accommodation_bed.split('/');
        roomName = parts[0].trim();
      }

      selectedInternalBed = {
        houseName: matchHouse ? matchHouse.name : (rec.accommodation_house || ''),
        bedLabel: rec.accommodation_bed || '',
        roomName,
        priceCzk: 0,
        priceEur: 0,
      };
      editOriginalBed = { ...selectedInternalBed };

      if (matchHouse) selectedInternalHouseId = matchHouse.id;
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
    } else {
      selectedInternalBed = null;
      editOriginalBed = null;
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
    }

    if (statusEl) {
      statusEl.innerHTML = `✔ Editujete: <b>#${displayId} ${escapeHtml(rec.first_name || '')} ${escapeHtml(rec.last_name || '')}</b>`;
    }
    const submitBtn = document.getElementById('submitBtn');
    if (submitBtn) {
      submitBtn.innerHTML = `<span>💾 Uložit úpravy záznamu #${displayId}</span>`;
    }
    showActionToast(`Načten záznam #${displayId}`);
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Chyba: ' + err.message;
    showActionToast(err.message, 'error');
  }
}

function clearEditRecord(showToast = false) {
  editModeId = null;
  editOriginalBed = null;
  selectedInternalBed = null;
  const form = document.getElementById('regForm');
  if (form) form.reset();
  clearErrors();
  renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
  const statusEl = document.getElementById('editModeStatus');
  if (statusEl) statusEl.textContent = 'Zadejte ID registrace z databáze';
  const idInput = document.getElementById('editRecordIdInput');
  if (idInput) idInput.value = '';
  const submitBtn = document.getElementById('submitBtn');
  if (submitBtn) {
    submitBtn.innerHTML = currentMode === 'edit'
      ? '<span>💾 Uložit úpravy záznamu</span>'
      : '<span>💾 Odeslat registraci</span>';
  }
  if (showToast) {
    showActionToast('Formulář resetován');
  }
}

// ------------------------------------------------ History / Forms Modal ----
function renderPublicFormsTable() {
  const tbody = document.getElementById('publicFormsTableBody');
  if (!tbody) return;
  if (!availableForms || !availableForms.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 12px; color: #666;">Žádné akce k dispozici.</td></tr>';
    return;
  }
  const canManageDb = hasDatabasesManagePerm();

  tbody.innerHTML = availableForms.map((f) => {
    const cnt = f.registration_count ?? f.reg_count ?? 0;
    return `
      <tr style="${f.id === currentForm?.id ? 'background: #ffffcc; font-weight: bold;' : ''}">
        <td style="text-align: center;">${f.id}</td>
        <td><b>${escapeHtml(f.title)}</b></td>
        <td><code>/f/${escapeHtml(f.slug)}</code></td>
        <td>📊 <code>${escapeHtml(f.sheet_tab)}</code></td>
        <td style="text-align: center;">
          <span class="badge-tag ${f.is_active ? 'badge-green' : 'badge-red'}">${f.is_active ? 'Otevřeno' : 'Uzavřeno'}</span>
        </td>
        <td style="text-align: center;"><span class="badge-tag badge-blue">${cnt}</span></td>
        <td style="text-align: center; white-space: nowrap;">
          <button class="win-btn" style="padding: 1px 6px; font-size: 11px;" onclick="selectPublicFormFromModal('${escapeHtml(f.slug)}')">
            ${f.id === currentForm?.id ? '✔ Aktivní' : 'Vybrat'}
          </button>
          ${canManageDb ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px;" onclick="openPubRenameFormBox(${f.id})" title="Přejmenovat databázi, URL nebo list v Sheets">
              ✏️ Přejmenovat
            </button>
          ` : ''}
          ${canManageDb && f.id !== 1 ? `
            <button class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-left: 2px; color: #a00;" onclick="deletePublicForm(${f.id})" title="Smazat tuto databázi a její formulář">
              🗑️ Smazat
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

async function openPublicFormsManager() {
  const modal = document.getElementById('publicFormsModalBackdrop');
  if (modal) modal.style.display = 'flex';

  const titleEl = document.getElementById('publicFormsManagerTitle');
  if (titleEl) {
    titleEl.textContent = 'Databáze';
  }

  const tbody = document.getElementById('publicFormsTableBody');
  if (tbody && (!availableForms || !availableForms.length)) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 12px; color: #666;">Načítám databáze...</td></tr>';
  }

  await loadPublicForms();
  renderPublicFormsTable();
}

function closePublicFormsManager() {
  closePubRenameFormBox();
  document.getElementById('publicFormsModalBackdrop').style.display = 'none';
}

function openPubRenameFormBox(formId) {
  const f = availableForms.find((x) => x.id === Number(formId));
  if (!f) return;
  document.getElementById('pubRenameFormId').value = f.id;
  document.getElementById('pubRenameFormTitle').value = f.title || '';
  document.getElementById('pubRenameFormSlug').value = f.slug || '';
  document.getElementById('pubRenameFormSheetTab').value = f.sheet_tab || '';
  const box = document.getElementById('pubRenameFormBox');
  if (box) box.style.display = 'block';
  document.getElementById('pubRenameFormTitle')?.focus();
}

function closePubRenameFormBox() {
  const box = document.getElementById('pubRenameFormBox');
  if (box) box.style.display = 'none';
}

async function submitPubRenameForm() {
  const id = Number(document.getElementById('pubRenameFormId').value);
  const title = document.getElementById('pubRenameFormTitle').value.trim();
  const slug = document.getElementById('pubRenameFormSlug').value.trim();
  const sheetTab = document.getElementById('pubRenameFormSheetTab').value.trim();
  if (!id || !title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, URL kód i list v Sheets', 'error');
    return;
  }
  try {
    const res = await fetch(`/api/admin/forms/${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ title, slug, sheetTab }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při přejmenování databáze');
    closePubRenameFormBox();
    await loadPublicForms();
    renderPublicFormsTable();
    showActionToast(`Databáze „${data.form.title}“ upravena`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

async function deletePublicForm(formId) {
  const f = availableForms.find((x) => x.id === Number(formId));
  if (!f) return;
  const cnt = f.registration_count ?? f.reg_count ?? 0;
  if (!confirm(`Opravdu chcete trvale smazat databázi a formulář „${f.title}“ (#${f.id}) včetně jejích ${cnt} registrací?`)) {
    return;
  }
  try {
    const res = await fetch(`/api/admin/forms/${f.id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch' },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při mazání databáze');
    if (currentForm?.id === f.id) {
      currentForm = null;
    }
    closePubRenameFormBox();
    await loadPublicForms();
    renderPublicFormsTable();
    showActionToast(`Databáze „${f.title}“ byla smazána`);
  } catch (err) {
    showActionToast(err.message, 'error');
  }
}

function selectPublicFormFromModal(slug) {
  onSelectPublicForm(slug);
  closePublicFormsManager();
  focusApp();
}

function openPublicCreateFormDialog() {
  if (!hasDatabasesManagePerm()) {
    showActionToast('Nemáte oprávnění zakládat nové formuláře', 'error');
    return;
  }
  closePublicFormsManager();
  document.getElementById('publicCreateFormModalBackdrop').style.display = 'flex';
  const t = document.getElementById('pubNewFormTitle');
  if (t) {
    t.value = '';
    t.focus();
  }
  document.getElementById('pubNewFormSlug').value = '';
  document.getElementById('pubNewFormSheetTab').value = '';
  document.getElementById('pubNewFormDesc').value = '';
}

function closePublicCreateFormDialog(reopenManager = true) {
  document.getElementById('publicCreateFormModalBackdrop').style.display = 'none';
  if (reopenManager) {
    openPublicFormsManager();
  }
}

function autoGenPubSlug(title) {
  const slugInput = document.getElementById('pubNewFormSlug');
  const tabInput = document.getElementById('pubNewFormSheetTab');
  if (!slugInput || !tabInput) return;
  const slug = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  slugInput.value = slug;
  if (!tabInput.value) {
    tabInput.value = title.trim().slice(0, 30);
  }
}

async function submitPublicCreateForm(e) {
  e.preventDefault();
  const title = document.getElementById('pubNewFormTitle').value.trim();
  const slug = document.getElementById('pubNewFormSlug').value.trim();
  const sheetTab = document.getElementById('pubNewFormSheetTab').value.trim();
  const layoutMode = 'steps';
  const description = document.getElementById('pubNewFormDesc').value.trim();

  if (!title || !slug || !sheetTab) {
    showActionToast('Vyplňte název, kód a list v Google Sheets', 'error');
    return;
  }

  const btn = document.getElementById('pubSubmitCreateBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Vytvářím databázi a Sheets list...';

  try {
    const res = await fetch('/api/admin/forms', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ title, slug, sheetTab, layoutMode, description }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Chyba při vytváření formuláře');

    showActionToast(`Formulář „${title}“ byl vytvořen`);
    closePublicCreateFormDialog(false);
    await loadPublicForms();
    onSelectPublicForm(data.form?.slug || slug);
    openPublicFormsManager();
  } catch (err) {
    showActionToast('Chyba: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Vytvořit formulář & Sheets list';
  }
}

// ------------------------------------------------ Form Submit Handling ----
async function submitForm(e) {
  e.preventDefault();
  clearErrors();

  const form = document.getElementById('regForm');
  const data = {
    form_id: currentForm?.id || 1,
    slug: currentForm?.slug,
    _internalTest: true,
    gdpr_consent: !!form.elements.gdpr_consent?.checked,
  };

  for (const f of getEffectiveFieldsForCurrentForm()) {
    if (!f.enabled) continue;
    const el = form.elements[f.key];
    if (!el) continue;
    if (f.type === 'bool') {
      data[f.key] = el.checked ? 'Ano' : 'Ne';
    } else {
      data[f.key] = String(el.value ?? '').trim();
    }
  }

  const submitBtn = document.getElementById('submitBtn');
  submitBtn.disabled = true;

  try {
    let res;
    if (editModeId) {
      res = await fetch(`/api/admin/registrations/${editModeId}?_t=${Date.now()}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ data }),
      });
    } else {
      res = await fetch(`/api/register?_t=${Date.now()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      });
    }

    const result = await res.json();

    if (!res.ok) {
      if (result.errors) {
        displayErrors(result.errors);
        showActionToast('Zkontrolujte označená pole ve formuláři', 'error');
      } else {
        throw new Error(result.error || 'Neznámá chyba serveru');
      }
      return;
    }

    if (editModeId) {
      const seqNum = result.registration?.seq_id || editModeId;
      showActionToast(`Registrace #${seqNum} uložena`);
    } else {
      showActionToast(`Registrace #${result.id} zapsána do DB!`);
      form.reset();
      selectedInternalBed = null;
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
      await loadPublicForms();
    }
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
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
  const canEditRecords = Boolean(currentUser?.permissions?.superadmin || currentUser?.permissions?.canEdit);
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
