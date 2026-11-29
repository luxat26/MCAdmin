// ==========================================================================
//  Form Studio: Testovací vyplnění, úprava záznamu dle ID a odeslání formuláře
// ==========================================================================

import { escapeHtml } from '../admin/core/api.js';
import { showActionToast } from '../admin/core/toast.js';
import { getEffectiveFieldsForCurrentForm, studio } from './studio-state.js';
import { loadPublicForms } from './studio-shell.js';
import { renderInternalAccommodationPicker, applyRecordAccommodation, resetInternalBedSelection } from './accommodation-studio.js';

export function clearErrors() {
  document.querySelectorAll('.field-error').forEach((el) => {
    el.style.display = 'none';
    el.textContent = '';
  });
  document.querySelectorAll('.win-input, .win-select, .win-textarea').forEach((el) => {
    el.style.border = '';
  });
}

export function displayErrors(errors) {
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

export function renderInternalFieldHtml(f) {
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

export function renderInternalDynamicForm() {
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

// ------------------------------------------------ Edit Record by ID Logic ----
export async function loadRecordById() {
  const idInput = document.getElementById('editRecordIdInput');
  const id = idInput ? Number(idInput.value.trim()) : null;
  if (!id) {
    showActionToast('Zadejte platné ID záznamu', 'error');
    return;
  }

  const statusEl = document.getElementById('editModeStatus');
  if (statusEl) statusEl.textContent = `Načítám záznam #${id}...`;

  try {
    const formIdParam = studio.currentForm?.id ? `&formId=${studio.currentForm.id}` : '';
    const res = await fetch(`/api/admin/registrations/${id}?_t=${Date.now()}${formIdParam}`, {
      headers: { 'X-Requested-With': 'fetch' }
    });
    if (!res.ok) {
      throw new Error(`Záznam #${id} nebyl nalezen nebo k němu nemáte přístup.`);
    }
    const rec = await res.json();
    studio.editModeId = rec.id;
    const displayId = rec.seq_id || rec.id;

    const form = document.getElementById('regForm');
    for (const [k, v] of Object.entries(rec)) {
      const el = form.elements[k];
      if (el) {
        if (el.type === 'checkbox') el.checked = v === 'Ano' || v === true;
        else el.value = v ?? '';
      }
    }

    applyRecordAccommodation(rec);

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

export function clearEditRecord(showToast = false) {
  studio.editModeId = null;
  resetInternalBedSelection({ clearOriginal: true });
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
    submitBtn.innerHTML = studio.currentMode === 'edit'
      ? '<span>💾 Uložit úpravy záznamu</span>'
      : '<span>💾 Odeslat registraci</span>';
  }
  if (showToast) {
    showActionToast('Formulář resetován');
  }
}

// ------------------------------------------------ Form Submit Handling ----
export async function submitForm(e) {
  e.preventDefault();
  clearErrors();

  const form = document.getElementById('regForm');
  const data = {
    form_id: studio.currentForm?.id || 1,
    slug: studio.currentForm?.slug,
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
    if (studio.editModeId) {
      res = await fetch(`/api/admin/registrations/${studio.editModeId}?_t=${Date.now()}`, {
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

    if (studio.editModeId) {
      const seqNum = result.registration?.seq_id || studio.editModeId;
      showActionToast(`Registrace #${seqNum} uložena`);
    } else {
      showActionToast(`Registrace #${result.id} zapsána do DB!`);
      form.reset();
      resetInternalBedSelection();
      renderInternalAccommodationPicker('internalAccommodationPickerRoot', false);
      await loadPublicForms();
    }
  } catch (err) {
    showActionToast(err.message, 'error');
  } finally {
    submitBtn.disabled = false;
  }
}
