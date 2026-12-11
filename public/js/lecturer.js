// ==========================================================================
//  Lecturer Portal UI (/lektori) – Isolated Vanilla ES6 Module
// ==========================================================================

import { MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, normalizeLang, t, countWords } from './lecturer/i18n.js';
import {
  escapeHtml, loc, emptyFieldValue, fieldValueFromCatalog, fieldValueToCatalog, validateFieldValue,
  formatFieldForSummary, renderPortalField, readFieldFromDom, FILE_TYPES,
} from './lecturer/schema-fields.js';
import { emptyStayOffer, stayFieldCtx, stayRedrawFocus, visibleLecturerFields } from './lecturer/stay-plan.js';

export { escapeHtml };

const THEME_STORAGE_KEY = 'mc_public_theme';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHOTO_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const WS_ATT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png', 'application/pdf']);
// Fixed columns of the special field types (see src/domain/lecturer-portal-schema.js).
const PHOTO_KEY = 'photo_attachment_id';
const ATT_KEY = 'attachment_ids';

const valuesFor = (fields, entity, pick) => Object.fromEntries(fields.filter((f) => f.entity === entity).map((f) => [f.key, pick(f)]));

const createEmptyLecturer = (fields, lang = 'cs') => {
  const values = valuesFor(fields, 'lecturer', emptyFieldValue);
  if ('lang' in values) values.lang = normalizeLang(lang);
  return values;
};

// Answers live in `values` so a schema key can never clash with `id` / `archived`.
const createEmptyWorkshop = (fields) => ({ id: null, archived: false, values: valuesFor(fields, 'workshop', emptyFieldValue) });

const createInitialState = (lang = 'cs', fields = []) => ({
  lang: normalizeLang(lang), fields, stayOffer: emptyStayOffer(), schemaError: false, isClosed: false, mode: 'lookup', isEditMode: false, token: '', editUrl: '', email: '', emailSent: false,
  lecturer: createEmptyLecturer(fields, lang), workshops: [createEmptyWorkshop(fields)], attachmentsById: new Map(),
  lookupError: '', recoveryError: '', formError: '', fieldErrors: {}, tokenErrorIsPastEdition: false,
  isSubmitting: false, isLookingUp: false, isUploadingPhoto: false, uploadingWsIndex: null,
});

export const portalState = createInitialState('cs');
portalState.mode = 'loading';

/** Resets portalState for isolated tests. @param {'cs'|'en'} [lang='cs'] @param {object[]} [fields=[]] Visible schema fields. */
export function resetPortalStateForTest(lang = 'cs', fields = []) { Object.assign(portalState, createInitialState(lang, fields)); }

const fieldsOf = (entity) => portalState.fields.filter((f) => f.entity === entity);
const shownLecturerFields = () => visibleLecturerFields(fieldsOf('lecturer'), portalState.lecturer); // full stay hides accommodation and meals (#277)
const fieldDomId = (wsIndex, key) => `lec-${wsIndex === null ? 'lecturer' : `ws${wsIndex}`}-${key}`;
const fieldErrKey = (wsIndex, key) => (wsIndex === null ? `lecturer.${key}` : `ws.${wsIndex}.${key}`);

/** Sends JSON HTTP request to `/api/lecturer-portal/*` with required CSRF header. @param {string} url @param {{ method?: string, body?: unknown }} [options={}] @returns {Promise<any>} */
export async function portalFetch(url, { method = 'GET', body = undefined } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  const init = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.code === 'PORTAL_CLOSED' ? t(portalState.lang, 'portalClosed') : (data?.error || t(portalState.lang, 'errGenericNetwork')));
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

/** Computes aspect-preserving scaled dimensions within maxSide px. @param {number} width @param {number} height @param {number} [maxSide=MAX_IMAGE_SIDE] @returns {{ width: number, height: number }} */
export function computeScaledDimensions(width, height, maxSide = MAX_IMAGE_SIDE) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (w <= 0 || h <= 0) return { width: 0, height: 0 };
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { width: Math.round(w), height: Math.round(h) };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

const readFileAsDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(new Error('File read failed')); r.readAsDataURL(file); });
const loadImageFromDataUrl = (url) => new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error('Image decode failed')); img.src = url; });

