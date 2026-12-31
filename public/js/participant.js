// ==========================================================================
//  Participant Registration Form Client Logic (/f/:slug)
//  Airy Liquid Glass UI – ES6 Module
// ==========================================================================

import { loadAccommodationData, hasSharedRoom, setServerToday, resetAccommodation, updateLivePriceTally, accChoiceKey, isPlaceUnavailable, describeUnavailablePlace, revalidateSelectedBedForGender, isAccommodationEmpty, participantAccState } from './participant/accommodation-picker.js';
import { enhanceMealPicker } from './participant/meal-picker.js';
import { updateConditionalFields, isFieldInDiscountRule, readSubmission } from './participant/form-rules-ui.js';
import { enhanceLiquidControls, closeAllLiquidPopovers, getLiquidControlError } from './participant/liquid-controls.js';
import { enhanceWorkshopCards, syncWorkshopCards } from './participant/workshop-cards.js';
import { refreshSelectOptions } from './participant/catalog-options.js';
import {
  escapeHtml,
  applyParticipantTheme,
  toggleParticipantTheme,
  getSavedTheme,
  getSlugFromLocation,
  renderFieldControl,
  renderWizardStepView,
  centerActiveStep,
  applyWizardLayoutMode,
  clearAllErrors,
  clearSingleFieldError,
  setFieldError,
  focusFormStart,
  showErrorBanner,
  showFormState,
  hideErrorBanner,
  revealErrorBanner,
  isFieldErrorVisible,
  isFieldMarked,
  renderSuccessConfirmation
} from './participant/wizard-ui.js';

export { escapeHtml, toggleParticipantTheme };

