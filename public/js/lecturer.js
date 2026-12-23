// ==========================================================================
//  Lecturer Portal UI (/lektori) – Isolated Vanilla ES6 Module
// ==========================================================================

import { normalizeLang, t, countWords } from './lecturer/i18n.js';
import { escapeHtml, fieldValueFromCatalog, fieldValueToCatalog, validateFieldValue, readFieldFromDom, loc } from './lecturer/schema-fields.js';
import { emptyStayOffer, stayRedrawFocus } from './lecturer/stay-plan.js';
import { syncCapacityInput } from './lecturer/capacity-range.js';
import { clearDraft, readDraft, restoreDraft, sessionSignature } from './lecturer/draft.js';
import { computeScaledDimensions, compressImageFile } from './lecturer/image-utils.js';
import {
  portalState, resetPortalStateForTest, portalFetch, persistDraft, PHOTO_KEY, ATT_KEY, valuesFor, createEmptyLecturer, createEmptyWorkshop,
  fieldsOf, shownLecturerFields, fieldDomId, fieldErrKey, byId, isUploadingFile,
} from './lecturer/state.js';
import { uploadAttachmentFile } from './lecturer/upload.js';
import { renderCurrentView, renderFormSections, renderProfileSection, renderUploadField, renderWorkshopsSection } from './lecturer/render.js';

export { escapeHtml, computeScaledDimensions, compressImageFile, portalState, resetPortalStateForTest, portalFetch, persistDraft, uploadAttachmentFile, renderCurrentView };

const THEME_STORAGE_KEY = 'mc_public_theme';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function stripTokenFromUrl() {
  if (typeof window === 'undefined' || !window.history?.replaceState || !window.location) return;
  try { const u = new URL(window.location.href); if (u.searchParams.has('token')) { u.searchParams.delete('token'); window.history.replaceState({}, '', u.toString()); } } catch {}
}
const setPastEditionTokenError = (err) => {
  if (err?.status !== 410) return false;
  portalState.isEditMode = false; portalState.token = ''; portalState.tokenErrorIsPastEdition = true; portalState.mode = 'tokenError';
  return true;
};