function extractDataUrlParts(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/is.exec(String(dataUrl || ''));
  if (!m) return { mimeType: '', base64: '', sizeBytes: 0 };
  const base64 = m[2].replace(/\s+/g, '');
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { mimeType: m[1].toLowerCase(), base64, sizeBytes: Math.max(0, Math.floor((base64.length * 3) / 4) - pad) };
}

/** Resizes and compresses an image via <canvas> using FileReader data URLs (CSP safe). @param {File} file @param {{ maxSide?: number, maxBytes?: number }} [options={}] @returns {Promise<{ dataUrl: string, dataBase64: string, mimeType: string, filename: string, sizeBytes: number }>} */
export async function compressImageFile(file, { maxSide = MAX_IMAGE_SIDE, maxBytes = MAX_ATTACHMENT_BYTES } = {}) {
  const img = await loadImageFromDataUrl(await readFileAsDataUrl(file));
  const { width, height } = computeScaledDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  let chosen = null;
  for (const targetMime of ['image/webp', 'image/jpeg']) {
    let unsupported = false;
    for (const q of [0.82, 0.72, 0.6, 0.45]) {
      const outUrl = canvas.toDataURL(targetMime, q);
      const parsed = extractDataUrlParts(outUrl);
      if (targetMime === 'image/webp' && parsed.mimeType !== 'image/webp') { unsupported = true; break; }
      chosen = { dataUrl: outUrl, ...parsed };
      if (parsed.sizeBytes <= maxBytes) break;
    }
    if (!unsupported && chosen) break;
  }
  const ext = chosen.mimeType === 'image/jpeg' ? '.jpg' : '.webp';
  const baseName = String(file?.name || 'image').replace(/\.[^.]+$/, '') || 'image';
  return { dataUrl: chosen.dataUrl, dataBase64: chosen.base64, mimeType: chosen.mimeType, filename: `${baseName}${ext}`, sizeBytes: chosen.sizeBytes };
}

/** Validates, compresses images, and uploads a staged attachment without ownerRowId. @param {File} file @param {{ ownerSlug: 'lecturers'|'workshops', wsIndex?: number|null }} [options={}] @returns {Promise<object>} */
export async function uploadAttachmentFile(file, { ownerSlug, wsIndex = null } = {}) {
  const lang = portalState.lang, rawMime = String(file?.type || '').toLowerCase();
  if (ownerSlug === 'lecturers' && !PHOTO_MIMES.has(rawMime)) throw new Error(t(lang, 'profPhotoTypeError'));
  if (ownerSlug === 'workshops') {
    const ws = portalState.workshops[wsIndex];
    if (!ws) throw new Error(t(lang, 'errGenericNetwork'));
    if ((ws.values[ATT_KEY] || []).length >= MAX_WORKSHOP_ATTACHMENTS) throw new Error(t(lang, 'wsAttLimitError'));
    if (!WS_ATT_MIMES.has(rawMime)) throw new Error(t(lang, 'wsAttTypeError'));
  }
  let payload, previewDataUrl = '';
  if (rawMime === 'application/pdf') {
    if ((Number(file.size) || 0) > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    const parsed = extractDataUrlParts(await readFileAsDataUrl(file));
    if (parsed.sizeBytes > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    payload = { ownerSlug, filename: file.name || 'document.pdf', mimeType: 'application/pdf', dataBase64: parsed.base64 };
  } else {
    const comp = await compressImageFile(file);
    if (comp.sizeBytes > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    previewDataUrl = comp.dataUrl;
    payload = { ownerSlug, filename: comp.filename, mimeType: comp.mimeType, dataBase64: comp.dataBase64 };
  }
  const res = await portalFetch('/api/lecturer-portal/attachments', { method: 'POST', body: payload });
  const att = res.attachment;
  portalState.attachmentsById.set(att.id, { ...att, previewDataUrl });
  if (ownerSlug === 'lecturers') portalState.lecturer[PHOTO_KEY] = att.id;
  else if (portalState.workshops[wsIndex]) {
    const values = portalState.workshops[wsIndex].values;
    values[ATT_KEY] = [...new Set([...(values[ATT_KEY] || []), att.id])];
  }
  return att;
}

const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const setElText = (id, txt) => { const el = byId(id); if (el) el.textContent = txt; };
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
  portalState.email = data.email || portalState.email;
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
    if (res.exists) portalState.mode = 'magicSent';
    else { portalState.isEditMode = false; portalState.token = ''; portalState.lecturer = createEmptyLecturer(portalState.fields, lang); portalState.workshops = [createEmptyWorkshop(portalState.fields)]; portalState.mode = 'form'; }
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
    const data = await portalFetch(`/api/lecturer-portal/session?token=${encodeURIComponent(cleanToken)}`);
    portalState.isEditMode = true; portalState.token = cleanToken; hydrateSessionPayload(data, { adoptLecturerLang }); portalState.mode = 'form';
  } catch (err) {
    if (!setPastEditionTokenError(err)) { portalState.isEditMode = false; portalState.token = ''; portalState.tokenErrorIsPastEdition = false; portalState.mode = 'tokenError'; }
  }
  renderCurrentView();
}

/** Appends a new workshop card. */
export function addWorkshopCard() { syncDomToState(); portalState.workshops.push(createEmptyWorkshop(portalState.fields)); renderFormSections(); }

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
      ws.archived = updated ? Boolean(updated.archived) : nextArchived;
      portalState.formError = '';
    } catch (err) { if (setPastEditionTokenError(err)) { renderCurrentView(); return; } portalState.formError = err.message || t(portalState.lang, 'errGenericNetwork'); }
  } else ws.archived = nextArchived;
  renderFormSections();
}

