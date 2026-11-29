// ==========================================================================
//  Lecturer Portal UI (/lektori) – Isolated Vanilla ES6 Module
// ==========================================================================

import {
  MAX_BRIEF_WORDS, MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS,
  CATEGORIES, INTERACTION_RATES, TIME_SLOTS, YES_NO_OPTIONS,
  normalizeLang, t, countWords, serializeEquipmentNote, parseEquipmentNote,
  serializePreferredSlots, parsePreferredSlots, formatFileSize,
} from './lecturer/i18n.js';

const THEME_STORAGE_KEY = 'mc_public_theme';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHOTO_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const WS_ATT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png', 'application/pdf']);
const WS_FIELD_MAP = [
  ['Name', 'name'], ['Brief', 'brief_description'], ['Cap', 'desired_capacity'],
  ['Prog', 'programme_detail'], ['Audience', 'target_audience'], ['Bring', 'what_to_bring'],
  ['SlotsNote', 'preferredSlotsNote'], ['EquipOther', 'equipmentNote'], ['Links', 'external_links'],
];

const createEmptyLecturer = (lang = 'cs') => ({
  name: '', stay_duration: '', meals_wanted: '', lang: normalizeLang(lang), note: '', photo_attachment_id: null,
});

const createEmptyWorkshop = () => ({
  id: null, archived: false, name: '', category: '', brief_description: '', desired_capacity: '',
  programme_detail: '', interaction_rate: '', target_audience: '', what_to_bring: '',
  preferredSlots: [], preferredSlotsNote: '', hasProjector: false, equipmentNote: '',
  recording_consent: '', external_links: '', attachmentIds: [],
});

const createInitialState = (lang = 'cs') => ({
  lang: normalizeLang(lang), mode: 'lookup', isEditMode: false, token: '', editUrl: '', email: '', emailSent: false,
  lecturer: createEmptyLecturer(lang), workshops: [createEmptyWorkshop()], attachmentsById: new Map(),
  lookupError: '', recoveryError: '', formError: '', fieldErrors: {},
  isSubmitting: false, isLookingUp: false, isUploadingPhoto: false, uploadingWsIndex: null,
});

export const portalState = createInitialState('cs');
portalState.mode = 'loading';

/** Resets portalState for isolated tests. @param {'cs'|'en'} [lang='cs'] */
export function resetPortalStateForTest(lang = 'cs') { Object.assign(portalState, createInitialState(lang)); }

/** Escapes HTML special characters to prevent XSS. @param {unknown} str @returns {string} */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Sends JSON HTTP request to `/api/lecturer-portal/*` with required CSRF header. @param {string} url @param {{ method?: string, body?: unknown }} [options={}] @returns {Promise<any>} */
export async function portalFetch(url, { method = 'GET', body = undefined } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  const init = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || t(portalState.lang, 'errGenericNetwork'));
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
    if (ws.attachmentIds.length >= MAX_WORKSHOP_ATTACHMENTS) throw new Error(t(lang, 'wsAttLimitError'));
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
  if (ownerSlug === 'lecturers') portalState.lecturer.photo_attachment_id = att.id;
  else if (portalState.workshops[wsIndex] && !portalState.workshops[wsIndex].attachmentIds.includes(att.id)) {
    portalState.workshops[wsIndex].attachmentIds.push(att.id);
  }
  return att;
}

const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const setElText = (id, txt) => { const el = byId(id); if (el) el.textContent = txt; };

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
  for (const [id, key] of [['lecProfName', 'name'], ['lecProfStay', 'stay_duration'], ['lecProfNote', 'note']]) {
    const el = byId(id);
    if (el) portalState.lecturer[key] = el.value;
  }
  const profLang = byId('lecProfLang');
  if (profLang?.value) portalState.lecturer.lang = normalizeLang(profLang.value);
  const meals = document.querySelectorAll?.('input[name="lecProfMeals"]:checked');
  if (meals?.length) portalState.lecturer.meals_wanted = meals[0].value;
  portalState.workshops.forEach((ws, idx) => {
    for (const [suffix, key] of WS_FIELD_MAP) { const el = byId(`lecWs${suffix}_${idx}`); if (el) ws[key] = el.value; }
    const projEl = byId(`lecWsProj_${idx}`);
    if (projEl) ws.hasProjector = Boolean(projEl.checked);
    const slots = document.querySelectorAll?.(`input[data-ws-slot="${idx}"]`);
    if (slots?.length) ws.preferredSlots = [...slots].filter((el) => el.checked).map((el) => el.value);
    const rec = document.querySelectorAll?.(`input[name="lecWsRec_${idx}"]:checked`);
    if (rec?.length) ws.recording_consent = rec[0].value;
  });
}

