// ==========================================================================
//  Participant Registration Form Client Logic (/f/:slug)
//  Airy Liquid Glass UI – ES6 Module
// ==========================================================================

import { loadAccommodationData, selectHouse, selectBed, clearSelectedBed, updateLivePriceTally, revalidateSelectedBedForGender, isAccommodationEmpty, participantAccState } from './participant/accommodation-picker.js';
import { enhanceMealPicker } from './participant/meal-picker.js';
import { updateConditionalFields, isFieldInDiscountRule } from './participant/form-rules-ui.js';
import { enhanceLiquidControls, syncLiquidControls, closeAllLiquidPopovers } from './participant/liquid-controls.js';
import { enhanceWorkshopCards, syncWorkshopCards, resetWorkshopCards } from './participant/workshop-cards.js';
import {
  escapeHtml,
  applyParticipantTheme,
  toggleParticipantTheme,
  getSavedTheme,
  getSlugFromLocation,
  renderFieldControl,
  renderWizardStepView,
  applyWizardLayoutMode,
  clearAllErrors,
  clearSingleFieldError,
  setFieldError,
  showErrorBanner,
  hideErrorBanner,
  renderSuccessConfirmation
} from './participant/wizard-ui.js';

export { escapeHtml, toggleParticipantTheme };

let formMeta = null;
let wizardSteps = [];
let currentStepIndex = 0;
const INTERNAL_HIDDEN_KEYS = new Set(['total_price', 'payment_status', 'variable_symbol', 'referral']);
const BED_PICKER_KEYS = new Set(['accommodation', 'accommodation_house', 'accommodation_bed']);

const SECTION_DEFS = [
  { id: 'sec-personal', title: 'Osobní údaje', groups: ['personal', 'address', 'casd', 'event'] },
  { id: 'sec-accommodation', title: 'Ubytování', groups: ['accommodation'], isAccommodation: true },
  { id: 'sec-catering', title: 'Strava', groups: ['catering'] },
  { id: 'sec-workshops', title: 'Workshopy', groups: ['workshops', 'groups'] },
  { id: 'sec-finance', title: 'Platba & tričko', groups: ['merch', 'discounts', 'volunteer', 'finance', 'emergency', 'other'], isFinance: true },
];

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
      document.getElementById('closedTitle').textContent = 'Formulář nenalezen';
      document.getElementById('closedText').textContent = 'Zkontrolujte odkaz od organizátorů.';
      return;
    }

    formMeta = await res.json();
    document.title = `${formMeta.title} – Přihláška`;

    if (!formMeta.is_active) {
      loadingCard.style.display = 'none';
      closedCard.style.display = 'block';
      document.getElementById('closedTitle').textContent = `${formMeta.title} – Uzavřeno`;
      document.getElementById('closedText').textContent =
        formMeta.description || 'Přihlašování je uzavřeno.';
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

    participantAccState.pricing = formMeta.pricing || null;
    renderFormFields(formMeta.fields || []);
    setupLayoutMode(formMeta.layout_mode || 'steps');

    loadingCard.style.display = 'none';
    activeView.style.display = 'block';

    await loadAccommodationData(slug, escapeHtml);
    if (isAccommodationEmpty()) clearSingleFieldError('accommodation_bed');
    updateLivePriceTally();
  } catch {
    loadingCard.style.display = 'none';
    closedCard.style.display = 'block';
    document.getElementById('closedTitle').textContent = 'Chyba načítání formuláře';
    document.getElementById('closedText').textContent = 'Nepodařilo se spojit se serverem. Zkuste prosím obnovit stránku.';
  }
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
  const priceFields = ['tshirt_wanted', 'team_role', 'hall_donation', 'ticket_type', 'meals'];
  form.addEventListener('input', (e) => {
    const name = e.target?.name;
    if (!name) return;
    clearSingleFieldError(name);
    if (isFieldInDiscountRule(formMeta?.rules, name)) {
      updateConditionalFields(formMeta);
      updateLivePriceTally();
    } else if (priceFields.includes(name)) updateLivePriceTally();
  });
  form.addEventListener('change', (e) => {
    const name = e.target?.name;
    if (name) updateConditionalFields(formMeta);
    if (name === 'gender') revalidateSelectedBedForGender();
    syncWorkshopCards(form, formMeta?.fields || []);
    updateLivePriceTally();
  });
  enhanceMealPicker(form, formMeta?.pricing?.priceList?.mealPlan, escapeHtml);
  enhanceLiquidControls(form);
  updateConditionalFields(formMeta);
  enhanceWorkshopCards(form, mainFields);
  updateLivePriceTally();
}

function setupLayoutMode(mode) {
  applyWizardLayoutMode({
    mode,
    wizardSteps,
    onInitSteps: () => {
      currentStepIndex = 0;
      updateWizardUI(0);
    },
  });
}

/** Must the visitor pick a bed? Not when the picker is hidden by a rule or the edition has no house (#457). */
function isBedChoiceRequired() {
  return !isAccommodationEmpty() && !document.getElementById('accommodationPickerRoot')?.closest?.('.lg-rule-hidden');
}

/** Fields the visitor cannot fill in: missing, hidden, or set by the bed picker that has nothing to offer. */
function isFieldSkipped(key, el) {
  return !el || !!el.closest?.('.lg-field-hidden, .lg-rule-hidden') || (BED_PICKER_KEYS.has(key) && isAccommodationEmpty());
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
  if (step.isAccommodation && isBedChoiceRequired() && !document.getElementById('f_accommodation_bed')?.value) return false;

  let hasReq = !!step.isAccommodation;
  let hasAny = false;
  for (const f of step.fields || []) {
    const el = form.elements?.[f.key];
    if (isFieldSkipped(f.key, el)) continue;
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
  renderWizardStepView({ wizardSteps, currentStepIndex, direction, isStepComplete });
}

function validateStepFields(stepIndex) {
  const step = wizardSteps[stepIndex];
  if (!step) return true;
  let valid = true;
  const form = document.getElementById('participantForm');

  if (step.isAccommodation && isBedChoiceRequired()) {
    const bedVal = document.getElementById('f_accommodation_bed')?.value;
    if (!bedVal) {
      setFieldError('accommodation_bed', 'Vyberte si prosím konkrétní lůžko nebo zvolte možnost Vlastní / Bez ubytování.');
      valid = false;
    }
  }

  for (const f of step.fields) {
    if (!f.required) continue;
    const el = form.elements[f.key];
    if (isFieldSkipped(f.key, el)) continue;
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

    if (res.status === 409 && !result.errors) {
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

    const confirmedPrice = result.totalPrice !== undefined ? String(result.totalPrice) : payload.total_price;
    renderSuccessConfirmation({ regId: result.id, payload: { ...payload, total_price: confirmedPrice }, formTitle: formMeta.title });
  } catch {
    showErrorBanner('Nepodařilo se odeslat přihlášku. Zkontrolujte prosím připojení k internetu.');
  } finally {
    if (btnSingle) { btnSingle.disabled = false; btnSingle.textContent = 'Odeslat přihlášku'; }
    if (btnSteps) { btnSteps.disabled = false; btnSteps.textContent = 'Odeslat přihlášku'; }
  }
}

/**
 * Resets the form state so the user can submit another registration.
 */
export function resetForAnotherRegistration() {
  closeAllLiquidPopovers();
  const form = document.getElementById('participantForm');
  if (form) { form.reset(); syncLiquidControls(form); }
  updateConditionalFields(formMeta);
  resetWorkshopCards(form, formMeta?.fields || []);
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