function validatePortalForm() {
  const lang = portalState.lang, errors = {}, seenNames = new Set();
  const check = (values, wsIndex, fields) => {
    for (const f of fields) { const msg = validateFieldValue(f, values[f.key], lang); if (msg) errors[fieldErrKey(wsIndex, f.key)] = msg; }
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
  portalState.formError = Object.keys(errors).length ? t(lang, 'errFixFields') : '';
  return Object.keys(errors).length === 0;
}

const toPayload = (fields, values) => Object.fromEntries(fields.map((f) => [f.key, fieldValueToCatalog(f, values[f.key])]));

/** Validates and submits POST /submit or PUT /session, then opens confirmation summary. @param {Event} [event] */
export async function handlePortalSubmit(event) {
  event?.preventDefault?.();
  if (portalState.isSubmitting) return;
  syncDomToState();
  if (!validatePortalForm()) { renderFormSections(); if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' }); return; }
  portalState.isSubmitting = true; renderFormSections();
  const lecturerPayload = toPayload(fieldsOf('lecturer'), portalState.lecturer);
  const workshopsPayload = portalState.workshops.map((ws) => ({
    ...toPayload(fieldsOf('workshop'), ws.values),
    ...(ws.id ? { id: ws.id } : {}), ...(portalState.isEditMode ? { archived: Boolean(ws.archived) } : {}),
  }));
  try {
    if (portalState.isEditMode) {
      const res = await portalFetch('/api/lecturer-portal/session', { method: 'PUT', body: { token: portalState.token, lang: portalState.lang, lecturer: lecturerPayload, workshops: workshopsPayload } });
      portalState.editUrl = ''; hydrateSessionPayload(res); portalState.emailSent = Boolean(res.emailSent);
    } else {
      const res = await portalFetch('/api/lecturer-portal/submit', { method: 'POST', body: { email: portalState.email, lang: portalState.lang, lecturer: lecturerPayload, workshops: workshopsPayload, website: '' } });
      portalState.token = res.token || ''; portalState.editUrl = res.editUrl || ''; portalState.emailSent = Boolean(res.emailSent); portalState.isEditMode = true; hydrateSessionPayload(res);
    }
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

const attPreviewSrc = (att) => att?.previewDataUrl || (att?.id ? `/api/public/catalog-attachments/${att.id}` : '');
const attView = (id) => { const a = portalState.attachmentsById.get(id); return a ? { ...a, src: attPreviewSrc(a) } : null; };

function renderEntityFields(fields, values, wsIndex) {
  return fields.map((f) => {
    const errKey = fieldErrKey(wsIndex, f.key);
    const ids = f.type === 'photo' ? [values[f.key]] : f.type === 'attachments' ? values[f.key] || [] : [];
    const isUploading = f.type === 'photo' ? portalState.isUploadingPhoto : f.type === 'attachments' && portalState.uploadingWsIndex === wsIndex;
    return renderPortalField(f, values[f.key], {
      id: fieldDomId(wsIndex, f.key), errKey, lang: portalState.lang, error: portalState.fieldErrors[errKey],
      wsIndex, attachments: ids.map(attView).filter(Boolean), isUploading, ...stayFieldCtx(f, values, portalState.stayOffer, portalState.lang),
    });
  }).join('');
}

function renderProfileSection() {
  const container = byId('lecProfileContainer');
  if (!container) return;
  container.innerHTML = `<section class="form-section"><h2 class="section-title">${escapeHtml(t(portalState.lang, 'profileTitle'))}</h2><div class="fields-grid">${renderEntityFields(shownLecturerFields(), portalState.lecturer, null)}</div></section>`;
}

function renderSingleWorkshopHtml(ws, i) {
  const lang = portalState.lang, name = ws.values.name;
  const actions = `${portalState.isEditMode && ws.id ? `<button type="button" class="lec-btn-warn-ghost" data-action="toggle-archive" data-ws="${i}">${escapeHtml(t(lang, ws.archived ? 'wsRestoreBtn' : 'wsCancelBtn'))}</button>` : ''}${!ws.id && portalState.workshops.length > 1 ? `<button type="button" class="lec-btn-danger-ghost" data-action="remove-ws" data-ws="${i}">${escapeHtml(t(lang, 'wsRemoveBtn'))}</button>` : ''}`;
  return `<section class="form-section lec-ws-card${ws.archived ? ' is-archived' : ''}" data-ws-index="${i}"><div class="lec-ws-header"><div class="lec-ws-title-wrap"><h2 class="lec-ws-title">${escapeHtml(t(lang, 'wsTitlePrefix'))} #${i + 1}${name ? `: ${escapeHtml(name)}` : ''}</h2>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'wsBadgeArchived'))}</span>` : ''}</div><div class="lec-ws-actions">${actions}</div></div>${ws.archived ? `<div class="lec-archived-notice">${escapeHtml(t(lang, 'wsArchivedNotice'))}</div>` : ''}<div class="fields-grid">${renderEntityFields(fieldsOf('workshop'), ws.values, i)}</div></section>`;
}

function renderFormSections() {
  const lang = portalState.lang;
  setElText('lecFormEyebrow', t(lang, 'formEyebrow'));
  setElText('lecFormTitle', t(lang, portalState.isEditMode ? 'formTitleEdit' : 'formTitleNew'));
  setElText('lecFormSubtitle', t(lang, portalState.isEditMode ? 'formSubtitleEdit' : 'formSubtitleNew'));
  setElText('lecModeBadge', t(lang, portalState.isEditMode ? 'modeBadgeEdit' : 'modeBadgeNew', { email: portalState.email }));
  setElText('lecRequiredLegend', t(lang, 'requiredLegend'));
  setElText('lecAddWorkshopBtn', t(lang, 'wsAddBtn'));
  const submitBtn = byId('lecSubmitBtn');
  if (submitBtn) {
    submitBtn.disabled = portalState.isSubmitting;
    submitBtn.textContent = t(lang, portalState.isSubmitting ? 'submittingBtn' : portalState.isEditMode ? 'submitEditBtn' : 'submitNewBtn');
  }
  const banner = byId('lecErrorBanner');
  if (banner) { banner.textContent = portalState.formError || ''; banner.className = portalState.formError ? 'alert-banner error' : 'alert-banner'; }
  renderProfileSection();
  const wsBox = byId('lecWorkshopsContainer');
  if (wsBox) wsBox.innerHTML = portalState.workshops.map((ws, i) => renderSingleWorkshopHtml(ws, i)).join('');
}

function renderSuccessSummary() {
  const lang = portalState.lang, box = byId('lecSummaryBox');
  if (!box) return;
  const rows = [[t(lang, 'summaryEmail'), portalState.email]];
  for (const f of shownLecturerFields()) {
    if (!FILE_TYPES.has(f.type)) rows.push([loc(f.label, lang), formatFieldForSummary(f, portalState.lecturer[f.key], lang, portalState.stayOffer) || t(lang, 'summaryNone')]);
  }
  const rowsHtml = rows.map(([k, v]) => `<div class="reg-summary-row"><span class="reg-summary-label">${escapeHtml(k)}</span><span class="reg-summary-val">${escapeHtml(v)}</span></div>`).join('');
  const metaFields = fieldsOf('workshop').filter((f) => f.key !== 'name' && f.type !== 'textarea' && !FILE_TYPES.has(f.type));
  const wsHtml = portalState.workshops.map((ws) => {
    const meta = metaFields.map((f) => [loc(f.label, lang), formatFieldForSummary(f, ws.values[f.key], lang)]).filter(([, v]) => v)
      .map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(v)}`).join('<br>');
    return `<div class="lec-ws-summary-card${ws.archived ? ' is-archived' : ''}"><div class="lec-ws-summary-title"><span>${escapeHtml(ws.values.name)}</span>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'summaryArchivedTag'))}</span>` : ''}</div>${meta ? `<div class="lec-ws-summary-meta">${meta}</div>` : ''}</div>`;
  }).join('');
  box.innerHTML = `${rowsHtml}<div class="lec-summary-heading">${escapeHtml(t(lang, 'summaryWorkshopsTitle', { count: portalState.workshops.length }))}</div>${wsHtml}`;
}

/** Renders active view and localized copy into the DOM. */
export function renderCurrentView() {
  if (typeof document === 'undefined') return;
  const lang = portalState.lang;
  if (typeof document.title === 'string') document.title = t(lang, 'docTitle');
  byId('lecLangCsBtn')?.classList?.toggle('is-active', lang === 'cs');
  byId('lecLangEnBtn')?.classList?.toggle('is-active', lang === 'en');

  const views = { loading: 'lecLoadingCard', tokenError: 'lecTokenErrorCard', lookup: 'lecLookupView', magicSent: 'lecMagicSentCard', form: 'lecFormView', success: 'lecSuccessCard' };
  for (const [m, id] of Object.entries(views)) { const el = byId(id); if (el) el.style.display = portalState.mode === m ? 'block' : 'none'; }
  const isPast = Boolean(portalState.tokenErrorIsPastEdition);
  for (const [id, key] of [
    ['lecLoadingText', portalState.schemaError ? 'schemaLoadError' : (portalState.isClosed ? 'portalClosed' : 'loadingText')], ['lecIntroEyebrow', 'introEyebrow'], ['lecIntroTitle', 'introTitle'], ['lecIntroBody', 'introBody'],
    ['lecLookupTitle', 'lookupTitle'], ['lecLookupSubtitle', 'lookupSubtitle'], ['lecLookupEmailLabel', 'lookupEmailLabel'],
    ['lecMagicSentTitle', 'magicSentTitle'], ['lecTryAnotherEmailBtn', 'tryAnotherEmailBtn'],
    ['lecTokenErrorTitle', isPast ? 'tokenPastEditionTitle' : 'tokenErrorTitle'],
    ['lecTokenErrorText', isPast ? 'tokenPastEditionText' : 'tokenErrorText'],
    ['lecRecoveryEmailLabel', 'recoveryEmailLabel'], ['lecRecoverySubmitBtn', 'recoverySubmitBtn'],
    ['lecRecoveryBackBtn', isPast ? 'goToCurrentEditionBtn' : 'recoveryBackBtn'],
  ]) setElText(id, t(lang, key));
  for (const id of ['lecRecoveryEmailLabel', 'lecRecoveryEmailInput', 'lecRecoveryError', 'lecRecoverySubmitBtn']) {
    const el = byId(id); if (el) el.style.display = isPast ? 'none' : '';
  }

  setElText('lecLookupSubmitBtn', t(lang, portalState.isLookingUp ? 'lookupLoadingBtn' : 'lookupSubmitBtn'));
  setElText('lecLookupError', portalState.lookupError || '');
  byId('lecLookupError')?.classList?.toggle('visible', Boolean(portalState.lookupError));
  const lookupInput = byId('lecLookupEmailInput');
  if (lookupInput) { lookupInput.placeholder = t(lang, 'lookupEmailPlaceholder'); if (portalState.email && !lookupInput.value) lookupInput.value = portalState.email; }
  setElText('lecMagicSentText', t(lang, 'magicSentText', { email: portalState.email }));
  setElText('lecRecoveryError', portalState.recoveryError || '');
  byId('lecRecoveryError')?.classList?.toggle('visible', Boolean(portalState.recoveryError));

  if (portalState.mode === 'form') renderFormSections();
  if (portalState.mode === 'success') {
    const isEditUpdate = portalState.isEditMode && !portalState.editUrl;
    setElText('lecSuccessTitle', t(lang, isEditUpdate ? 'successTitleEdit' : 'successTitleNew'));
    setElText('lecSuccessSubtitle', t(lang, isEditUpdate ? 'successSubtitleEdit' : 'successSubtitleNew'));
    const mailBox = byId('lecSuccessMailStatus');
    if (mailBox) { mailBox.textContent = t(lang, portalState.emailSent ? 'successMailSent' : 'successMailFallback'); mailBox.className = portalState.emailSent ? 'lec-mail-status' : 'lec-mail-status is-warn'; }
    setElText('lecContinueEditBtn', t(lang, 'continueEditBtn'));
    renderSuccessSummary();
  }
}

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
    const max = Number(e.target.getAttribute?.('data-word-max'));
    if (!max) return;
    const words = countWords(e.target.value), counter = byId(`${e.target.id}-counter`);
    if (counter) { counter.textContent = t(portalState.lang, 'wsWordCounter', { count: words, max }); counter.classList.toggle('is-over-limit', words > max); }
    e.target.classList.toggle('has-error', words > max);
  };
  const onClick = (e) => {
    const btn = e.target.closest?.('[data-action]');
    if (!btn) return;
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
    if (el.type === 'radio' || el.type === 'checkbox' || String(el.id || '').startsWith(fieldDomId(null, 'stay_duration'))) { // stay dates redraw meals (#277)
      syncDomToState();
      el.closest?.('.lec-radio-row, .lec-choice-grid, .lec-slots-grid')?.querySelectorAll('label')
        .forEach((p) => p.classList.toggle('is-selected', Boolean(p.querySelector('input')?.checked)));
      const sel = stayRedrawFocus(el); if (sel) { renderProfileSection(); document.querySelector(sel)?.focus?.(); }
      return;
    }
    const slug = el.getAttribute?.('data-upload'), files = [...(el.files || [])];
    if (!slug || !files.length) return;
    syncDomToState();
    if (slug === 'lecturers') {
      const errKey = fieldErrKey(null, PHOTO_KEY);
      portalState.isUploadingPhoto = true; delete portalState.fieldErrors[errKey]; renderProfileSection();
      try { await uploadAttachmentFile(files[0], { ownerSlug: 'lecturers' }); }
      catch (err) { portalState.fieldErrors[errKey] = err.message; }
      finally { portalState.isUploadingPhoto = false; renderProfileSection(); }
      return;
    }
    const idx = Number(el.getAttribute('data-ws')), errKey = fieldErrKey(idx, ATT_KEY);
    portalState.uploadingWsIndex = idx; delete portalState.fieldErrors[errKey]; renderFormSections();
    try { for (const f of files) await uploadAttachmentFile(f, { ownerSlug: 'workshops', wsIndex: idx }); }
    catch (err) { portalState.fieldErrors[errKey] = err.message; }
    finally { portalState.uploadingWsIndex = null; renderFormSections(); }
  };
  for (const box of [byId('lecProfileContainer'), byId('lecWorkshopsContainer')]) {
    box?.addEventListener('input', onInput);
    box?.addEventListener('click', onClick);
    box?.addEventListener('change', onChange);
  }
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
  else { portalState.mode = 'lookup'; portalState.lecturer = createEmptyLecturer(portalState.fields, portalState.lang); portalState.workshops = [createEmptyWorkshop(portalState.fields)]; renderCurrentView(); }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLecturerPortal);
  else initLecturerPortal();
}
