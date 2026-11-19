// ==========================================================================
//  Participant Registration Form Client Logic (/f/:slug)
//  Airy Liquid Glass UI – ES6 Module
// ==========================================================================

import { loadAccommodationData, selectHouse, selectBed, clearSelectedBed, updateLivePriceTally } from './participant/accommodation-picker.js';
import { enhanceLiquidControls, syncLiquidControls, syncLiquidControlError, closeAllLiquidPopovers } from './participant/liquid-controls.js';

const THEME_STORAGE_KEY = 'mc_public_theme';
let formMeta = null;
let wizardSteps = [];
let currentStepIndex = 0;
const INTERNAL_HIDDEN_KEYS = new Set(['total_price', 'payment_status', 'variable_symbol', 'referral']);

const SECTION_DEFS = [
  { id: 'sec-personal', title: 'Osobní údaje', groups: ['personal', 'address', 'casd', 'event'] },
  { id: 'sec-accommodation', title: 'Ubytování', groups: ['accommodation'], isAccommodation: true },
  { id: 'sec-catering', title: 'Strava', groups: ['catering'] },
  { id: 'sec-workshops', title: 'Workshopy', groups: ['workshops', 'groups'] },
  { id: 'sec-finance', title: 'Platba & tričko', groups: ['merch', 'discounts', 'volunteer', 'finance', 'emergency', 'other'], isFinance: true },
];

/**
 * Escapes HTML special characters to prevent XSS in dynamic templates.
 * @param {*} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Applies the selected Liquid Glass theme ('light' or 'dark') and persists it.
 * @param {'light'|'dark'} theme
 */
export function applyParticipantTheme(theme) {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark';
  if (isDark) {
    document.documentElement.setAttribute('data-theme', 'dark');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }

  try {
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
  } catch {
    // Ignore storage errors in restricted browsing modes
  }

  const btn = document.getElementById('participantThemeToggleBtn');
  if (btn) {
    btn.textContent = isDark ? '☀️ Světlé sklo' : '🌙 Tmavé sklo';
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
  }
}

/**
 * Toggles between Airy Light Glass and Deep Aurora Dark Glass themes.
 */
export function toggleParticipantTheme() {
  if (typeof document === 'undefined') return;
  const isCurrentlyDark = document.documentElement.getAttribute('data-theme') === 'dark';
  applyParticipantTheme(isCurrentlyDark ? 'light' : 'dark');
}

function getSavedTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function getSlugFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if ((parts[0] === 'f' || parts[0] === 'r') && parts[1]) {
    return decodeURIComponent(parts[1]);
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('form') || 'hlavni-2026';
}

/**
 * Initializes the participant registration form by loading metadata and rooms.
 * @returns {Promise<void>}
 */
export async function initParticipantForm() {
  applyParticipantTheme(getSavedTheme());

  const slug = getSlugFromLocation();
  const loadingCard = document.getElementById('loadingCard');
  const closedCard = document.getElementById('closedCard');
  const activeView = document.getElementById('activeFormView');

  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (!res.ok) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = 'Formulář nebyl nalezen';
      document.getElementById('closedText').textContent = 'Zkontrolujte prosím odkaz, který jste obdrželi od organizátorů akce.';
      return;
    }

    formMeta = await res.json();
    document.title = `${formMeta.title} – Přihláška`;

    if (!formMeta.is_active) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = `${formMeta.title} – Přihlašování uzavřeno`;
      document.getElementById('closedText').textContent =
        formMeta.description || 'Registrace na tuto akci již byly uzavřeny. V případě dotazů kontaktujte organizátory.';
      return;
    }

    document.getElementById('eventTitle').textContent = formMeta.title;
    const descEl = document.getElementById('eventDesc');
    if (formMeta.description) {
      descEl.textContent = formMeta.description;
      descEl.style.display = 'block';
    } else {
      descEl.style.display = 'none';
    }

    renderFormFields(formMeta.fields || []);
    setupLayoutMode(formMeta.layout_mode || 'steps');

    loadingCard.style.display = 'none';
    activeView.style.display = 'block';

    await loadAccommodationData(slug, escapeHtml);
    updateLivePriceTally();
  } catch {
    loadingCard.style.display = 'none';
    closedCard.style.display = 'block';
    document.getElementById('closedTitle').textContent = 'Chyba načítání formuláře';
    document.getElementById('closedText').textContent = 'Nepodařilo se spojit se serverem. Zkuste prosím obnovit stránku.';
  }
}