let formMeta = null;
let wizardSteps = [];
let currentStepIndex = 0;
let isAnotherRegistration = false; // the previous one was sent from this page and is saved
const OFFER_TIMEOUT_MS = 15000;
const INTERNAL_HIDDEN_KEYS = new Set(['total_price', 'payment_status', 'variable_symbol', 'referral']);
const PRICE_FIELDS = ['tshirt_wanted', 'team_role', 'hall_donation', 'ticket_type', 'meals'];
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
  const saved = isAnotherRegistration ? 'Předchozí přihláška je uložená. ' : '';
  const showClosed = (title, text, canRetry) => showFormState('closed', { title, text: saved + text, canRetry });
  showFormState('loading');

  try {
    const res = await fetch(`/api/forms/${encodeURIComponent(slug)}?_t=${Date.now()}`);
    if (res.status === 404) {
      showClosed('Formulář nenalezen', 'Zkontrolujte odkaz od organizátorů.');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    formMeta = await res.json();
    document.title = `${formMeta.title} – Přihláška`;

    if (!formMeta.is_active) {
      showClosed(`${formMeta.title} – Uzavřeno`, formMeta.description || 'Přihlašování je uzavřeno.');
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
    participantAccState.bedOffered = (formMeta.fields || []).some((f) => f.key === 'accommodation_bed');
    participantAccState.requiredKeys = new Set((formMeta.fields || []).filter((f) => f.required).map((f) => f.key));
    setServerToday(formMeta.today);
    renderFormFields(formMeta.fields || []);
    setupLayoutMode(formMeta.layout_mode || 'steps');

    showFormState('form');
    centerActiveStep(); // a bar redrawn while hidden has no size and keeps its old offset

    await loadAccommodationData(slug, escapeHtml);
    if (isAccommodationEmpty()) clearSingleFieldError(accChoiceKey());
    updateLivePriceTally();
  } catch {
    showClosed('Chyba načítání formuláře', 'Formulář se nepodařilo načíst. Zkuste to prosím znovu.', true);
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
          <div class="field-error-msg" id="err-${accChoiceKey()}"></div>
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
  // The same listener is registered only once, rendering the form again for another registration does not add more.
  form.addEventListener('input', onFormInput);
  form.addEventListener('change', onFormChange);
  enhanceMealPicker(form, formMeta?.pricing?.priceList?.mealPlan, escapeHtml);
  if (formMeta.today) form.elements.birth_date?.setAttribute?.('max', formMeta.today);
  enhanceLiquidControls(form);
  updateConditionalFields(formMeta);
  enhanceWorkshopCards(form, mainFields);
  updateLivePriceTally();
}

function onFormInput(e) {
  const name = e.target?.name;
  if (!name) return;
  clearSingleFieldError(name);
  if (isFieldInDiscountRule(formMeta?.rules, name)) {
    updateConditionalFields(formMeta);
    updateLivePriceTally();
  } else if (PRICE_FIELDS.includes(name)) updateLivePriceTally();
}

function onFormChange(e) {
  const name = e.target?.name;
  if (name) updateConditionalFields(formMeta);
  if (name === 'gender') revalidateSelectedBedForGender();
  syncWorkshopCards(document.getElementById('participantForm'), formMeta?.fields || []);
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

/** Has the bed picker nothing to choose from: the edition has no house (#457), or the rules lock a place that cannot be had (#385)? */
const isNothingToChoose = () => isAccommodationEmpty() || isPlaceUnavailable();

const isPlaceChosen = () => !!document.getElementById(`f_${accChoiceKey()}`)?.value;

/** Must the visitor pick a bed (or just a house)? Not when a rule hides the picker or there is nothing to choose from. */
function isBedChoiceRequired() {
  return !isNothingToChoose() && !document.getElementById('accommodationPickerRoot')?.closest?.('.lg-rule-hidden');
}

/** Fields the visitor cannot fill in: missing, hidden, or set by the bed picker. Any choice there answers the interest, "no accommodation" too (#387). */
function isFieldSkipped(key, el) {
  return !el || !!el.closest?.('.lg-rule-hidden') || (BED_PICKER_KEYS.has(key) && isNothingToChoose()) || (key === 'accommodation' && isPlaceChosen());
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
  if (step.isAccommodation && isBedChoiceRequired() && !isPlaceChosen()) return false;

  let hasReq = !!step.isAccommodation;
  let hasAny = false;
  for (const f of step.fields || []) {
    const el = form.elements?.[f.key];
    if (isFieldSkipped(f.key, el)) continue;
    if (getLiquidControlError(el)) return false;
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
    const key = accChoiceKey();
    if (!isPlaceChosen()) {
      setFieldError(key, participantAccState.bedOffered
        ? `Vyberte si prosím ${hasSharedRoom() ? 'lůžko nebo místo ve společné místnosti,' : 'konkrétní lůžko'} nebo zvolte možnost Vlastní / Bez ubytování.`
        : 'Vyberte si prosím ubytovací objekt.');
      valid = false;
    }
  }

  for (const f of step.fields) {
    const el = form.elements[f.key];
    if (isFieldSkipped(f.key, el)) continue;
    const typedError = getLiquidControlError(el);
    if (typedError) {
      setFieldError(f.key, typedError);
      valid = false;
    } else if (!f.required) continue;
    else if (f.type === 'bool') {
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

/** Step layout: shows the given step, or just redraws the present one. The single page keeps all its sections visible. */
function goToStep(stepIndex = currentStepIndex) {
  if (formMeta?.layout_mode !== 'steps' || wizardSteps.length <= 1) return;
  const direction = Math.sign(stepIndex - currentStepIndex);
  currentStepIndex = stepIndex;
  updateWizardUI(direction);
}

/** An error of one field for the banner, where the visitor does not see which field it belongs to. */
function describeFieldError(key, msg) {
  if (key === accChoiceKey() || key === 'gdpr_consent') return msg;
  const field = formMeta.fields.find((f) => f.key === key);
  return field ? `${field.label}: ${msg}` : `${msg} Formulář se mezitím změnil, obnovte prosím stránku.`;
}

/** Marks the refused fields and brings the visitor to the first of them. What cannot be read at its field goes to the banner. */
function showFieldErrors(errors) {
  closeAllLiquidPopovers();
  const keys = Object.keys(errors);
  const visible = keys.filter(isFieldErrorVisible);
  visible.forEach((k) => setFieldError(k, errors[k]));
  const described = (keys.length === 1 ? keys : keys.filter((k) => !visible.includes(k))).map((k) => describeFieldError(k, errors[k]));
  const rest = visible.length < keys.length && visible.length ? described.join(' ') : ''; // stays after the marked fields are corrected
  if (visible.length && keys.length > 1) described.unshift('Zkontrolujte prosím zvýrazněná pole ve formuláři.');
  showErrorBanner(described.join(' '), rest);
  const firstStep = wizardSteps.findIndex((s) => visible.some((k) => (BED_PICKER_KEYS.has(k) ? s.isAccommodation : s.fields.some((f) => f.key === k))));
  goToStep(firstStep >= 0 ? firstStep : undefined);
  revealErrorBanner();
}

/** Loads the present offer of beds and catalog options; answers that are no longer offered are cleared and marked. */
async function refreshOffer(errors) {
  const accKey = accChoiceKey();
  const signal = AbortSignal.timeout?.(OFFER_TIMEOUT_MS); // the form cannot be sent meanwhile
  const [isPlaceDropped, fresh] = await Promise.all([
    loadAccommodationData(formMeta.slug, escapeHtml, { isRefused: accKey in errors, signal }),
    fetch(`/api/forms/${encodeURIComponent(formMeta.slug)}?_t=${Date.now()}`, { signal }).then((res) => (res.ok ? res.json() : null)).catch(() => null),
  ]);
  const form = document.getElementById('participantForm');
  const lost = refreshSelectOptions(form, formMeta.fields, fresh?.fields || [], escapeHtml);
  updateConditionalFields(formMeta);
  syncWorkshopCards(form, formMeta.fields);
  updateLivePriceTally();

  // A field corrected while the offer was loading does not get its old error back.
  const lasting = Object.fromEntries(Object.entries(errors).filter(([k]) => isFieldMarked(k) || !isFieldErrorVisible(k)));
  const added = Object.fromEntries(lost.map((k) => [k, 'Vybraná možnost už není v nabídce. Vyberte si prosím jinou.']));
  if (isPlaceDropped) added[accKey] = 'Vybrané ubytování už není v nabídce. Vyberte si prosím jiné.';
  for (const k of Object.keys(added)) if (k in lasting || !isFieldErrorVisible(k)) delete added[k];
  if (isPlaceUnavailable() && (accKey in errors || accKey in added)) added[accKey] = describeUnavailablePlace(errors[accKey]);
  if (Object.keys(added).length) showFieldErrors({ ...lasting, ...added });
  else goToStep();
}

/** Shows why the server refused the registration; the answers that are still valid stay in the form (#384, #484). */
async function handleRefusal(status, { error, errors: fieldErrors }) {
  const errors = {};
  for (const [k, msg] of Object.entries(fieldErrors || {})) errors[BED_PICKER_KEYS.has(k) ? accChoiceKey() : k] ??= msg;
  if (status === 409 && !Object.keys(errors).length) errors[accChoiceKey()] = error || 'Vybrané lůžko bylo právě obsazeno. Vyberte si prosím jiné volné lůžko.';
  if (Object.keys(errors).length) {
    showFieldErrors(errors);
    await refreshOffer(errors);
    return;
  }
  showErrorBanner(status < 500 && error ? error : 'Odeslání přihlášky se nezdařilo. Zkuste to prosím znovu.');
  revealErrorBanner();
}

/**
 * Handles participant form submission; a refusal is shown by handleRefusal().
 * @param {SubmitEvent} e
 * @returns {Promise<void>}
 */
export async function onSubmitParticipantForm(e) {
  e.preventDefault();
  const btnSingle = document.getElementById('submitBtnSingle');
  const btnSteps = document.getElementById('submitBtnSteps');
  if (btnSingle?.disabled) return; // the previous submission is still on its way (double click)
  clearAllErrors();

  if (wizardSteps.length > 0) {
    let firstInvalidStep = null;
    for (let i = 0; i < wizardSteps.length; i++) {
      if (!validateStepFields(i) && firstInvalidStep === null) firstInvalidStep = i;
    }
    if (firstInvalidStep !== null) {
      goToStep(firstInvalidStep);
      showErrorBanner('Před odesláním přihlášky prosím doplňte povinná pole a opravte zvýrazněné chyby.');
      revealErrorBanner();
      return;
    }
  }

  const form = document.getElementById('participantForm');
  const { answers, stored } = readSubmission(form, formMeta);
  const payload = {
    form_id: formMeta.id,
    slug: formMeta.slug,
    website: form.elements.website?.value || '',
    gdpr_consent: !!document.getElementById('gdpr_consent')?.checked,
    ...answers,
  };

  if (btnSingle) { btnSingle.disabled = true; btnSingle.textContent = 'Odesílám přihlášku…'; }
  if (btnSteps) { btnSteps.disabled = true; btnSteps.textContent = 'Odesílám přihlášku…'; }

  try {
    const res = await fetch('/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await res.json().catch((err) => { if (res.ok) throw err; return {}; });
    if (!res.ok) {
      await handleRefusal(res.status, result);
      return;
    }

    renderSuccessConfirmation({ regId: result.id, payload: { ...stored, total_price: result.totalPrice }, formTitle: formMeta.title });
  } catch {
    showErrorBanner('Nepodařilo se odeslat přihlášku. Zkontrolujte prosím připojení k internetu.');
    revealErrorBanner();
  } finally {
    if (btnSingle) { btnSingle.disabled = false; btnSingle.textContent = 'Odeslat přihlášku'; }
    if (btnSteps) { btnSteps.disabled = false; btnSteps.textContent = 'Odeslat přihlášku'; }
  }
}

/**
 * Starts another registration: wipes everything of the previous one and loads the form anew, as if the page was just opened (#383).
 * @returns {Promise<void>}
 */
export async function resetForAnotherRegistration() {
  if (document.getElementById('loadingCard').style.display !== 'none') return; // the form is already being loaded (double click)
  closeAllLiquidPopovers();
  document.getElementById('participantForm').reset();
  clearAllErrors();
  document.getElementById('successCard').style.display = 'none';
  showFormState('loading');
  for (const id of ['regSummaryBox', 'sectionsContainer', 'extraConsentsContainer']) document.getElementById(id).innerHTML = '';
  resetAccommodation();
  currentStepIndex = 0;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  isAnotherRegistration = true;
  await initParticipantForm();
  focusFormStart(); // the pressed button is gone
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  applyParticipantTheme(getSavedTheme());
  Object.assign(window, { initParticipantForm, changeWizardStep, jumpToWizardStep, onSubmitParticipantForm, resetForAnotherRegistration, toggleParticipantTheme });
  window.addEventListener('DOMContentLoaded', initParticipantForm);
  window.addEventListener('resize', centerActiveStep);
}
