// ==========================================================================
//  Participant Registration Form UI Helpers (/f/:slug)
//  Theme, DOM Control Rendering, Wizard View & Error/Confirmation States
// ==========================================================================

import { SELECT_PLACEHOLDER, selectOptionsHtml } from './catalog-options.js';
import { syncLiquidControlError } from './liquid-controls.js';
import { repositionPopover } from './liquid-shared.js';
import { updateLivePriceTally } from './accommodation-picker.js';

const THEME_STORAGE_KEY = 'mc_public_theme';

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
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
    btn.textContent = isDark ? '☀️' : '🌙';
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('title', isDark ? 'Světlý režim' : 'Tmavý režim');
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

/**
 * Reads the persisted theme preference ('light' or 'dark').
 * @returns {'light'|'dark'}
 */
export function getSavedTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/**
 * Extracts the registration form slug from the current browser URL.
 * @returns {string}
 */
export function getSlugFromLocation() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if ((parts[0] === 'f' || parts[0] === 'r') && parts[1]) {
    try { return decodeURIComponent(parts[1]); } catch { return parts[1]; } // a broken link ends as an unknown form
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('form') || 'hlavni-2026';
}

/**
 * Shows one of the page states: loading, the open form, or the card saying why there is no form.
 * @param {'loading'|'form'|'closed'} state
 * @param {{ title?: string, text?: string, canRetry?: boolean }} [card] content of the `closed` card
 */
export function showFormState(state, { title = '', text = '', canRetry = false } = {}) {
  for (const [id, owner] of [['loadingCard', 'loading'], ['activeFormView', 'form'], ['closedCard', 'closed']]) {
    document.getElementById(id).style.display = state === owner ? 'block' : 'none';
  }
  if (state !== 'closed') return;
  document.getElementById('closedTitle').textContent = title;
  document.getElementById('closedText').textContent = text;
  document.getElementById('closedRetryBtn').style.display = canRetry ? '' : 'none';
}

/** Moves the keyboard focus to the title of what the page shows now, the form or the closed card (#387). */
export function focusFormStart() {
  const isFormShown = document.getElementById('activeFormView').style.display !== 'none';
  const title = document.getElementById(isFormShown ? 'eventTitle' : 'closedTitle');
  title.setAttribute?.('tabindex', '-1');
  title.focus?.({ preventScroll: true });
}

/**
 * Renders a single field control block (checkbox, select, textarea, or input) with XSS escaping.
 * @param {object} f
 * @returns {string}
 */
export function renderFieldControl(f) {
  const reqStar = f.required ? '<span class="required-star">*</span>' : '';
  const isFullWidth = f.type === 'textarea' || f.type === 'bool' || f.key === 'street';
  const k = escapeHtml(f.key);

  if (f.type === 'bool') {
    const text = escapeHtml(f.formLabel || f.label);
    return `<div class="field-item full-width" data-field-key="${k}"><label class="checkbox-card" for="f_${k}"><input type="checkbox" id="f_${k}" name="${k}" ${f.required ? 'required' : ''}><span class="checkbox-card-text">${text}${reqStar}</span></label><div class="field-error-msg" id="err-${k}"></div></div>`;
  }

  let controlHtml = '';
  if (f.type === 'select') {
    const opts = selectOptionsHtml(f, escapeHtml);
    controlHtml = `<select class="field-select" id="f_${k}" name="${k}" ${f.required ? 'required' : ''}>${SELECT_PLACEHOLDER}${opts}</select>`;
  } else if (f.type === 'textarea') {
    controlHtml = `<textarea class="field-textarea" id="f_${k}" name="${k}" ${f.max ? `maxlength="${f.max}"` : ''} ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}"></textarea>`;
  } else {
    const inputType = f.type === 'email' ? 'email' : f.type === 'tel' ? 'tel' : f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text';
    controlHtml = `<input class="field-input" id="f_${k}" name="${k}" type="${inputType}" ${f.max ? `maxlength="${f.max}"` : ''} ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}">`;
  }

  return `<div class="field-item ${isFullWidth ? 'full-width' : ''}" data-field-key="${k}"><label class="field-label" for="f_${k}">${escapeHtml(f.label)}${reqStar}</label>${controlHtml}<div class="field-error-msg" id="err-${k}"></div></div>`;
}