function renderFieldControl(f) {
  const reqStar = f.required ? '<span class="required-star">*</span>' : '';
  const isFullWidth = f.type === 'textarea' || f.type === 'bool' || f.key === 'street';
  const k = escapeHtml(f.key);

  if (f.type === 'bool') {
    const text = escapeHtml(f.formLabel || f.label);
    return `<div class="field-item full-width" data-field-key="${k}"><label class="checkbox-card" for="f_${k}"><input type="checkbox" id="f_${k}" name="${k}" ${f.required ? 'required' : ''}><span class="checkbox-card-text">${text}${reqStar}</span></label><div class="field-error-msg" id="err-${k}"></div></div>`;
  }

  let controlHtml = '';
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
    controlHtml = `<select class="field-select" id="f_${k}" name="${k}" ${f.required ? 'required' : ''}><option value="" disabled selected>Vyberte možnost…</option>${opts}</select>`;
  } else if (f.type === 'textarea') {
    controlHtml = `<textarea class="field-textarea" id="f_${k}" name="${k}" ${f.max ? `maxlength="${f.max}"` : ''} ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}"></textarea>`;
  } else {
    const inputType = f.type === 'email' ? 'email' : f.type === 'tel' ? 'tel' : f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text';
    controlHtml = `<input class="field-input" id="f_${k}" name="${k}" type="${inputType}" ${f.max ? `maxlength="${f.max}"` : ''} ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}">`;
  }

  return `<div class="field-item ${isFullWidth ? 'full-width' : ''}" data-field-key="${k}"><label class="field-label" for="f_${k}">${escapeHtml(f.label)}${reqStar}</label>${controlHtml}<div class="field-error-msg" id="err-${k}"></div></div>`;
}

function updateConditionalFields() {
  const form = document.getElementById('participantForm');
  if (!form) return;
  const showShirt = form.elements.tshirt_wanted?.value === 'Ano';
  const isSobot = String(form.elements.participant_group?.value || '').toLowerCase().includes('sobot');
  const toggle = (k, show) => form.querySelector(`[data-field-key="${k}"]`)?.classList.toggle('lg-field-hidden', !show);
  ['tshirt_size', 'tshirt_color'].forEach((k) => toggle(k, showShirt));
  ['sobotar_meals', 'stay_afternoon_saturday'].forEach((k) => toggle(k, isSobot));
}