function hydrateSessionPayload(data, { adoptLecturerLang = false } = {}) {
  portalState.email = data.email || portalState.email;
  const l = data.lecturer?.data || {};
  portalState.lecturer = {
    name: l.name || '', stay_duration: l.stay_duration || '', meals_wanted: l.meals_wanted || '',
    lang: l.lang === 'en' ? 'en' : 'cs', note: l.note || '', photo_attachment_id: Number(l.photo_attachment_id) || null,
  };
  if (adoptLecturerLang && (l.lang === 'cs' || l.lang === 'en')) portalState.lang = l.lang;
  for (const att of data.attachments || []) {
    const prev = portalState.attachmentsById.get(att.id);
    portalState.attachmentsById.set(att.id, { ...att, previewDataUrl: prev?.previewDataUrl || '' });
  }
  const rows = Array.isArray(data.workshops) && data.workshops.length ? data.workshops : [];
  portalState.workshops = rows.length ? rows.map((row) => {
    const d = row.data || {}, slots = parsePreferredSlots(d.preferred_slots), equip = parseEquipmentNote(d.note);
    return {
      id: row.id || null, archived: Boolean(row.archived), name: d.name || '', category: d.category || '',
      brief_description: d.brief_description || '', desired_capacity: d.desired_capacity || '',
      programme_detail: d.programme_detail || '', interaction_rate: d.interaction_rate || '',
      target_audience: d.target_audience || '', what_to_bring: d.what_to_bring || '',
      preferredSlots: slots.selectedSlots, preferredSlotsNote: slots.extraNote,
      hasProjector: equip.hasProjector, equipmentNote: equip.otherText,
      recording_consent: d.recording_consent || '', external_links: d.external_links || '',
      attachmentIds: String(d.attachment_ids || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0),
    };
  }) : [createEmptyWorkshop()];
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
    else { portalState.isEditMode = false; portalState.token = ''; portalState.lecturer = createEmptyLecturer(lang); portalState.workshops = [createEmptyWorkshop()]; portalState.mode = 'form'; }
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
  if (!cleanToken) { portalState.mode = 'tokenError'; renderCurrentView(); return; }
  try {
    const data = await portalFetch(`/api/lecturer-portal/session?token=${encodeURIComponent(cleanToken)}`);
    portalState.isEditMode = true; portalState.token = cleanToken; hydrateSessionPayload(data, { adoptLecturerLang }); portalState.mode = 'form';
  } catch { portalState.isEditMode = false; portalState.token = ''; portalState.mode = 'tokenError'; }
  renderCurrentView();
}

/** Appends a new workshop card. */
export function addWorkshopCard() { syncDomToState(); portalState.workshops.push(createEmptyWorkshop()); renderFormSections(); }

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
      const res = await portalFetch('/api/lecturer-portal/session', { method: 'PUT', body: { token: portalState.token, workshops: [{ id: ws.id, archived: nextArchived }] } });
      const updated = (res.workshops || []).find((w) => w.id === ws.id);
      ws.archived = updated ? Boolean(updated.archived) : nextArchived;
      portalState.formError = '';
    } catch (err) { portalState.formError = err.message || t(portalState.lang, 'errGenericNetwork'); }
  } else ws.archived = nextArchived;
  renderFormSections();
}

