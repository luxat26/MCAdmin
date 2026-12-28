// ==========================================================================
//  Form Studio: Editor polí formuláře, modal úpravy otázky a mazání otázek
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { openModal, closeModal } from '../admin/core/window-manager.js';
import { setupCatalogSource, onEditFieldSourceChange, getSelectedOptionsSource, getManualOptionsList, getSelectedFullMode, getSelectedCustomCatalogSource, clearCatalogSourceCache } from './catalog-source.js';
import { renderRulesEditor } from './rules-editor.js';
import { getEffectiveFieldsForCurrentForm, hasStudioManagePerm, studio } from './studio-state.js';
import { loadPublicForms } from './studio-shell.js';
import { toggleBuilderAccommodationMap } from './accommodation-studio.js';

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

export function filterBuilderByCategory(cat) {
  builderActiveCategory = cat;
  document.querySelectorAll('#builderCategoryTabs .win-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.bcategory === cat);
  });
  if (cat === 'accommodation') {
    toggleBuilderAccommodationMap(true);
  }
  filterBuilderFields();
}

export function filterBuilderFields() {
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

export function renderFormBuilder() {
  if (!studio.currentForm) return;
  const badge = document.getElementById('builderActiveFormBadge');
  if (badge) badge.textContent = `[${studio.currentForm.title} (#${studio.currentForm.id}) – List: ${studio.currentForm.sheet_tab || 'Registrace'}]`;

  const titleInput = document.getElementById('builderFormTitle');
  if (titleInput) titleInput.value = studio.currentForm.title || '';
  const descInput = document.getElementById('builderFormDesc');
  if (descInput) descInput.value = studio.currentForm.description || '';
  const layoutInput = document.getElementById('builderLayoutMode');
  if (layoutInput) layoutInput.value = 'steps';
  const activeInput = document.getElementById('builderIsActive');
  if (activeInput) activeInput.value = String(studio.currentForm.is_active ? 1 : 0);

  const tbody = document.getElementById('builderFieldsTableBody');
  const effectiveFields = getEffectiveFieldsForCurrentForm().filter((f) => !f.deleted);
  renderRulesEditor({ form: studio.currentForm, fields: effectiveFields, canEdit: hasStudioManagePerm() });

  if (!tbody.dataset.builderEventsBound) {
    tbody.dataset.builderEventsBound = '1';
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-builder-action]');
      if (!btn) return;
      const key = btn.closest('tr')?.dataset?.fieldKey;
      if (!key) return;
      if (btn.dataset.builderAction === 'edit') openEditFieldModal(key);
      else if (btn.dataset.builderAction === 'delete') deleteFieldFromBuilder(key);
    });
    tbody.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input, select, textarea')) return;
      const tr = e.target.closest('tr[data-field-key]');
      if (tr?.dataset?.fieldKey) openEditFieldModal(tr.dataset.fieldKey);
    });
  }

  tbody.innerHTML = effectiveFields.map((f) => {
    const isAlwaysOn = f.key === 'first_name' || f.key === 'last_name' || f.key === 'email';
    return `
      <tr data-field-key="${escapeHtml(f.key)}" data-field-group="${escapeHtml(f.group || 'other')}" data-field-label="${escapeHtml(f.label || '').toLowerCase()}" style="${!f.enabled ? 'opacity: 0.6; background: #f2f2f2;' : ''}">
        <td style="text-align: center;">
          <input type="checkbox" class="win-checkbox b-enabled" ${f.enabled ? 'checked' : ''} ${isAlwaysOn ? 'disabled title="Základní identifikační pole je vždy zapnuté"' : ''} onchange="onBuilderRowToggle(this)">
        </td>
        <td style="text-align: center;">
          <input type="checkbox" class="win-checkbox b-required" ${f.required ? 'checked' : ''} ${!f.enabled || isAlwaysOn ? 'disabled' : ''}>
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
          <button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; margin-right: 3px;" data-builder-action="edit" title="Upravit otázku a nastavení">✏️</button>
          ${isAlwaysOn
            ? `<button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; opacity: 0.4;" disabled title="Základní identifikační pole nelze smazat">🗑️</button>`
            : `<button type="button" class="win-btn" style="padding: 1px 5px; font-size: 11px; color: #a00;" data-builder-action="delete" title="Smazat tuto otázku z formuláře">🗑️</button>`
          }
        </td>
      </tr>
    `;
  }).join('');

  filterBuilderFields();
}

export function onBuilderRowToggle(cb) {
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

export function builderToggleAllFields(state) {
  document.querySelectorAll('#builderFieldsTableBody tr').forEach((tr) => {
    const cb = tr.querySelector('.b-enabled');
    if (cb && !cb.disabled) {
      cb.checked = !!state;
      onBuilderRowToggle(cb);
    }
  });
  showActionToast(state ? 'Všechna pole zapnuta' : 'Volitelná pole vypnuta');
}

let editModalGroupState = { originalGroup: null, mappedGroup: null };
let isSavingBuilderConfig = false;

export async function saveFormBuilderConfig({ patchKey = null, patchValue = null, silent = false } = {}) {
  if (!studio.currentForm || isSavingBuilderConfig) return false;
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění upravovat šablonu formuláře', 'error');
    return false;
  }
  const title = document.getElementById('builderFormTitle')?.value.trim();
  const description = document.getElementById('builderFormDesc')?.value.trim() || '';
  const layoutMode = 'steps';
  const isActive = document.getElementById('builderIsActive')?.value === '1';

  if (!title) {
    showActionToast('Zadejte prosím název formuláře', 'error');
    return false;
  }

  const fieldsConfig = { ...(studio.currentForm.fieldsConfig || {}) };
  document.querySelectorAll('#builderFieldsTableBody tr').forEach((tr) => {
    const key = tr.dataset.fieldKey;
    const baseField = studio.allSystemFields.find((x) => x.key === key);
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
  if (patchKey) fieldsConfig[patchKey] = patchValue;

  const saveBtn = document.querySelector('button[onclick="saveFormBuilderConfig()"]');
  isSavingBuilderConfig = true;
  if (saveBtn) saveBtn.disabled = true;
  try {
    const res = await fetch(`/api/admin/forms/${studio.currentForm.id}`, {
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
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Chyba při ukládání nastavení formuláře');

    studio.currentForm = data.form;
    const idx = studio.availableForms.findIndex((f) => f.id === studio.currentForm.id);
    if (idx >= 0) studio.availableForms[idx] = studio.currentForm;

    await loadPublicForms();
    if (!silent) showActionToast('Nastavení formuláře uloženo!');
    return true;
  } catch (err) {
    showActionToast(err.message, 'error');
    return false;
  } finally {
    isSavingBuilderConfig = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

// ------------------------------------------------ Edit Field Modal & Delete ----
export function openEditFieldModal(key) {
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
  editModalGroupState = { originalGroup: f.group || 'other', mappedGroup: grp };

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
  const rawBase = studio.allSystemFields.find((x) => x.key === key);
  const perForm = studio.currentFormFieldsByKey?.[key];
  const mergedBase = rawBase && perForm
    ? {
        ...rawBase,
        options: Array.isArray(perForm.options) ? perForm.options : rawBase.options,
        optionsFromCatalog: perForm.optionsFromCatalog !== undefined ? Boolean(perForm.optionsFromCatalog) : rawBase.optionsFromCatalog,
      }
    : rawBase;
  setupCatalogSource(mergedBase, studio.currentForm?.fieldsConfig?.[key], {
    formId: studio.currentForm?.id || null,
    formSlug: studio.currentForm?.slug || '',
    staticOptions: studio.staticOptions,
  });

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
  if (modal) openModal('editFieldModalBackdrop');
  if (labelInput) labelInput.focus();
}

export function updateOptionsCounter(val = '') {
  const counterEl = document.getElementById('editFieldOptionsCount');
  if (!counterEl) return;
  const count = String(val ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).length;
  let word = 'možností';
  if (count === 1) word = 'možnost';
  else if (count >= 2 && count <= 4) word = 'možnosti';
  counterEl.textContent = `${count} ${word}`;
}

export function closeEditFieldModal() {
  const modal = document.getElementById('editFieldModalBackdrop');
  if (modal) closeModal('editFieldModalBackdrop');
}

export function onEditFieldTypeChange(type) {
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

export function onModalDeleteFieldClick() {
  const key = document.getElementById('editFieldKey')?.value;
  if (key) deleteFieldFromBuilder(key);
}

export async function submitEditFieldModal(e) {
  e.preventDefault();
  const key = document.getElementById('editFieldKey')?.value;
  if (!key) return;

  const label = document.getElementById('editFieldLabel')?.value.trim();
  const selectedGroup = document.getElementById('editFieldGroup')?.value || 'other';
  const group = (editModalGroupState.originalGroup && selectedGroup === editModalGroupState.mappedGroup)
    ? editModalGroupState.originalGroup
    : selectedGroup;
  const type = document.getElementById('editFieldType')?.value || 'text';
  const placeholder = document.getElementById('editFieldPlaceholder')?.value.trim() || '';
  const enabled = !!document.getElementById('editFieldEnabled')?.checked;
  const required = enabled ? !!document.getElementById('editFieldRequired')?.checked : false;
  const rawOpts = document.getElementById('editFieldOptions')?.value || '';
  const optionsSource = type === 'select' ? getSelectedOptionsSource() : null;
  const fromCatalog = optionsSource === 'catalog';
  const options = type !== 'select' ? []
    : fromCatalog ? getManualOptionsList()
      : String(rawOpts).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

  if (!label) {
    showActionToast('Zadejte prosím popisek otázky', 'error');
    return;
  }
  if (type === 'select' && options.length === 0 && !fromCatalog) {
    showActionToast('Zadejte alespoň jednu možnost výběru', 'error');
    return;
  }

  const baseField = studio.allSystemFields.find((x) => x.key === key);
  let customCatalogPatch = {};
  if (baseField?.isCustom) {
    const catalogSource = (type === 'select' && fromCatalog) ? getSelectedCustomCatalogSource() : null;
    if (type === 'select' && fromCatalog && !catalogSource?.catalog) {
      showActionToast('Vyberte prosím tabulku číselníku', 'error');
      return;
    }
    customCatalogPatch = { catalogSource: (type === 'select' && fromCatalog) ? catalogSource : null };
  }

  const nextFieldPatch = {
    ...(studio.currentForm?.fieldsConfig?.[key] || {}),
    label,
    formLabel: type === 'bool' ? label : undefined,
    group,
    type,
    options,
    ...(optionsSource ? { optionsSource, fullMode: getSelectedFullMode() } : {}),
    ...customCatalogPatch,
    placeholder,
    enabled,
    required,
    deleted: false,
  };

  const submitBtn = e.submitter || document.querySelector('#editFieldModalBackdrop button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    const ok = await saveFormBuilderConfig({ patchKey: key, patchValue: nextFieldPatch, silent: true });
    if (!ok) return;
    closeEditFieldModal();
    clearCatalogSourceCache(studio.currentForm?.id);
    showActionToast(`Otázka „${label}“ byla upravena.`);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

export async function deleteFieldFromBuilder(key) {
  if (!hasStudioManagePerm()) {
    showActionToast('Nemáte oprávnění mazat otázky formuláře', 'error');
    return;
  }
  if (['first_name', 'last_name', 'email'].includes(key)) {
    showActionToast('Základní identifikační pole nelze smazat', 'error');
    return;
  }
  const f = getEffectiveFieldsForCurrentForm().find((x) => x.key === key);

  if (f?.isCustom) {
    try {
      const res = await fetch(`/api/admin/custom-fields/${encodeURIComponent(key)}?formId=${encodeURIComponent(studio.currentForm?.id || '')}`, {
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

  const nextFieldPatch = {
    ...(studio.currentForm?.fieldsConfig?.[key] || {}),
    deleted: true,
    enabled: false,
  };
  const ok = await saveFormBuilderConfig({ patchKey: key, patchValue: nextFieldPatch });
  if (ok) closeEditFieldModal();
}