function renderFormFields(fields) {
  const container = document.getElementById('sectionsContainer');
  const extraConsents = document.getElementById('extraConsentsContainer');
  container.innerHTML = '<input type="hidden" id="f_total_price" name="total_price" value="">';
  extraConsents.innerHTML = '';
  extraConsents.style.display = 'none';

  const mainFields = [];
  const consentFields = [];
  for (const f of fields) {
    if (INTERNAL_HIDDEN_KEYS.has(f.key)) continue;
    if (f.key === 'photo_consent') consentFields.push(f);
    else mainFields.push(f);
  }

  if (consentFields.length) {
    extraConsents.style.display = 'flex';
    extraConsents.style.flexDirection = 'column';
    extraConsents.innerHTML = consentFields.map(renderFieldControl).join('');
  }

  wizardSteps = [];

  for (const sec of SECTION_DEFS) {
    const secFields = mainFields.filter((f) => sec.groups.includes(f.group || 'other'));

    if (sec.isAccommodation) {
      const sectionEl = document.createElement('section');
      sectionEl.className = 'form-section';
      sectionEl.dataset.stepSection = sec.id;
      const nonBedFields = secFields.filter((f) => f.key !== 'accommodation' && f.key !== 'accommodation_house' && f.key !== 'accommodation_bed');
      sectionEl.innerHTML = `<h2 class="section-title">${escapeHtml(sec.title)}</h2>
        <div class="field-item full-width" style="margin-bottom: 10px;">
          <input type="hidden" id="f_accommodation_house" name="accommodation_house" value="">
          <input type="hidden" id="f_accommodation_bed" name="accommodation_bed" value="">
          <input type="checkbox" id="f_accommodation" name="accommodation" value="Ano" style="display: none;">
          <div id="accommodationPickerRoot" class="acc-container"></div>
          <div class="field-error-msg" id="err-accommodation_bed"></div>
        </div>${nonBedFields.length ? `<div class="fields-grid" style="margin-top: 14px;">${nonBedFields.map(renderFieldControl).join('')}</div>` : ''}`;
      container.appendChild(sectionEl);
      wizardSteps.push({ id: sec.id, title: sec.title, element: sectionEl, fields: secFields, isAccommodation: true });
      continue;
    }

    if (!secFields.length) continue;

    const sectionEl = document.createElement('section');
    sectionEl.className = 'form-section';
    sectionEl.dataset.stepSection = sec.id;
    sectionEl.innerHTML = `<h2 class="section-title">${escapeHtml(sec.title)}</h2>
      <div class="fields-grid">${secFields.map(renderFieldControl).join('')}</div>
      ${sec.isFinance ? '<div id="livePriceBreakdownRoot" style="margin-top: 18px;"></div>' : ''}`;
    container.appendChild(sectionEl);
    wizardSteps.push({ id: sec.id, title: sec.title, element: sectionEl, fields: secFields, isFinance: sec.isFinance });
  }

  const consentSec = document.getElementById('consentSection');
  wizardSteps.push({ id: 'consent', title: 'Dokončení', element: consentSec, fields: [...consentFields, { key: 'gdpr_consent', label: 'Souhlas GDPR', type: 'bool', required: true }] });

  const form = document.getElementById('participantForm');
  const priceFields = ['tshirt_wanted', 'team_role', 'hall_donation', 'ticket_type'];
  form.addEventListener('input', (e) => {
    const name = e.target?.name;
    if (!name) return;
    clearSingleFieldError(name);
    if (priceFields.includes(name)) updateLivePriceTally();
  });
  form.addEventListener('change', (e) => {
    const name = e.target?.name;
    if (name && priceFields.includes(name)) updateLivePriceTally();
    if (name === 'tshirt_wanted' || name === 'participant_group') updateConditionalFields();
  });
  enhanceLiquidControls(form);
  updateConditionalFields();
}

function setupLayoutMode(mode) {
  const progressBar = document.getElementById('stepsProgressBar');
  const singleFooter = document.getElementById('singlePageFooter');
  const stepsFooter = document.getElementById('stepsFooter');

  if (mode === 'steps' && wizardSteps.length > 1) {
    progressBar.style.display = 'flex';
    singleFooter.style.display = 'none';
    stepsFooter.style.display = 'flex';
    currentStepIndex = 0;
    updateWizardUI(0);
  } else {
    progressBar.style.display = 'none';
    singleFooter.style.display = 'flex';
    stepsFooter.style.display = 'none';
    wizardSteps.forEach((s) => {
      s.element.style.display = 'block';
    });
  }
}

/**
 * Checks without mutating error DOM whether a wizard step's required fields (or bed selection) are filled.
 * @param {number} stepIndex
 * @returns {boolean}
 */