/**
 * Scrolls the step bar sideways so that the active step is in its middle. Unlike scrollIntoView() it never moves the page.
 */
export function centerActiveStep() {
  const bar = document.getElementById('stepsProgressBar');
  const pill = bar?.querySelector?.('.step-indicator.active')?.getBoundingClientRect?.();
  const box = pill && bar.getBoundingClientRect();
  if (box) bar.scrollLeft += pill.left + pill.width / 2 - box.left - box.width / 2;
}

/**
 * Updates wizard progress bar, visible section, navigation buttons, and finance tally.
 * @param {{ wizardSteps?: Array, currentStepIndex?: number, direction?: number, isStepComplete?: Function }} [opts={}]
 */
export function renderWizardStepView({ wizardSteps = [], currentStepIndex = 0, direction = 0, isStepComplete } = {}) {
  const progressBar = document.getElementById('stepsProgressBar');
  const hadFocus = !!document.activeElement && !!progressBar.contains?.(document.activeElement);
  progressBar.innerHTML = wizardSteps.map((s, idx) => {
    const isCompleted = idx !== currentStepIndex && typeof isStepComplete === 'function' && isStepComplete(idx);
    const stateClass = idx === currentStepIndex ? 'active' : isCompleted ? 'completed' : '';
    const numContent = isCompleted ? '✓' : idx + 1;
    return `<button type="button" class="step-indicator ${stateClass}"${idx === currentStepIndex ? ' aria-current="step"' : ''} onclick="jumpToWizardStep(${idx})"><span class="step-num">${numContent}</span><span>${escapeHtml(s.title)}</span></button>`;
  }).join('');
  if (hadFocus) progressBar.querySelector('.step-indicator.active')?.focus?.({ preventScroll: true }); // the redraw replaced the pressed button
  centerActiveStep();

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

/**
 * Applies either multi-step wizard mode or single-page layout mode to the form DOM.
 * @param {{ mode?: string, wizardSteps?: Array, onInitSteps?: Function }} [opts={}]
 */
export function applyWizardLayoutMode({ mode, wizardSteps = [], onInitSteps } = {}) {
  const progressBar = document.getElementById('stepsProgressBar');
  const singleFooter = document.getElementById('singlePageFooter');
  const stepsFooter = document.getElementById('stepsFooter');

  if (mode === 'steps' && wizardSteps.length > 1) {
    progressBar.style.display = 'flex';
    singleFooter.style.display = 'none';
    stepsFooter.style.display = 'flex';
    if (typeof onInitSteps === 'function') onInitSteps();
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
 * Clears all inline field errors and hides the top alert banner.
 */
export function clearAllErrors() {
  hideErrorBanner();
  document.querySelectorAll('.field-error-msg').forEach((el) => { el.textContent = ''; el.classList.remove('visible'); });
  document.querySelectorAll('.has-error').forEach((el) => { el.classList.remove('has-error'); syncLiquidControlError(el, false); });
}

/**
 * Clears the validation error message and styling for a single field key. The last corrected error takes the banner along,
 * only errors without a visible field stay there.
 * @param {string} key
 */
export function clearSingleFieldError(key) {
  const errEl = document.getElementById(`err-${key}`);
  const hadError = !!errEl?.classList.contains('visible');
  if (errEl) { errEl.textContent = ''; errEl.classList.remove('visible'); }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) { inputEl.classList.remove('has-error'); syncLiquidControlError(inputEl, false); }
  if (hadError) repositionPopover();
  if (!hadError || document.querySelector('.field-error-msg.visible')) return;
  if (bannerRest) showErrorBanner(bannerRest);
  else hideErrorBanner();
}

/**
 * Displays a Czech validation error message on a specific field key.
 * @param {string} key
 * @param {string} msg
 */
export function setFieldError(key, msg) {
  const errEl = document.getElementById(`err-${key}`);
  if (errEl) { errEl.textContent = msg; errEl.classList.add('visible'); }
  const inputEl = document.getElementById(`f_${key}`) || document.getElementById(key);
  if (inputEl) { inputEl.classList.add('has-error'); syncLiquidControlError(inputEl, true); }
  repositionPopover();
}

/**
 * Can the visitor read an error at this field? Not when the form does not have it or a rule hides it.
 * @param {string} key
 * @returns {boolean}
 */
export function isFieldErrorVisible(key) {
  const errEl = document.getElementById(`err-${key}`);
  return !!errEl && !errEl.closest?.('.lg-rule-hidden');
}

/**
 * Is the field marked with an error now?
 * @param {string} key
 * @returns {boolean}
 */
export function isFieldMarked(key) {
  return !!document.getElementById(`err-${key}`)?.classList.contains('visible');
}

let bannerRest = '';

/**
 * Shows the top non-blocking Czech error banner.
 * @param {string} msg
 * @param {string} [rest] the part that stays when all marked fields are corrected
 */
export function showErrorBanner(msg, rest = '') {
  bannerRest = rest;
  const banner = document.getElementById('errorBanner');
  banner.textContent = msg;
  banner.className = 'alert-banner error';
}

/**
 * Brings the visitor to the shown error banner: the window scrolls there and the keyboard focus moves along (#384).
 */
export function revealErrorBanner() {
  const banner = document.getElementById('errorBanner');
  banner.setAttribute?.('tabindex', '-1');
  banner.focus?.({ preventScroll: true });
  const top = (banner.getBoundingClientRect?.().top ?? 0) + (window.scrollY || 0) - 16;
  window.scrollTo?.({ top: Math.max(0, top), behavior: 'smooth' });
}

/**
 * Hides and clears the top alert banner.
 */
export function hideErrorBanner() {
  bannerRest = '';
  const banner = document.getElementById('errorBanner');
  banner.textContent = '';
  banner.className = 'alert-banner';
}

/**
 * Switches from the active form view to the registration confirmation summary card.
 * @param {{ regId?: number|string, payload?: object, formTitle?: string }} [opts={}]
 */
export function renderSuccessConfirmation({ regId, payload = {}, formTitle = '' } = {}) {
  document.getElementById('activeFormView').style.display = 'none';
  const successCard = document.getElementById('successCard');
  successCard.style.display = 'block';

  const summaryBox = document.getElementById('regSummaryBox');
  const summaryRows = [
    { label: 'Akce', val: formTitle },
    { label: 'Evidenční číslo přihlášky', val: `#${regId}` },
  ];

  if (payload.first_name || payload.last_name) {
    summaryRows.push({ label: 'Jméno a příjmení', val: `${payload.first_name || ''} ${payload.last_name || ''}`.trim() });
  }
  if (payload.email) summaryRows.push({ label: 'E-mail', val: payload.email });
  if (payload.accommodation_house) summaryRows.push({ label: 'Ubytování', val: payload.accommodation_house + (payload.accommodation_bed ? ` (${payload.accommodation_bed})` : '') });
  const rawPrice = String(payload.total_price ?? '').trim();
  if (rawPrice) {
    summaryRows.push({ label: 'Předběžná částka', val: /kč/i.test(rawPrice) ? rawPrice : `${rawPrice} Kč` });
  }

  summaryBox.innerHTML = summaryRows.map((r) => `<div class="reg-summary-row"><span class="reg-summary-label">${escapeHtml(r.label)}</span><span class="reg-summary-val">${escapeHtml(r.val)}</span></div>`).join('');

  if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' });
}