function validatePortalForm() {
  const lang = portalState.lang, errors = {}, seenNames = new Set();
  if (!String(portalState.lecturer.name || '').trim()) errors['lecturer.name'] = t(lang, 'errLecturerNameRequired');
  for (const k of ['stay_duration', 'note']) { if (String(portalState.lecturer[k] || '').trim().length > 500) errors[`lecturer.${k}`] = t(lang, 'errMaxLengthExceeded', { max: 500 }); }
  portalState.workshops.forEach((ws, i) => {
    const cleanName = String(ws.name || '').trim();
    if (!cleanName) errors[`ws.${i}.name`] = t(lang, 'errWorkshopNameRequired');
    else if (seenNames.has(cleanName.toLowerCase())) errors[`ws.${i}.name`] = t(lang, 'errWorkshopNameDuplicate');
    else seenNames.add(cleanName.toLowerCase());
    if (countWords(ws.brief_description) > MAX_BRIEF_WORDS) errors[`ws.${i}.brief`] = t(lang, 'errBriefWordsExceeded');
    if (ws.recording_consent !== 'Ano' && ws.recording_consent !== 'Ne') errors[`ws.${i}.rec`] = t(lang, 'errRecordingConsentRequired');
    for (const k of ['desired_capacity', 'what_to_bring']) { if (String(ws[k] || '').trim().length > 500) errors[`ws.${i}.${k}`] = t(lang, 'errMaxLengthExceeded', { max: 500 }); }
    for (const k of ['brief_description', 'programme_detail', 'target_audience', 'external_links']) { if (String(ws[k] || '').trim().length > 4000) errors[`ws.${i}.${k}`] = t(lang, 'errMaxLengthExceeded', { max: 4000 }); }
  });
  portalState.fieldErrors = errors;
  portalState.formError = Object.keys(errors).length ? t(lang, 'errFixFields') : '';
  return Object.keys(errors).length === 0;
}

/** Validates and submits POST /submit or PUT /session, then opens confirmation summary. @param {Event} [event] */
export async function handlePortalSubmit(event) {
  event?.preventDefault?.();
  if (portalState.isSubmitting) return;
  syncDomToState();
  if (!validatePortalForm()) { renderFormSections(); if (typeof window !== 'undefined') window.scrollTo?.({ top: 0, behavior: 'smooth' }); return; }
  portalState.isSubmitting = true; renderFormSections();
  const { name, stay_duration, meals_wanted, lang, note, photo_attachment_id } = portalState.lecturer;
  const lecturerPayload = { name, stay_duration, meals_wanted, lang, note, photo_attachment_id };
  const workshopsPayload = portalState.workshops.map((ws) => ({
    ...(ws.id ? { id: ws.id } : {}), ...(portalState.isEditMode ? { archived: Boolean(ws.archived) } : {}),
    name: ws.name, category: ws.category, brief_description: ws.brief_description, desired_capacity: ws.desired_capacity,
    programme_detail: ws.programme_detail, interaction_rate: ws.interaction_rate, target_audience: ws.target_audience,
    what_to_bring: ws.what_to_bring, preferred_slots: serializePreferredSlots({ selectedSlots: ws.preferredSlots, extraNote: ws.preferredSlotsNote }),
    note: serializeEquipmentNote({ hasProjector: ws.hasProjector, otherText: ws.equipmentNote }),
    recording_consent: ws.recording_consent, external_links: ws.external_links, attachment_ids: ws.attachmentIds.join(','),
  }));
  try {
    if (portalState.isEditMode) {
      const res = await portalFetch('/api/lecturer-portal/session', { method: 'PUT', body: { token: portalState.token, lecturer: lecturerPayload, workshops: workshopsPayload } });
      portalState.editUrl = ''; hydrateSessionPayload(res); portalState.emailSent = true;
    } else {
      const res = await portalFetch('/api/lecturer-portal/submit', { method: 'POST', body: { email: portalState.email, lang: portalState.lang, lecturer: lecturerPayload, workshops: workshopsPayload, website: '' } });
      portalState.token = res.token || ''; portalState.editUrl = res.editUrl || ''; portalState.emailSent = Boolean(res.emailSent); portalState.isEditMode = true; hydrateSessionPayload(res);
    }
    portalState.mode = 'success';
  } catch (err) { portalState.formError = err.message || t(portalState.lang, 'errGenericNetwork'); }
  finally { portalState.isSubmitting = false; renderCurrentView(); }
}

/** Returns from the confirmation summary back to the editable form. */
export function continueEditing() { portalState.mode = 'form'; portalState.formError = ''; portalState.fieldErrors = {}; renderCurrentView(); }