export function isStepComplete(stepIndex) {
  const step = wizardSteps[stepIndex];
  if (!step || typeof document === 'undefined') return false;
  const form = document.getElementById('participantForm');
  if (!form) return false;
  if (step.isAccommodation && !document.getElementById('f_accommodation_bed')?.value) return false;

  let hasReq = !!step.isAccommodation;
  let hasAny = false;
  for (const f of step.fields || []) {
    const el = form.elements?.[f.key];
    if (!el) continue;
    const filled = f.type === 'bool' ? !!el.checked : !!String(el.value || '').trim();
    if (filled) hasAny = true;
    if (f.required) {
      hasReq = true;
      if (!filled) return false;
    }
  }
  return hasReq || hasAny;
}

function updateWizardUI(direction = 0) {
  const progressBar = document.getElementById('stepsProgressBar');
  progressBar.innerHTML = wizardSteps.map((s, idx) => {
    const isCompleted = idx !== currentStepIndex && isStepComplete(idx);
    const stateClass = idx === currentStepIndex ? 'active' : isCompleted ? 'completed' : '';
    const numContent = isCompleted ? '✓' : idx + 1;
    return `<div class="step-indicator ${stateClass}" onclick="jumpToWizardStep(${idx})"><span class="step-num">${numContent}</span><span>${escapeHtml(s.title)}</span></div>`;
  }).join('');

  wizardSteps.forEach((s, idx) => {
    s.element.classList.remove('lg-step-anim-next', 'lg-step-anim-prev');
    if (idx === currentStepIndex) {
      s.element.style.display = 'block';
      if (direction > 0) s.element.classList.add('lg-step-anim-next');
      else if (direction < 0) s.element.classList.add('lg-step-anim-prev');
    } else {
      s.element.style.display = 'none';
    }
  });

  const prevBtn = document.getElementById('prevStepBtn');
  const nextBtn = document.getElementById('nextStepBtn');
  const submitStepsBtn = document.getElementById('submitBtnSteps');
  const counterLabel = document.getElementById('stepCounterLabel');

  prevBtn.style.visibility = currentStepIndex === 0 ? 'hidden' : 'visible';
  counterLabel.textContent = `Krok ${currentStepIndex + 1} z ${wizardSteps.length}`;

  const isLast = currentStepIndex === wizardSteps.length - 1;
  nextBtn.style.display = isLast ? 'none' : 'inline-flex';
  submitStepsBtn.style.display = isLast ? 'inline-flex' : 'none';

  if (wizardSteps[currentStepIndex]?.isFinance) {
    updateLivePriceTally();
  }
}

function validateStepFields(stepIndex) {
  const step = wizardSteps[stepIndex];
  if (!step) return true;
  let valid = true;
  const form = document.getElementById('participantForm');

  if (step.isAccommodation) {
    const bedVal = document.getElementById('f_accommodation_bed')?.value;
    if (!bedVal) {
      setFieldError('accommodation_bed', 'Vyberte si prosím konkrétní lůžko nebo zvolte možnost Vlastní / Bez ubytování.');
      valid = false;
    }
  }

  for (const f of step.fields) {
    if (!f.required) continue;
    const el = form.elements[f.key];
    if (!el || el.closest?.('.lg-field-hidden')) continue;
    if (f.type === 'bool') {
      if (!el.checked) {
        setFieldError(f.key, 'Toto potvrzení je povinné.');
        valid = false;
      }
    } else if (!String(el.value || '').trim()) {
      setFieldError(f.key, 'Toto pole je povinné.');
      valid = false;
    }
  }
  return valid;
}

/**
 * Advances or rewinds the step wizard by delta (+1 or -1) without blocking on unfinished phases.
 * @param {number} delta
 */
export function changeWizardStep(delta) {
  closeAllLiquidPopovers();
  hideErrorBanner();
  const next = currentStepIndex + delta;
  if (next < 0 || next >= wizardSteps.length) return;
  currentStepIndex = next;
  updateWizardUI(delta);
  if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' });
}

/**
 * Jumps directly to any target wizard phase index without blocking on unfinished phases.
 * @param {number} targetIdx
 */
