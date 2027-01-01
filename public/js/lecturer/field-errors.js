// ==========================================================================
//  Lecturer Portal – field errors: validation, banner, language, card removal
// ==========================================================================

import { t, retranslate } from './i18n.js';
import { loc, validateFieldValue } from './schema-fields.js';
import { portalState, fieldsOf, shownLecturerFields, fieldErrKey, byId } from './state.js';

/** `lecturer.<key>` / `ws.<i>.<key>` → its field, card index and values. */
export function parseErrKey(errKey) {
  const isLecturer = errKey.startsWith('lecturer.');
  const parts = errKey.split('.');
  const wsIndex = isLecturer ? null : Number(parts[1]);
  const key = parts.slice(isLecturer ? 1 : 2).join('.');
  const field = fieldsOf(isLecturer ? 'lecturer' : 'workshop').find((f) => f.key === key);
  return { wsIndex, key, field, values: isLecturer ? portalState.lecturer : portalState.workshops[wsIndex]?.values };
}

/** Client-side error of the current value ('' = valid as far as the browser can tell). */
function currentFieldError(errKey) {
  const { wsIndex, key, field, values } = parseErrKey(errKey);
  if (!field || !values) return '';
  return wsIndex !== null && key === 'name' ? workshopNameError(wsIndex, field) : validateFieldValue(field, values[key], portalState.lang);
}

/** Texts of the errors on screen follow the switched language; free text from the server stays. */
export function relocalizeErrors(prevLang) {
  const { lang, fieldErrors } = portalState;
  for (const key of ['lookupError', 'recoveryError', 'formError']) portalState[key] = retranslate(portalState[key], prevLang, lang);
  for (const [k, msg] of Object.entries(fieldErrors)) {
    const translated = retranslate(msg, prevLang, lang);
    fieldErrors[k] = translated !== msg ? translated : currentFieldError(k) || msg;
  }
  if (Object.keys(fieldErrors).length) syncErrorBanner();
}

/** Errors of a removed card disappear and those of the following cards move with them (#392). */
export function dropWorkshopErrors(index) {
  const entries = Object.entries(portalState.fieldErrors);
  if (!entries.length) return;
  portalState.fieldErrors = Object.fromEntries(entries.flatMap(([k, msg]) => {
    const { wsIndex, key } = parseErrKey(k);
    if (wsIndex === null || wsIndex < index) return [[k, msg]];
    return wsIndex === index ? [] : [[fieldErrKey(wsIndex - 1, key), msg]];
  }));
  for (const k of Object.keys(portalState.fieldErrors)) { // a duplicate title may have been resolved by the removal
    if (portalState.fieldErrors[k] === t(portalState.lang, 'errWorkshopNameDuplicate') && !currentFieldError(k)) delete portalState.fieldErrors[k];
  }
  syncErrorBanner();
}

/** Sets or clears the error of a file field together with the banner. */
export function setFileError(errKey, msg) {
  if (!msg && !(errKey in portalState.fieldErrors)) return;
  if (msg) portalState.fieldErrors[errKey] = msg; else delete portalState.fieldErrors[errKey];
  syncErrorBanner();
}

function fieldErrorLabel(errKey) {
  const lang = portalState.lang, { wsIndex, key, field } = parseErrKey(errKey);
  const label = field ? loc(field.label, lang) : key;
  return wsIndex === null ? label : `${t(lang, 'wsTitlePrefix')} #${wsIndex + 1}: ${label}`;
}

/** Rebuilds the banner above the form from the current field errors. */
export function syncErrorBanner() {
  const keys = Object.keys(portalState.fieldErrors);
  portalState.formError = keys.length ? t(portalState.lang, 'errFixFields', { fields: keys.map(fieldErrorLabel).join(', ') }) : '';
  const banner = byId('lecErrorBanner');
  if (banner) { banner.textContent = portalState.formError; banner.className = portalState.formError ? 'alert-banner error' : 'alert-banner'; }
}

/** Validates every shown field; fills `fieldErrors` and the banner. @returns {boolean} */
export function validatePortalForm() {
  const lang = portalState.lang, errors = {}, seenNames = new Set();
  const check = (values, wsIndex, fields) => {
    for (const f of fields) {
      const msg = validateFieldValue(f, values[f.key], lang);
      if (msg) errors[fieldErrKey(wsIndex, f.key)] = msg;
    }
  };
  check(portalState.lecturer, null, shownLecturerFields());
  portalState.workshops.forEach((ws, i) => {
    check(ws.values, i, fieldsOf('workshop'));
    const cleanName = String(ws.values.name || '').trim().toLowerCase();
    if (!cleanName || errors[`ws.${i}.name`]) return;
    if (seenNames.has(cleanName)) errors[`ws.${i}.name`] = t(lang, 'errWorkshopNameDuplicate');
    seenNames.add(cleanName);
  });
  portalState.fieldErrors = errors;
  syncErrorBanner();
  return Object.keys(errors).length === 0;
}

/** Sets or clears one field error in the state and in place in the DOM. */
export function applyFieldErrorDom(errKey, msg, { target = null, domId = '' } = {}) {
  if (msg) portalState.fieldErrors[errKey] = msg;
  else delete portalState.fieldErrors[errKey];
  const errEl = byId(`err-${errKey}`);
  if (errEl) { errEl.textContent = msg; errEl.classList?.toggle('visible', Boolean(msg)); }
  const hasErr = Boolean(msg);
  target?.closest?.('.field-item')?.querySelectorAll?.('.field-input, .field-select, .field-textarea, .lec-radio-row, .lec-choice-grid, .lec-cap, .lec-slots-grid, .lec-equip-checks, .meal-picker, .lec-upload-box')
    .forEach((node) => node.classList?.toggle('has-error', hasErr));
  target?.classList?.toggle?.('has-error', hasErr);
  byId(domId)?.classList?.toggle?.('has-error', hasErr);
}

/** Error of a workshop title, duplicates included. */
export function workshopNameError(wsIndex, nameField) {
  const lang = portalState.lang;
  const val = portalState.workshops[wsIndex]?.values?.name;
  const baseMsg = validateFieldValue(nameField, val, lang);
  if (baseMsg) return baseMsg;
  const clean = String(val || '').trim().toLowerCase();
  const isDup = clean && portalState.workshops.some((ws, idx) => idx !== wsIndex && String(ws.values.name || '').trim().toLowerCase() === clean);
  return isDup ? t(lang, 'errWorkshopNameDuplicate') : '';
}