const attPreviewSrc = (att) => att?.previewDataUrl || (att?.id ? `/api/public/catalog-attachments/${att.id}` : '');
const errHtml = (key) => {
  const msg = portalState.fieldErrors[key];
  return `<div class="field-error-msg${msg ? ' visible' : ''}" id="err-${escapeHtml(key)}">${escapeHtml(msg || '')}</div>`;
};
const inputField = ({ id, label, val, ph = '', errKey = '', full = false, req = false }) => `<div class="field-item${full ? ' full-width' : ''}"><label class="field-label" for="${id}">${escapeHtml(label)}${req ? '<span class="required-star">*</span>' : ''}</label><input class="field-input${errKey && portalState.fieldErrors[errKey] ? ' has-error' : ''}" id="${id}" type="text" maxlength="500" value="${escapeHtml(val)}" placeholder="${escapeHtml(ph)}">${errKey ? errHtml(errKey) : ''}</div>`;
const areaField = ({ id, label, val, ph = '', errKey = '' }) => `<div class="field-item full-width"><label class="field-label" for="${id}">${escapeHtml(label)}</label><textarea class="field-textarea${errKey && portalState.fieldErrors[errKey] ? ' has-error' : ''}" id="${id}" maxlength="4000" placeholder="${escapeHtml(ph)}">${escapeHtml(val)}</textarea>${errKey ? errHtml(errKey) : ''}</div>`;
const radioPills = (name, val, lang) => YES_NO_OPTIONS.map((o) => `<label class="lec-radio-pill${val === o.value ? ' is-selected' : ''}"><input type="radio" name="${name}" value="${o.value}"${val === o.value ? ' checked' : ''}><span>${escapeHtml(o[lang])}</span></label>`).join('');
const choiceCards = (items, attr, name, val, lang) => items.map((c) => `<label class="lec-choice-card${val === c.value ? ' is-selected' : ''}"><input type="radio" name="${name}" ${attr} value="${escapeHtml(c.value)}"${val === c.value ? ' checked' : ''}><span class="lec-choice-title">${escapeHtml(c[lang])}</span><span class="lec-choice-desc">${escapeHtml(lang === 'en' ? c.descEn : c.descCs)}</span></label>`).join('');

function renderProfileSection() {
  const container = byId('lecProfileContainer');
  if (!container) return;
  const l = portalState.lecturer, lang = portalState.lang;
  const photo = l.photo_attachment_id ? portalState.attachmentsById.get(l.photo_attachment_id) : null;
  const photoPreview = photo ? `<div class="lec-photo-preview"><img src="${escapeHtml(attPreviewSrc(photo))}" alt="${escapeHtml(photo.filename)}"><span>${escapeHtml(photo.filename)}</span><button type="button" class="lec-btn-mini" data-action="remove-photo">${escapeHtml(t(lang, 'profPhotoRemoveBtn'))}</button></div>` : '';
  container.innerHTML = `<section class="form-section"><h2 class="section-title">${escapeHtml(t(lang, 'profileTitle'))}</h2><div class="fields-grid">${inputField({ id: 'lecProfName', label: t(lang, 'profNameLabel'), val: l.name, ph: t(lang, 'profNamePlaceholder'), errKey: 'lecturer.name', req: true })}${inputField({ id: 'lecProfStay', label: t(lang, 'profStayLabel'), val: l.stay_duration, ph: t(lang, 'profStayPlaceholder'), errKey: 'lecturer.stay_duration' })}<div class="field-item"><span class="field-label">${escapeHtml(t(lang, 'profMealsLabel'))}</span><div class="lec-radio-row">${radioPills('lecProfMeals', l.meals_wanted, lang)}</div></div><div class="field-item"><label class="field-label" for="lecProfLang">${escapeHtml(t(lang, 'profLangLabel'))}</label><select class="field-select" id="lecProfLang"><option value="cs"${l.lang === 'cs' ? ' selected' : ''}>${escapeHtml(t(lang, 'profLangCs'))}</option><option value="en"${l.lang === 'en' ? ' selected' : ''}>${escapeHtml(t(lang, 'profLangEn'))}</option></select></div>${inputField({ id: 'lecProfNote', label: t(lang, 'profNoteLabel'), val: l.note, ph: t(lang, 'profNotePlaceholder'), errKey: 'lecturer.note', full: true })}<div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'profPhotoLabel'))}</span><p class="lec-field-hint">${escapeHtml(t(lang, 'profPhotoHint'))}</p><div class="lec-upload-box"><div class="lec-upload-controls"><label class="lec-upload-btn" for="lecProfPhotoInput">📷 ${escapeHtml(portalState.isUploadingPhoto ? t(lang, 'profPhotoUploading') : t(lang, 'profPhotoUploadBtn'))}</label><input class="lec-upload-input" id="lecProfPhotoInput" type="file" accept="image/webp,image/jpeg,image/png"></div>${photoPreview}</div>${errHtml('lecturer.photo')}</div></div></section>`;
}