export function jumpToWizardStep(targetIdx) {
  if (targetIdx < 0 || targetIdx >= wizardSteps.length || targetIdx === currentStepIndex) return;
  closeAllLiquidPopovers();
  hideErrorBanner();
  const direction = targetIdx > currentStepIndex ? 1 : -1;
  currentStepIndex = targetIdx;
  updateWizardUI(direction);
  if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' });
}

/**
 * Returns current wizard navigation state snapshot.
 * @returns {{ currentStepIndex: number, stepCount: number, formMeta: object|null }}
 */
export function getWizardState() {
  return { currentStepIndex, stepCount: wizardSteps.length, formMeta };
}

/**
 * Sets internal wizard state for isolated unit tests.
 * @param {{ steps?: Array, stepIndex?: number, meta?: object|null }} [state={}]
 */
export function setWizardStateForTest({ steps, stepIndex, meta } = {}) {
  if (Array.isArray(steps)) wizardSteps = steps;
  if (typeof stepIndex === 'number') currentStepIndex = stepIndex;
  if (meta !== undefined) formMeta = meta;
}

function clearAllErrors() {
  hideErrorBanner();
  document.querySelectorAll('.field-error-msg').forEach((el) => { el.textContent = ''; el.classList.remove('visible'); });
  document.querySelectorAll('.has-error').forEach((el) => { el.classList.remove('has-error'); });
}

function clearSingleFieldError(key) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) { inputEl.classList.remove('has-error'); syncLiquidControlError(inputEl, false); }
}

function setFieldError(key, msg) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) { errEl.textContent = msg; errEl.classList.add('visible'); }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) { inputEl.classList.add('has-error'); syncLiquidControlError(inputEl, true); }
}

function showErrorBanner(msg) {
  const banner = document.getElementById('errorBanner');
  banner.textContent = msg;
  banner.className = 'alert-banner error';
}

function hideErrorBanner() {
  const banner = document.getElementById('errorBanner');
  banner.textContent = '';
  banner.className = 'alert-banner';
}

/**
 * Handles participant form submission and 409 bed conflict / validation errors.
 * @param {SubmitEvent} e
 * @returns {Promise<void>}
 */
export async function onSubmitParticipantForm(e) {
  e.preventDefault();
  clearAllErrors();

  if (wizardSteps.length > 0) {
    let firstInvalidStep = null;
    for (let i = 0; i < wizardSteps.length; i++) {
      if (!validateStepFields(i) && firstInvalidStep === null) firstInvalidStep = i;
    }
    if (firstInvalidStep !== null) {
      if (formMeta?.layout_mode === 'steps' && wizardSteps.length > 1) {
        const dir = firstInvalidStep < currentStepIndex ? -1 : 1;
        currentStepIndex = firstInvalidStep;
        updateWizardUI(dir);
      }
      showErrorBanner('Před odesláním přihlášky prosím doplňte povinná pole ve zvýrazněné fázi.');
      if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' });
      return;
    }
  }

  const form = document.getElementById('participantForm');
  const payload = {
    form_id: formMeta.id,
    slug: formMeta.slug,
    website: form.elements.website?.value || '',
    gdpr_consent: !!document.getElementById('gdpr_consent')?.checked,
    accommodation_house: form.elements.accommodation_house?.value || '',
    accommodation_bed: form.elements.accommodation_bed?.value || '',
    accommodation: form.elements.accommodation?.checked ? 'Ano' : 'Ne',
  };

  for (const f of formMeta.fields || []) {
    const el = form.elements[f.key];
    if (!el) continue;
    payload[f.key] = f.type === 'bool' ? (el.checked ? 'Ano' : 'Ne') : String(el.value ?? '').trim();
  }

  const btnSingle = document.getElementById('submitBtnSingle');
  const btnSteps = document.getElementById('submitBtnSteps');
  if (btnSingle) { btnSingle.disabled = true; btnSingle.textContent = 'Odesílám přihlášku…'; }
  if (btnSteps) { btnSteps.disabled = true; btnSteps.textContent = 'Odesílám přihlášku…'; }

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await res.json();

    if (res.status === 409) {
      showErrorBanner(result.error || 'Vybrané lůžko bylo právě obsazeno. Vyberte si prosím jiné volné lůžko.');
      await loadAccommodationData(formMeta.slug, escapeHtml);
      const accStepIdx = wizardSteps.findIndex((s) => s.isAccommodation);
      if (accStepIdx >= 0) {
        const dir = accStepIdx < currentStepIndex ? -1 : 1;
        currentStepIndex = accStepIdx;
        updateWizardUI(dir);
      }
      return;
    }

    if (!res.ok) {
      if (result.errors) {
        let firstErrorStep = null;
        for (const [k, msg] of Object.entries(result.errors)) {
          setFieldError(k, msg);
          if (firstErrorStep === null && formMeta.layout_mode === 'steps') {
            const idx = wizardSteps.findIndex((s) => s.fields.some((f) => f.key === k) || (k.startsWith('accommodation') && s.isAccommodation));
            if (idx >= 0) firstErrorStep = idx;
          }
        }
        if (firstErrorStep !== null && firstErrorStep !== currentStepIndex) {
          const dir = firstErrorStep < currentStepIndex ? -1 : 1;
          currentStepIndex = firstErrorStep;
          updateWizardUI(dir);
        }
        showErrorBanner('Zkontrolujte prosím zvýrazněná pole ve formuláři.');
      } else {
        showErrorBanner(result.error || 'Odeslání přihlášky se nezdařilo.');
      }
      return;
    }

    renderSuccessConfirmation(result.id, payload);
  } catch {
    showErrorBanner('Nepodařilo se odeslat přihlášku. Zkontrolujte prosím připojení k internetu.');
  } finally {
    if (btnSingle) { btnSingle.disabled = false; btnSingle.textContent = 'Odeslat přihlášku'; }
    if (btnSteps) { btnSteps.disabled = false; btnSteps.textContent = 'Odeslat přihlášku'; }
  }
}