/** Applies Light/Dark Liquid Glass theme using shared mc_public_theme key. @param {'light'|'dark'} theme */
export function applyLecturerTheme(theme) {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark';
  if (isDark) document.documentElement?.setAttribute?.('data-theme', 'dark');
  else document.documentElement?.removeAttribute?.('data-theme');
  try { localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light'); } catch {}
  const btn = byId('lecThemeToggleBtn');
  if (btn) {
    btn.textContent = isDark ? '☀️' : '🌙';
    btn.setAttribute?.('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute?.('title', t(portalState.lang, isDark ? 'themeLightTitle' : 'themeDarkTitle'));
  }
}

/** Toggles between light and dark theme. */
export function toggleLecturerTheme() {
  if (typeof document !== 'undefined') applyLecturerTheme(document.documentElement?.getAttribute?.('data-theme') === 'dark' ? 'light' : 'dark');
}

/** Syncs current DOM form inputs into portalState before re-render or submit. */
export function syncDomToState() {
  if (typeof document === 'undefined') return;
  const lookupInput = byId('lecLookupEmailInput');
  if (lookupInput && portalState.mode === 'lookup') portalState.email = lookupInput.value.trim();
  const read = (values, wsIndex, fields) => {
    for (const f of fields) { const v = readFieldFromDom(f, fieldDomId(wsIndex, f.key), document); if (v !== undefined) values[f.key] = v; }
  };
  read(portalState.lecturer, null, fieldsOf('lecturer'));
  portalState.workshops.forEach((ws, idx) => read(ws.values, idx, fieldsOf('workshop')));
}

function hydrateSessionPayload(data, { adoptLecturerLang = false } = {}) {
  portalState.email = data.email || portalState.email; portalState.draftBase = sessionSignature(data);
  const l = data.lecturer?.data || {}, fields = portalState.fields;
  portalState.lecturer = valuesFor(fields, 'lecturer', (f) => fieldValueFromCatalog(f, l[f.key]));
  if ('lang' in portalState.lecturer) portalState.lecturer.lang = l.lang === 'en' ? 'en' : 'cs';
  if (adoptLecturerLang && (l.lang === 'cs' || l.lang === 'en')) portalState.lang = l.lang;
  for (const att of data.attachments || []) {
    const prev = portalState.attachmentsById.get(att.id);
    portalState.attachmentsById.set(att.id, { ...att, previewDataUrl: prev?.previewDataUrl || '' });
  }
  const rows = Array.isArray(data.workshops) ? data.workshops : [];
  portalState.workshops = rows.length ? rows.map((row) => ({
    id: row.id || null, archived: Boolean(row.archived), values: valuesFor(fields, 'workshop', (f) => fieldValueFromCatalog(f, row.data?.[f.key])),
  })) : [createEmptyWorkshop(fields)];
}

let draftTimer = null;
const scheduleDraftSave = () => {
  portalState.draftDirty = true;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { syncDomToState(); persistDraft(); }, 400);
};

/** Fills the form from a stored draft; returns true when one was applied. @param {{ mode: 'new'|'edit', email?: string, base?: string }} match */
function applyStoredDraft(match) {
  const draft = readDraft(match);
  if (!draft) return false;
  Object.assign(portalState, restoreDraft(portalState.fields, draft, portalState.attachmentsById), { draftDirty: true });
  if (!portalState.workshops.length) portalState.workshops = [createEmptyWorkshop(portalState.fields)];
  return true;
}

/** Loads visible portal fields from GET /api/lecturer-portal/schema. @returns {Promise<boolean>} true when the schema is usable. */
export async function loadPortalSchema() {
  try {
    const res = await portalFetch('/api/lecturer-portal/schema');
    portalState.fields = Array.isArray(res.fields) ? res.fields : [];
    portalState.isClosed = res.isOpen === false; portalState.stayOffer = { ...emptyStayOffer(), ...(res.stayOffer || {}) };
  } catch { portalState.fields = []; portalState.isClosed = false; }
  portalState.schemaError = portalState.fields.length === 0;
  return !portalState.schemaError;
}

/** Switches active language ('cs' | 'en') while preserving form inputs. @param {'cs'|'en'} lang */
export function setLanguage(lang) {
  syncDomToState();
  portalState.lang = normalizeLang(lang);
  if (typeof document !== 'undefined') document.documentElement.lang = portalState.lang;
  if (typeof window !== 'undefined' && window.history?.replaceState && window.location) {
    try { const u = new URL(window.location.href); u.searchParams.set('lang', portalState.lang); window.history.replaceState({}, '', u.toString()); } catch {}
  }
  renderCurrentView();
}

/** Handles Step 1 email lookup form submission. @param {Event} [event] */
export async function handleLookupSubmit(event) {
  event?.preventDefault?.();
  if (portalState.isLookingUp) return;
  const lang = portalState.lang, email = (byId('lecLookupEmailInput')?.value ?? portalState.email ?? '').trim().toLowerCase(), website = byId('lecHoneypot')?.value || '';
  if (!EMAIL_RE.test(email)) { portalState.lookupError = t(lang, 'lookupInvalidEmail'); renderCurrentView(); return; }
  portalState.lookupError = ''; portalState.isLookingUp = true; renderCurrentView();
  try {
    const res = await portalFetch('/api/lecturer-portal/lookup', { method: 'POST', body: { email, lang, website } });
    portalState.email = email;
    if (res.exists) { portalState.mode = 'magicSent'; if (readDraft({ mode: 'new', email })) clearDraft(); } // registration exists: the edit link replaces the new-form draft
    else {
      portalState.isEditMode = false; portalState.token = ''; portalState.lecturer = createEmptyLecturer(portalState.fields, lang); portalState.workshops = [createEmptyWorkshop(portalState.fields)]; portalState.mode = 'form';
      applyStoredDraft({ mode: 'new', email });
    }
  } catch (err) { portalState.lookupError = err.message || t(lang, 'errGenericNetwork'); }
  finally { portalState.isLookingUp = false; renderCurrentView(); }
}

/** Handles recovery email submission on the invalid/expired token view. @param {Event} [event] */
export async function handleRecoverySubmit(event) {
  event?.preventDefault?.();
  const lang = portalState.lang, email = (byId('lecRecoveryEmailInput')?.value ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) { portalState.recoveryError = t(lang, 'lookupInvalidEmail'); renderCurrentView(); return; }
  portalState.recoveryError = '';
  try {
    const res = await portalFetch('/api/lecturer-portal/lookup', { method: 'POST', body: { email, lang } });
    portalState.email = email;
    if (res.exists) portalState.mode = 'magicSent';
    else portalState.recoveryError = t(lang, 'recoveryNotFound');
  } catch (err) { portalState.recoveryError = err.message || t(lang, 'errGenericNetwork'); }
  renderCurrentView();
}

/** Loads lecturer session via Magic-Link token. @param {string} token @param {{ adoptLecturerLang?: boolean }} [options={}] */
export async function loadSessionByToken(token, { adoptLecturerLang = false } = {}) {
  const cleanToken = String(token || '').trim();
  portalState.tokenErrorIsPastEdition = false;
  if (!cleanToken) { portalState.mode = 'tokenError'; renderCurrentView(); return; }
  try {
    const data = await portalFetch('/api/lecturer-portal/session/activate', { method: 'POST', body: { token: cleanToken } });
    portalState.isEditMode = true; portalState.token = cleanToken; hydrateSessionPayload(data, { adoptLecturerLang }); portalState.mode = 'form';
    portalState.draftDirty = false; applyStoredDraft({ mode: 'edit', email: data.email, base: portalState.draftBase });
  } catch (err) {
    if (!setPastEditionTokenError(err)) { portalState.isEditMode = false; portalState.token = ''; portalState.tokenErrorIsPastEdition = false; portalState.mode = 'tokenError'; }
  }
  renderCurrentView();
}

/** Appends a new workshop card. */
export function addWorkshopCard() { syncDomToState(); portalState.draftDirty = true; portalState.workshops.push(createEmptyWorkshop(portalState.fields)); renderFormSections(); }

/** Removes an unsaved workshop card without blocking dialog when > 1 exists. @param {number} index */
export function removeWorkshopCard(index) {
  syncDomToState();
  const ws = portalState.workshops[index];
  if (!ws || ws.id || portalState.workshops.length <= 1) return;
  portalState.workshops.splice(index, 1); renderFormSections();
}

/** Cancels or restores a workshop without blocking dialog; persists saved cards while preserving unsaved edits. @param {number} index */
export async function toggleWorkshopArchived(index) {
  syncDomToState();
  const ws = portalState.workshops[index];
  if (!ws) return;
  const nextArchived = !ws.archived;
  if (ws.id && portalState.isEditMode && portalState.token) {
    try {
      const res = await portalFetch('/api/lecturer-portal/session', { method: 'PUT', body: { token: portalState.token, lang: portalState.lang, workshops: [{ id: ws.id, archived: nextArchived }] } });
      const updated = (res.workshops || []).find((w) => w.id === ws.id);
      ws.archived = updated ? Boolean(updated.archived) : nextArchived; portalState.draftBase = sessionSignature(res);
      portalState.formError = '';
    } catch (err) { if (setPastEditionTokenError(err)) { renderCurrentView(); return; } portalState.formError = err.message || t(portalState.lang, 'errGenericNetwork'); }
  } else ws.archived = nextArchived;
  renderFormSections();
}

function fieldErrorLabel(errKey) {
  const lang = portalState.lang;
  const isLecturer = errKey.startsWith('lecturer.');
  const parts = errKey.split('.');
  const wsIndex = isLecturer ? null : Number(parts[1]);
  const key = isLecturer ? parts.slice(1).join('.') : parts.slice(2).join('.');
  const field = fieldsOf(isLecturer ? 'lecturer' : 'workshop').find((f) => f.key === key);
  const label = field ? loc(field.label, lang) : key;
  return wsIndex === null ? label : `${t(lang, 'wsTitlePrefix')} #${wsIndex + 1}: ${label}`;
}

function syncErrorBanner() {
  const keys = Object.keys(portalState.fieldErrors);
  portalState.formError = keys.length ? t(portalState.lang, 'errFixFields', { fields: keys.map(fieldErrorLabel).join(', ') }) : '';
  const banner = byId('lecErrorBanner');
  if (banner) { banner.textContent = portalState.formError; banner.className = portalState.formError ? 'alert-banner error' : 'alert-banner'; }
}

function validatePortalForm() {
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

function resolveEditedField(target) {
  if (!target) return null;
  let errKey = target.closest?.('[data-err-key]')?.getAttribute?.('data-err-key') || '';
  if (!errKey) {
    const rawId = target.id || target.name || target.getAttribute?.('data-slot-of') || target.getAttribute?.('data-meal-of') || target.getAttribute?.('data-equip-of') || '';
    const m = /^lec-(?:lecturer|ws(\d+))-([a-z0-9_]+)/.exec(rawId);
    if (!m) return null;
    errKey = m[1] === undefined ? `lecturer.${m[2]}` : `ws.${m[1]}.${m[2]}`;
  }
  const isLecturer = errKey.startsWith('lecturer.');
  const parts = errKey.split('.');
  const wsIndex = isLecturer ? null : Number(parts[1]);
  const key = isLecturer ? parts.slice(1).join('.') : parts.slice(2).join('.');
  const field = fieldsOf(isLecturer ? 'lecturer' : 'workshop').find((f) => f.key === key);
  const values = isLecturer ? portalState.lecturer : portalState.workshops[wsIndex]?.values;
  return field && values ? { errKey, field, wsIndex, values, domId: fieldDomId(wsIndex, key) } : null;
}

function applyFieldErrorDom(errKey, msg, { target = null, domId = '' } = {}) {
  if (msg) portalState.fieldErrors[errKey] = msg;
  else delete portalState.fieldErrors[errKey];
  const errEl = byId(`err-${errKey}`);
  if (errEl) { errEl.textContent = msg; errEl.classList?.toggle('visible', Boolean(msg)); }
  const hasErr = Boolean(msg);
  target?.closest?.('.field-item')?.querySelectorAll?.('.field-input, .field-select, .field-textarea, .lec-radio-row, .lec-choice-grid, .lec-cap')
    .forEach((node) => node.classList?.toggle('has-error', hasErr));
  target?.classList?.toggle?.('has-error', hasErr);
  byId(domId)?.classList?.toggle?.('has-error', hasErr);
}

function workshopNameError(wsIndex, nameField) {
  const lang = portalState.lang;
  const val = portalState.workshops[wsIndex]?.values?.name;
  const baseMsg = validateFieldValue(nameField, val, lang);
  if (baseMsg) return baseMsg;
  const clean = String(val || '').trim().toLowerCase();
  const isDup = clean && portalState.workshops.some((ws, idx) => idx !== wsIndex && String(ws.values.name || '').trim().toLowerCase() === clean);
  return isDup ? t(lang, 'errWorkshopNameDuplicate') : '';
}

function revalidateEditedField(target) {
  const resolved = resolveEditedField(target);
  if (!resolved) return;
  const { errKey, field, wsIndex, values, domId } = resolved;
  const nextVal = readFieldFromDom(field, domId, document);
  if (nextVal !== undefined) values[field.key] = nextVal;
  const max = Number(target.getAttribute?.('data-word-max'));
  const words = max ? countWords(target.value) : 0;
  if (max) {
    const counter = byId(`${target.id}-counter`);
    if (counter) { counter.textContent = t(portalState.lang, 'wsWordCounter', { count: words, max }); counter.classList.toggle('is-over-limit', words > max); }
  }
  const overWords = Boolean(max && words > max);
  const isWsName = wsIndex !== null && field.key === 'name';
  // A new title can also resolve the duplicate reported on another workshop (#390).
  const otherNameErrors = isWsName ? portalState.workshops.map((_, idx) => idx).filter((idx) => idx !== wsIndex && `ws.${idx}.name` in portalState.fieldErrors) : [];
  const recheckEdited = errKey in portalState.fieldErrors || overWords;
  if (!recheckEdited && !otherNameErrors.length) return;
  if (recheckEdited) applyFieldErrorDom(errKey, isWsName ? workshopNameError(wsIndex, field) : validateFieldValue(field, values[field.key], portalState.lang), { target, domId });
  for (const idx of otherNameErrors) applyFieldErrorDom(`ws.${idx}.name`, workshopNameError(idx, field), { domId: fieldDomId(idx, 'name') });
  syncErrorBanner();
}

const toPayload = (fields, values) => Object.fromEntries(fields.map((f) => [f.key, fieldValueToCatalog(f, values[f.key])]));

/** Validates and submits POST /submit or PUT /session, then opens confirmation summary. @param {Event} [event] */
export async function handlePortalSubmit(event) {
  event?.preventDefault?.();
  if (portalState.isSubmitting || isUploadingFile()) return; // a file still on its way would be left out
  syncDomToState();
  if (!validatePortalForm()) { renderFormSections(); if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' }); return; }
  portalState.isSubmitting = true; renderFormSections();
  const lecturerPayload = toPayload(fieldsOf('lecturer'), portalState.lecturer);
  const workshopsPayload = portalState.workshops.map((ws) => ({
    ...toPayload(fieldsOf('workshop'), ws.values),
    ...(ws.id ? { id: ws.id } : {}), ...(portalState.isEditMode ? { archived: Boolean(ws.archived) } : {}),
  }));
  // Hidden attachments field (Studio) = no share list, so an admin's sharing is kept.
  const sharedAttachmentIds = fieldsOf('workshop').some((f) => f.key === ATT_KEY)
    ? portalState.workshops.flatMap((ws) => ws.values[ATT_KEY] || []).filter((id) => portalState.attachmentsById.get(id)?.sharedWithParticipants)
    : undefined;
  // Proof that this browser uploaded the files not saved yet (#353).
  const usedAttIds = [portalState.lecturer[PHOTO_KEY], ...portalState.workshops.flatMap((ws) => ws.values[ATT_KEY] || [])];
  const claimTokens = Object.fromEntries(usedAttIds.map((id) => [id, portalState.attachmentsById.get(id)?.claimToken]).filter(([, token]) => token));
  try {
    if (portalState.isEditMode) {
      const res = await portalFetch('/api/lecturer-portal/session', { method: 'PUT', body: { token: portalState.token, lang: portalState.lang, lecturer: lecturerPayload, workshops: workshopsPayload, sharedAttachmentIds, claimTokens } });
      portalState.editUrl = ''; hydrateSessionPayload(res); portalState.emailSent = Boolean(res.emailSent);
    } else {
      const res = await portalFetch('/api/lecturer-portal/submit', { method: 'POST', body: { email: portalState.email, lang: portalState.lang, lecturer: lecturerPayload, workshops: workshopsPayload, sharedAttachmentIds, claimTokens, website: '' } });
      portalState.token = res.token || ''; portalState.editUrl = res.editUrl || ''; portalState.emailSent = Boolean(res.emailSent); portalState.isEditMode = true; hydrateSessionPayload(res);
    }
    clearDraft(); portalState.draftDirty = false;
    portalState.mode = 'success';
  } catch (err) {
    if (setPastEditionTokenError(err)) return;
    portalState.formError = err.message || t(portalState.lang, 'errGenericNetwork');
    // Server is the authority: show its per-field errors (`workshops.<i>.<key>` -> `ws.<i>.<key>`) inline.
    const serverErrors = err.payload?.errors;
    if (serverErrors && typeof serverErrors === 'object') {
      portalState.fieldErrors = Object.fromEntries(Object.entries(serverErrors).map(([k, v]) => [k.replace(/^workshops\./, 'ws.'), String(v)]));
    }
  }
  finally { portalState.isSubmitting = false; renderCurrentView(); }
}

/** Returns from the confirmation summary back to the editable form. */
export function continueEditing() { portalState.mode = 'form'; portalState.formError = ''; portalState.fieldErrors = {}; renderCurrentView(); }

function bindDomEvents() {
  for (const [id, ev, fn] of [
    ['lecLangCsBtn', 'click', () => setLanguage('cs')], ['lecLangEnBtn', 'click', () => setLanguage('en')],
    ['lecThemeToggleBtn', 'click', toggleLecturerTheme], ['lecLookupForm', 'submit', handleLookupSubmit],
    ['lecRecoveryForm', 'submit', handleRecoverySubmit], ['lecAddWorkshopBtn', 'click', addWorkshopCard],
    ['lecPortalForm', 'submit', handlePortalSubmit], ['lecContinueEditBtn', 'click', continueEditing],
    ['lecRecoveryBackBtn', 'click', () => { portalState.tokenErrorIsPastEdition = false; stripTokenFromUrl(); portalState.mode = 'lookup'; portalState.recoveryError = ''; renderCurrentView(); }],
    ['lecTryAnotherEmailBtn', 'click', () => { portalState.tokenErrorIsPastEdition = false; portalState.mode = 'lookup'; portalState.lookupError = ''; renderCurrentView(); }],
  ]) byId(id)?.addEventListener(ev, fn);

  const onInput = (e) => {
    scheduleDraftSave();
    syncCapacityInput(e.target, document, portalState.lang);
    revalidateEditedField(e.target);
  };
  const onClick = (e) => {
    const btn = e.target.closest?.('[data-action]');
    if (!btn) return;
    portalState.draftDirty = true;
    const action = btn.getAttribute('data-action'), idx = Number(btn.getAttribute('data-ws')), ws = portalState.workshops[idx];
    if (action === 'remove-photo') { syncDomToState(); portalState.lecturer[PHOTO_KEY] = null; renderProfileSection(); }
    else if (action === 'remove-ws') removeWorkshopCard(idx);
    else if (action === 'toggle-archive') toggleWorkshopArchived(idx);
    else if (action === 'remove-ws-att' && ws) {
      syncDomToState();
      const attId = Number(btn.getAttribute('data-att-id'));
      ws.values[ATT_KEY] = (ws.values[ATT_KEY] || []).filter((id) => id !== attId);
      renderFormSections();
    }
  };
  const onChange = async (e) => {
    const el = e.target;
    portalState.draftDirty = true;
    const shareAtt = portalState.attachmentsById.get(Number(el.getAttribute?.('data-share-att')));
    if (shareAtt) { shareAtt.sharedWithParticipants = Boolean(el.checked); return; } // Kiosk materials (#322), saved with the form
    if (el.type === 'radio' || el.type === 'checkbox' || String(el.id || '').startsWith(fieldDomId(null, 'stay_duration'))) { // stay dates redraw meals (#277)
      syncDomToState();
      el.closest?.('.lec-radio-row, .lec-choice-grid, .lec-slots-grid')?.querySelectorAll('label')
        .forEach((p) => p.classList.toggle('is-selected', Boolean(p.querySelector('input')?.checked)));
      revalidateEditedField(el);
      const sel = stayRedrawFocus(el);
      if (sel) { renderProfileSection(); if (!el.hasAttribute?.('data-meal-day')) renderWorkshopsSection(); document.querySelector(sel)?.focus?.(); } // stay limits preferred slots
      return;
    }
    const slug = el.getAttribute?.('data-upload'), files = [...(el.files || [])];
    if (!slug || !files.length || portalState.isSubmitting) return;
    syncDomToState();
    if (slug === 'lecturers') {
      const errKey = fieldErrKey(null, PHOTO_KEY);
      portalState.isUploadingPhoto = true; delete portalState.fieldErrors[errKey]; renderUploadField();
      try { await uploadAttachmentFile(files[0], { ownerSlug: 'lecturers' }); }
      catch (err) { portalState.fieldErrors[errKey] = err.message; }
      finally { portalState.isUploadingPhoto = false; renderUploadField(); }
      return;
    }
    const ws = portalState.workshops[Number(el.getAttribute('data-ws'))];
    if (!ws) return;
    const wsIndex = () => portalState.workshops.indexOf(ws); // cards may be removed during the upload; -1 = this one was
    ws.isUploading = true; delete portalState.fieldErrors[fieldErrKey(wsIndex(), ATT_KEY)]; renderUploadField(ws);
    try { for (const f of files) if (wsIndex() >= 0) await uploadAttachmentFile(f, { ownerSlug: 'workshops', wsIndex: wsIndex() }); }
    catch (err) { if (wsIndex() >= 0) portalState.fieldErrors[fieldErrKey(wsIndex(), ATT_KEY)] = err.message; }
    finally { ws.isUploading = false; renderUploadField(ws); }
  };
  for (const box of [byId('lecProfileContainer'), byId('lecWorkshopsContainer')]) {
    box?.addEventListener('input', onInput);
    box?.addEventListener('click', onClick);
    box?.addEventListener('change', onChange);
  }
  window.addEventListener?.('pagehide', () => { clearTimeout(draftTimer); syncDomToState(); persistDraft(); });
}

/** Initializes theme, language from ?lang=, listeners, and initial view. */
export async function initLecturerPortal() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'; } catch {}
  applyLecturerTheme(savedTheme);
  const params = new URLSearchParams(window.location?.search || ''), hasExplicitLang = params.has('lang');
  portalState.lang = normalizeLang(params.get('lang'));
  document.documentElement.lang = portalState.lang;
  bindDomEvents();
  if (!(await loadPortalSchema()) || portalState.isClosed) { portalState.mode = 'loading'; renderCurrentView(); return; }
  const token = (params.get('token') || '').trim();
  if (token) { portalState.mode = 'loading'; renderCurrentView(); await loadSessionByToken(token, { adoptLecturerLang: !hasExplicitLang }); }
  else {
    portalState.mode = 'lookup'; portalState.lecturer = createEmptyLecturer(portalState.fields, portalState.lang); portalState.workshops = [createEmptyWorkshop(portalState.fields)];
    portalState.email = readDraft({ mode: 'new' })?.email || ''; // unsent draft: e-mail prefilled, answers return after lookup confirms a new lecturer
    renderCurrentView();
  }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLecturerPortal);
  else initLecturerPortal();
}