function renderSingleWorkshopHtml(ws, i) {
  const lang = portalState.lang, words = countWords(ws.brief_description);
  const atts = ws.attachmentIds.map((id) => portalState.attachmentsById.get(id)).filter(Boolean);
  const slotsHtml = TIME_SLOTS.map((s) => `<label class="lec-slot-pill${ws.preferredSlots.includes(s.value) ? ' is-selected' : ''}"><input type="checkbox" data-ws-slot="${i}" value="${escapeHtml(s.value)}"${ws.preferredSlots.includes(s.value) ? ' checked' : ''}><span>${escapeHtml(s[lang])}</span></label>`).join('');
  const attHtml = atts.map((a) => `<div class="lec-att-item"><div class="lec-att-info">${a.mimeType === 'application/pdf' ? '<span>📄</span>' : `<img class="lec-att-thumb" src="${escapeHtml(attPreviewSrc(a))}" alt="${escapeHtml(a.filename)}">`}<span class="lec-att-name">${escapeHtml(a.filename)}</span><span class="lec-att-size">${escapeHtml(formatFileSize(a.sizeBytes))}</span></div><button type="button" class="lec-btn-mini" data-action="remove-ws-att" data-ws="${i}" data-att-id="${a.id}">${escapeHtml(t(lang, 'wsAttRemoveBtn'))}</button></div>`).join('');
  return `<section class="form-section lec-ws-card${ws.archived ? ' is-archived' : ''}" data-ws-index="${i}"><div class="lec-ws-header"><div class="lec-ws-title-wrap"><h2 class="lec-ws-title">${escapeHtml(t(lang, 'wsTitlePrefix'))} #${i + 1}${ws.name ? `: ${escapeHtml(ws.name)}` : ''}</h2>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'wsBadgeArchived'))}</span>` : ''}</div><div class="lec-ws-actions">${portalState.isEditMode && ws.id ? `<button type="button" class="lec-btn-warn-ghost" data-action="toggle-archive" data-ws="${i}">${escapeHtml(t(lang, ws.archived ? 'wsRestoreBtn' : 'wsCancelBtn'))}</button>` : ''}${!ws.id && portalState.workshops.length > 1 ? `<button type="button" class="lec-btn-danger-ghost" data-action="remove-ws" data-ws="${i}">${escapeHtml(t(lang, 'wsRemoveBtn'))}</button>` : ''}</div></div>${ws.archived ? `<div class="lec-archived-notice">${escapeHtml(t(lang, 'wsArchivedNotice'))}</div>` : ''}<div class="fields-grid">${inputField({ id: `lecWsName_${i}`, label: t(lang, 'wsNameLabel'), val: ws.name, ph: t(lang, 'wsNamePlaceholder'), errKey: `ws.${i}.name`, full: true, req: true })}<div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsCategoryLabel'))}</span><div class="lec-choice-grid">${choiceCards(CATEGORIES, `data-ws-cat="${i}"`, `lecWsCat_${i}`, ws.category, lang)}</div></div><div class="field-item full-width"><label class="field-label" for="lecWsBrief_${i}">${escapeHtml(t(lang, 'wsBriefLabel'))}</label><textarea class="field-textarea${portalState.fieldErrors[`ws.${i}.brief`] || words > MAX_BRIEF_WORDS ? ' has-error' : ''}" id="lecWsBrief_${i}" data-ws-brief="${i}" maxlength="4000" placeholder="${escapeHtml(t(lang, 'wsBriefPlaceholder'))}">${escapeHtml(ws.brief_description)}</textarea><div class="lec-field-meta"><span>${errHtml(`ws.${i}.brief`)}</span><span class="lec-word-counter${words > MAX_BRIEF_WORDS ? ' is-over-limit' : ''}" id="lecWsBriefCounter_${i}">${escapeHtml(t(lang, 'wsWordCounter', { count: words, max: MAX_BRIEF_WORDS }))}</span></div></div><div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsInteractionLabel'))}</span><div class="lec-choice-grid is-cols-3">${choiceCards(INTERACTION_RATES, `data-ws-inter="${i}"`, `lecWsInter_${i}`, ws.interaction_rate, lang)}</div></div>${inputField({ id: `lecWsCap_${i}`, label: t(lang, 'wsCapacityLabel'), val: ws.desired_capacity, ph: t(lang, 'wsCapacityPlaceholder'), errKey: `ws.${i}.desired_capacity` })}${inputField({ id: `lecWsBring_${i}`, label: t(lang, 'wsBringLabel'), val: ws.what_to_bring, ph: t(lang, 'wsBringPlaceholder'), errKey: `ws.${i}.what_to_bring` })}${areaField({ id: `lecWsAudience_${i}`, label: t(lang, 'wsAudienceLabel'), val: ws.target_audience, ph: t(lang, 'wsAudiencePlaceholder'), errKey: `ws.${i}.target_audience` })}${areaField({ id: `lecWsProg_${i}`, label: t(lang, 'wsProgrammeLabel'), val: ws.programme_detail, ph: t(lang, 'wsProgrammePlaceholder'), errKey: `ws.${i}.programme_detail` })}<div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsSlotsLabel'))}</span><p class="lec-field-hint">${escapeHtml(t(lang, 'wsSlotsHint'))}</p><div class="lec-slots-grid">${slotsHtml}</div><input class="field-input" id="lecWsSlotsNote_${i}" type="text" maxlength="500" value="${escapeHtml(ws.preferredSlotsNote)}" placeholder="${escapeHtml(t(lang, 'wsSlotsNotePlaceholder'))}"></div><div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsEquipLabel'))}</span><div class="lec-equip-box"><label class="checkbox-card" for="lecWsProj_${i}"><input type="checkbox" id="lecWsProj_${i}"${ws.hasProjector ? ' checked' : ''}><span class="checkbox-card-text">${escapeHtml(t(lang, 'wsEquipProjector'))}</span></label><label class="field-label" for="lecWsEquipOther_${i}">${escapeHtml(t(lang, 'wsEquipOtherLabel'))}</label><input class="field-input" id="lecWsEquipOther_${i}" type="text" maxlength="500" value="${escapeHtml(ws.equipmentNote)}" placeholder="${escapeHtml(t(lang, 'wsEquipOtherPlaceholder'))}"></div></div><div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsRecordingLabel'))}<span class="required-star">*</span></span><p class="lec-field-hint">${escapeHtml(t(lang, 'wsRecordingHint'))}</p><div class="lec-radio-row${portalState.fieldErrors[`ws.${i}.rec`] ? ' has-error' : ''}">${radioPills(`lecWsRec_${i}`, ws.recording_consent, lang)}</div>${errHtml(`ws.${i}.rec`)}</div>${areaField({ id: `lecWsLinks_${i}`, label: t(lang, 'wsLinksLabel'), val: ws.external_links, ph: t(lang, 'wsLinksPlaceholder'), errKey: `ws.${i}.external_links` })}<div class="field-item full-width"><span class="field-label">${escapeHtml(t(lang, 'wsAttLabel'))}</span><p class="lec-field-hint">${escapeHtml(t(lang, 'wsAttHint'))}</p><div class="lec-upload-box"><div class="lec-upload-controls"><label class="lec-upload-btn" for="lecWsAttInput_${i}">📎 ${escapeHtml(portalState.uploadingWsIndex === i ? t(lang, 'wsAttUploading') : t(lang, 'wsAttUploadBtn'))}</label><input class="lec-upload-input" id="lecWsAttInput_${i}" data-ws-att="${i}" type="file" accept="image/webp,image/jpeg,image/png,application/pdf" multiple></div>${attHtml ? `<div class="lec-att-list">${attHtml}</div>` : ''}</div>${errHtml(`ws.${i}.att`)}</div></div></section>`;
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
  const lang = portalState.lang, l = portalState.lecturer, box = byId('lecSummaryBox');
  if (!box) return;
  const yn = (v) => (v === 'Ano' ? t(lang, 'summaryYes') : v === 'Ne' ? t(lang, 'summaryNo') : t(lang, 'summaryNone'));
  const rows = [
    [t(lang, 'summaryEmail'), portalState.email], [t(lang, 'summaryName'), l.name],
    [t(lang, 'summaryStay'), l.stay_duration || t(lang, 'summaryNone')], [t(lang, 'summaryMeals'), yn(l.meals_wanted)], [t(lang, 'summaryLang'), l.lang],
  ];
  const rowsHtml = rows.map(([k, v]) => `<div class="reg-summary-row"><span class="reg-summary-label">${escapeHtml(k)}</span><span class="reg-summary-val">${escapeHtml(v)}</span></div>`).join('');
  const wsHtml = portalState.workshops.map((ws) => {
    const slots = serializePreferredSlots({ selectedSlots: ws.preferredSlots, extraNote: ws.preferredSlotsNote });
    const equip = serializeEquipmentNote({ hasProjector: ws.hasProjector, otherText: ws.equipmentNote });
    return `<div class="lec-ws-summary-card${ws.archived ? ' is-archived' : ''}"><div class="lec-ws-summary-title"><span>${escapeHtml(ws.name)}</span>${ws.archived ? `<span class="lec-badge-archived">${escapeHtml(t(lang, 'summaryArchivedTag'))}</span>` : ''}</div><div class="lec-ws-summary-meta">${ws.category ? `${escapeHtml(t(lang, 'summaryCategory'))}: ${escapeHtml(ws.category)} · ` : ''}${escapeHtml(t(lang, 'summaryRecording'))}: ${escapeHtml(yn(ws.recording_consent))}${slots ? `<br>${escapeHtml(t(lang, 'summarySlots'))}: ${escapeHtml(slots)}` : ''}${equip ? `<br>${escapeHtml(t(lang, 'summaryEquipment'))}: ${escapeHtml(equip)}` : ''}</div></div>`;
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
  for (const [id, key] of [
    ['lecLoadingText', 'loadingText'], ['lecIntroEyebrow', 'introEyebrow'], ['lecIntroTitle', 'introTitle'], ['lecIntroBody', 'introBody'],
    ['lecLookupTitle', 'lookupTitle'], ['lecLookupSubtitle', 'lookupSubtitle'], ['lecLookupEmailLabel', 'lookupEmailLabel'],
    ['lecMagicSentTitle', 'magicSentTitle'], ['lecTryAnotherEmailBtn', 'tryAnotherEmailBtn'], ['lecTokenErrorTitle', 'tokenErrorTitle'],
    ['lecTokenErrorText', 'tokenErrorText'], ['lecRecoveryEmailLabel', 'recoveryEmailLabel'], ['lecRecoverySubmitBtn', 'recoverySubmitBtn'], ['lecRecoveryBackBtn', 'recoveryBackBtn'],
  ]) setElText(id, t(lang, key));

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
    ['lecRecoveryBackBtn', 'click', () => { portalState.mode = 'lookup'; portalState.recoveryError = ''; renderCurrentView(); }],
    ['lecTryAnotherEmailBtn', 'click', () => { portalState.mode = 'lookup'; portalState.lookupError = ''; renderCurrentView(); }],
  ]) byId(id)?.addEventListener(ev, fn);

  const profBox = byId('lecProfileContainer');
  profBox?.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-action="remove-photo"]')) { syncDomToState(); portalState.lecturer.photo_attachment_id = null; renderProfileSection(); }
  });
  profBox?.addEventListener('change', async (e) => {
    const tgt = e.target;
    if (tgt.name === 'lecProfMeals') {
      portalState.lecturer.meals_wanted = tgt.value;
      tgt.closest('.lec-radio-row')?.querySelectorAll('.lec-radio-pill').forEach((p) => p.classList.toggle('is-selected', p.querySelector('input')?.checked));
    } else if (tgt.id === 'lecProfPhotoInput' && tgt.files?.[0]) {
      syncDomToState(); portalState.isUploadingPhoto = true; delete portalState.fieldErrors['lecturer.photo']; renderProfileSection();
      try { await uploadAttachmentFile(tgt.files[0], { ownerSlug: 'lecturers' }); }
      catch (err) { portalState.fieldErrors['lecturer.photo'] = err.message; }
      finally { portalState.isUploadingPhoto = false; renderProfileSection(); }
    }
  });

  const wsBox = byId('lecWorkshopsContainer');
  wsBox?.addEventListener('input', (e) => {
    const idxStr = e.target.getAttribute?.('data-ws-brief');
    if (idxStr == null) return;
    const idx = Number(idxStr), ws = portalState.workshops[idx];
    if (!ws) return;
    ws.brief_description = e.target.value;
    const words = countWords(ws.brief_description), counter = byId(`lecWsBriefCounter_${idx}`);
    if (counter) { counter.textContent = t(portalState.lang, 'wsWordCounter', { count: words, max: MAX_BRIEF_WORDS }); counter.classList.toggle('is-over-limit', words > MAX_BRIEF_WORDS); }
    e.target.classList.toggle('has-error', words > MAX_BRIEF_WORDS);
  });
  wsBox?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action'), idx = Number(btn.getAttribute('data-ws'));
    if (action === 'remove-ws') removeWorkshopCard(idx);
    else if (action === 'toggle-archive') toggleWorkshopArchived(idx);
    else if (action === 'remove-ws-att' && portalState.workshops[idx]) {
      syncDomToState();
      const attId = Number(btn.getAttribute('data-att-id'));
      portalState.workshops[idx].attachmentIds = portalState.workshops[idx].attachmentIds.filter((id) => id !== attId);
      renderFormSections();
    }
  });
  wsBox?.addEventListener('change', async (e) => {
    const tEl = e.target;
    const syncCls = (wrap, sel) => tEl.closest(wrap)?.querySelectorAll(sel).forEach((c) => c.classList.toggle('is-selected', c.querySelector('input')?.checked));
    if (tEl.hasAttribute?.('data-ws-cat')) { portalState.workshops[Number(tEl.getAttribute('data-ws-cat'))].category = tEl.value; syncCls('.lec-choice-grid', '.lec-choice-card'); }
    else if (tEl.hasAttribute?.('data-ws-inter')) { portalState.workshops[Number(tEl.getAttribute('data-ws-inter'))].interaction_rate = tEl.value; syncCls('.lec-choice-grid', '.lec-choice-card'); }
    else if (tEl.hasAttribute?.('data-ws-slot')) tEl.closest('.lec-slot-pill')?.classList.toggle('is-selected', Boolean(tEl.checked));
    else if (tEl.name?.startsWith('lecWsRec_')) { const idx = Number(tEl.name.split('_')[1]); if (portalState.workshops[idx]) portalState.workshops[idx].recording_consent = tEl.value; syncCls('.lec-radio-row', '.lec-radio-pill'); }
    else if (tEl.hasAttribute?.('data-ws-att') && tEl.files?.length) {
      const idx = Number(tEl.getAttribute('data-ws-att'));
      syncDomToState(); portalState.uploadingWsIndex = idx; delete portalState.fieldErrors[`ws.${idx}.att`]; renderFormSections();
      try { for (const f of [...tEl.files]) await uploadAttachmentFile(f, { ownerSlug: 'workshops', wsIndex: idx }); }
      catch (err) { portalState.fieldErrors[`ws.${idx}.att`] = err.message; }
      finally { portalState.uploadingWsIndex = null; renderFormSections(); }
    }
  });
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
  const token = (params.get('token') || '').trim();
  if (token) { portalState.mode = 'loading'; renderCurrentView(); await loadSessionByToken(token, { adoptLecturerLang: !hasExplicitLang }); }
  else { portalState.mode = 'lookup'; portalState.lecturer = createEmptyLecturer(portalState.lang); renderCurrentView(); }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initLecturerPortal);
  else initLecturerPortal();
}