function renderSuccessConfirmation(regId, payload) {
  document.getElementById('activeFormView').style.display = 'none';
  const successCard = document.getElementById('successCard');
  successCard.style.display = 'block';

  const summaryBox = document.getElementById('regSummaryBox');
  const summaryRows = [
    { label: 'Akce', val: formMeta.title },
    { label: 'Evidenční číslo přihlášky', val: `#${regId}` },
  ];

  if (payload.first_name || payload.last_name) {
    summaryRows.push({ label: 'Jméno a příjmení', val: `${payload.first_name || ''} ${payload.last_name || ''}`.trim() });
  }
  if (payload.email) summaryRows.push({ label: 'E-mail', val: payload.email });
  if (payload.accommodation_house) summaryRows.push({ label: 'Ubytování', val: `${payload.accommodation_house} (${payload.accommodation_bed || ''})` });
  if (payload.total_price) summaryRows.push({ label: 'Předběžná částka', val: payload.total_price });

  summaryBox.innerHTML = summaryRows.map((r) => `<div class="reg-summary-row"><span class="reg-summary-label">${escapeHtml(r.label)}</span><span class="reg-summary-val">${escapeHtml(r.val)}</span></div>`).join('');

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * Resets the form state so the user can submit another registration.
 */
export function resetForAnotherRegistration() {
  closeAllLiquidPopovers();
  const form = document.getElementById('participantForm');
  if (form) { form.reset(); syncLiquidControls(form); }
  updateConditionalFields();
  clearSelectedBed();
  clearAllErrors();
  document.getElementById('successCard').style.display = 'none';
  document.getElementById('activeFormView').style.display = 'block';
  if (formMeta?.layout_mode === 'steps') {
    currentStepIndex = 0;
    updateWizardUI(-1);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  applyParticipantTheme(getSavedTheme());
  Object.assign(window, { changeWizardStep, jumpToWizardStep, onSubmitParticipantForm, resetForAnotherRegistration, selectHouse, selectBed, clearSelectedBed, toggleParticipantTheme });
  window.addEventListener('DOMContentLoaded', initParticipantForm);
}
