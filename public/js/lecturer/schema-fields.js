// ==========================================================================
//  Lecturer Portal (/lektori) – Schema-driven fields (issue #172)
//  Values, HTML rendering, client validation and summary of the fields
//  served by GET /api/lecturer-portal/schema. The server stays the authority.
// ==========================================================================

import { t, countWords, formatFileSize } from './i18n.js';
import { emptyStay, parseStay, serializeStay, formatStay, stayError, renderStayControl, readStayFromDom } from './stay-range.js';
import { formatMealsSummary, readMealsFromDom, renderMealsControl } from './stay-plan.js';
import { formatCapacity, parseCapacity, readCapacityFromDom, renderCapacityControl, serializeCapacity } from './capacity-range.js';

const OPTION_TYPES = new Set(['select', 'yes_no', 'choice_cards', 'stay_type']);
export const FILE_TYPES = new Set(['photo', 'attachments']);
const WIDE_TYPES = new Set(['textarea', 'choice_cards', 'slots', 'equipment', 'photo', 'attachments', 'stay', 'stay_type', 'meals', 'capacity']);
// Keeps the pre-schema layout of the default fields; new simple fields are half width.
const WIDE_KEYS = new Set(['lecturer.note', 'workshop.name', 'workshop.recording_consent']);
// Pole, která prohlížeč umí předvyplnit z uložených údajů (HTML autocomplete token).
const AUTOFILL_TOKENS = { 'lecturer.name': 'name' };
const PROJECTOR_RE = /\b(?:projektor|projector)\b/i;
const DEFAULT_EQUIP_OPTIONS = [{ value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' } }];

/** Escapes HTML special characters to prevent XSS. @param {unknown} str @returns {string} */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Picks the cs/en text of a localized schema object (falls back to cs). @param {{ cs?: string, en?: string }} obj @param {'cs'|'en'} lang @returns {string} */
export const loc = (obj, lang) => (lang === 'en' && obj?.en) || obj?.cs || '';

/** Serializes selected equipment items (and legacy hasProjector) + custom note into workshop.note. @param {{ selectedItems?: string[], hasProjector?: boolean, otherText?: string, options?: object[] }} [input={}] @returns {string} */
export function serializeEquipmentNote({ selectedItems, hasProjector = false, otherText = '', options = [] } = {}) {
  const raw = Array.isArray(selectedItems) ? selectedItems : (hasProjector ? ['Projektor'] : []);
  const unique = [...new Set(raw.map((s) => String(s ?? '').trim()).filter(Boolean))];
  const idx = new Map((options || []).map((o, i) => [o.value, i]));
  const items = idx.size ? unique.sort((a, b) => (idx.get(a) ?? idx.size) - (idx.get(b) ?? idx.size)) : unique;
  const other = String(otherText ?? '').trim();
  return [...items, other].filter(Boolean).join('; ');
}

/** Parses workshop.note bidirectionally against equipment options (with legacy Projektor/Projector fallback). @param {unknown} raw @param {object[]} [options=DEFAULT_EQUIP_OPTIONS] @returns {{ selectedItems: string[], otherText: string }} */
export function parseEquipmentNote(raw, options = DEFAULT_EQUIP_OPTIONS) {
  const text = String(raw ?? '').trim();
  if (!text) return { selectedItems: [], otherText: '' };
  const opts = Array.isArray(options) ? options : DEFAULT_EQUIP_OPTIONS;
  const lookup = new Map(opts.flatMap((o) => [o.value, o.label?.cs, o.label?.en].filter(Boolean).map((s) => [s.toLowerCase(), o.value])));
  const matched = new Set(), rest = [];
  for (const part of text.split(';').map((s) => s.trim()).filter(Boolean)) {
    const canon = lookup.get(part.toLowerCase());
    if (canon) matched.add(canon);
    else rest.push(part);
  }
  const projOpt = opts.find((o) => PROJECTOR_RE.test(o.value) || PROJECTOR_RE.test(o.label?.cs) || PROJECTOR_RE.test(o.label?.en));
  let otherText = rest.join('; ');
  if (projOpt && !matched.has(projOpt.value) && PROJECTOR_RE.test(otherText)) {
    matched.add(projOpt.value);
    otherText = otherText.replace(/\b(?:projektor|projector)\b\s*[,;:\-]?\s*/gi, '').replace(/^[,;\s]+|[,;\s]+$/g, '').trim();
  }
  return { selectedItems: opts.map((o) => o.value).filter((v) => matched.has(v)), otherText };
}

/** Serializes selected slot values (in schema option order) and an optional note. @param {{ selectedSlots?: string[], extraNote?: string, options?: object[] }} [input={}] @returns {string} */
export function serializePreferredSlots({ selectedSlots = [], extraNote = '', options = [] } = {}) {
  const set = new Set(Array.isArray(selectedSlots) ? selectedSlots : []);
  const canonical = options.map((o) => o.value).filter((v) => set.has(v));
  const extra = String(extraNote ?? '').trim();
  return extra ? [...canonical, extra].join(', ') : canonical.join(', ');
}

/** Parses stored slots (value, CS or EN label, case-insensitive) keeping unknown parts as note. @param {unknown} raw @param {object[]} [options=[]] @returns {{ selectedSlots: string[], extraNote: string }} */
export function parsePreferredSlots(raw, options = []) {
  const text = String(raw ?? '').trim();
  if (!text) return { selectedSlots: [], extraNote: '' };
  const lookup = new Map(options.flatMap((o) => [o.value, o.label?.cs, o.label?.en].filter(Boolean).map((s) => [s.toLowerCase(), o.value])));
  const matched = new Set(), extraParts = [];
  for (const token of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const canon = lookup.get(token.toLowerCase());
    if (canon) matched.add(canon);
    else extraParts.push(token);
  }
  return { selectedSlots: options.map((o) => o.value).filter((v) => matched.has(v)), extraNote: extraParts.join(', ') };
}

/** Empty UI value of a field. @param {object} field @returns {unknown} */
export function emptyFieldValue(field) {
  if (field.type === 'slots') return { selectedSlots: [], extraNote: '' };
  if (field.type === 'equipment') return { selectedItems: [], otherText: '' };
  if (field.type === 'stay') return emptyStay();
  if (field.type === 'photo' || field.type === 'capacity') return null;
  if (field.type === 'attachments') return [];
  return '';
}

/** Converts a stored catalog value into the UI value of a field. @param {object} field @param {unknown} raw @returns {unknown} */
export function fieldValueFromCatalog(field, raw) {
  if (field.type === 'slots') return parsePreferredSlots(raw, field.options);
  if (field.type === 'equipment') return parseEquipmentNote(raw, field.options);
  if (field.type === 'stay') return parseStay(raw);
  if (field.type === 'capacity') return parseCapacity(raw);
  if (field.type === 'photo') return Number(raw) || null;
  if (field.type === 'attachments') return String(raw ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  return raw === null || raw === undefined ? '' : String(raw);
}

/** Converts a UI value into the payload value sent to the server. @param {object} field @param {unknown} value @returns {unknown} */
export function fieldValueToCatalog(field, value) {
  if (field.type === 'slots') return serializePreferredSlots({ ...value, options: field.options });
  if (field.type === 'equipment') return serializeEquipmentNote({ ...value, options: field.options });
  if (field.type === 'stay') return serializeStay(value);
  if (field.type === 'capacity') return serializeCapacity(value);
  if (field.type === 'photo') return value || null;
  if (field.type === 'attachments') return (Array.isArray(value) ? value : []).join(',');
  return value ?? '';
}

/**
 * Validates one UI value against the schema (required, max length, max words).
 * @param {object} field @param {unknown} value @param {'cs'|'en'} lang
 * @returns {string} Localized error or ''.
 */
export function validateFieldValue(field, value, lang) {
  const stayMsg = field.type === 'stay' ? stayError(field, value, lang) : '';
  if (stayMsg) return stayMsg;
  const out = fieldValueToCatalog(field, value);
  const text = typeof out === 'string' ? out.trim() : '';
  if (field.required && (out === null || (typeof out === 'string' && !text))) return t(lang, 'errRequired', { label: loc(field.label, lang) });
  if (field.maxLength && text.length > field.maxLength) return t(lang, 'errMaxLengthExceeded', { max: field.maxLength });
  if (field.maxWords && countWords(text) > field.maxWords) return t(lang, 'errMaxWordsExceeded', { max: field.maxWords });
  return '';
}

/** Text of a value for the confirmation summary ('' = nothing to show). @param {object} field @param {unknown} value @param {'cs'|'en'} lang @param {object} [offer] Stay offer (meal prices). @returns {string} */
export function formatFieldForSummary(field, value, lang, offer) {
  if (FILE_TYPES.has(field.type)) return '';
  if (field.type === 'meals') return formatMealsSummary(value, lang, offer);
  if (OPTION_TYPES.has(field.type)) {
    const hit = field.options.find((o) => o.value === value);
    return hit ? loc(hit.label, lang) : String(value ?? '');
  }
  if (field.type === 'slots') {
    const labels = field.options.filter((o) => value?.selectedSlots?.includes(o.value)).map((o) => loc(o.label, lang));
    return [...labels, String(value?.extraNote ?? '').trim()].filter(Boolean).join(', ');
  }
  if (field.type === 'stay') return formatStay(value, lang) || String(value?.legacy ?? '').trim();
  if (field.type === 'capacity') return formatCapacity(value, lang);
  if (field.type === 'equipment') {
    const opts = field.options?.length ? field.options : DEFAULT_EQUIP_OPTIONS;
    const sel = Array.isArray(value?.selectedItems) ? value.selectedItems : (value?.hasProjector ? ['Projektor'] : []);
    const labels = opts.filter((o) => sel.includes(o.value)).map((o) => loc(o.label, lang));
    return [...labels, String(value?.otherText ?? '').trim()].filter(Boolean).join('; ');
  }
  return String(value ?? '').trim();
}

/**
 * Splits fields into numbered form blocks: a field with a `block` title starts a new block.
 * Fields not in `shown` are left out (a hidden field's title stays with the rest of its block); empty blocks are dropped.
 * `heading` = "N. Title" ('' for leading fields without a block title), numbered from `firstNumber`.
 * @param {object[]} fields Visible schema fields in order. @param {object[]} [shown=fields]
 * @param {{ lang?: 'cs'|'en', firstNumber?: number }} [options={}]
 * @returns {{ heading: string, fields: object[] }[]}
 */
export function groupPortalBlocks(fields, shown = fields, { lang = 'cs', firstNumber = 1 } = {}) {
  const shownSet = new Set(shown);
  const blocks = [];
  for (const f of fields) {
    const title = loc(f.block, lang) || f.block?.en || ''; // an EN-only title still starts a block in CS
    if (!blocks.length || title) blocks.push({ title, fields: [] });
    if (shownSet.has(f)) blocks.at(-1).fields.push(f);
  }
  let n = firstNumber;
  return blocks.filter((b) => b.fields.length).map((b) => ({ heading: b.title ? `${n++}. ${b.title}` : '', fields: b.fields }));
}

const errHtml = (key, msg) => `<div class="field-error-msg${msg ? ' visible' : ''}" id="err-${escapeHtml(key)}">${escapeHtml(msg || '')}</div>`;
const checked = (on) => (on ? ' checked' : '');
const selectedCls = (on) => (on ? ' is-selected' : '');

function renderControl(field, value, { id, lang, error, errBlock, wsIndex, attachments, isUploading, uploadLocked, offer, stay, allowedSlots }) {
  const errCls = error ? ' has-error' : '';
  const ph = escapeHtml(loc(field.placeholder, lang));
  const maxLen = field.maxLength ? ` maxlength="${Number(field.maxLength)}"` : '';
  const opts = field.options || [];
  switch (field.type) {
    case 'textarea': {
      const words = countWords(value), over = field.maxWords && words > field.maxWords;
      const area = `<textarea class="field-textarea${errCls || (over ? ' has-error' : '')}" id="${id}"${maxLen}${field.maxWords ? ` data-word-max="${Number(field.maxWords)}"` : ''} placeholder="${ph}">${escapeHtml(value)}</textarea>`;
      if (!field.maxWords) return area;
      return `${area}<div class="lec-field-meta"><span>${errBlock}</span><span class="lec-word-counter${over ? ' is-over-limit' : ''}" id="${id}-counter">${escapeHtml(t(lang, 'wsWordCounter', { count: words, max: field.maxWords }))}</span></div>`;
    }
    case 'number':
      return `<input class="field-input${errCls}" id="${id}" type="number" step="any" value="${escapeHtml(value)}" placeholder="${ph}">`;
    case 'meals':
      return renderMealsControl(field, value, { id, lang, offer, stay, errCls });
    case 'select':
    case 'yes_no':
    case 'stay_type':
      return `<div class="lec-radio-row${errCls}">${opts.map((o) => `<label class="lec-radio-pill${selectedCls(value === o.value)}"><input type="radio" name="${id}" value="${escapeHtml(o.value)}"${checked(value === o.value)}><span>${escapeHtml(loc(o.label, lang))}</span></label>`).join('')}</div>`;
    case 'choice_cards':
      return `<div class="lec-choice-grid${opts.length === 3 ? ' is-cols-3' : ''}${errCls}">${opts.map((o) => `<label class="lec-choice-card${selectedCls(value === o.value)}"><input type="radio" name="${id}" value="${escapeHtml(o.value)}"${checked(value === o.value)}><span class="lec-choice-title">${escapeHtml(loc(o.label, lang))}</span><span class="lec-choice-desc">${escapeHtml(loc(o.desc, lang))}</span></label>`).join('')}</div>`;
    case 'slots': {
      const sel = value?.selectedSlots || [];
      const shown = allowedSlots ? opts.filter((o) => allowedSlots.has(o.value)) : opts; // only days of the lecturer's stay
      return `<div class="lec-slots-grid${errCls}">${shown.map((o) => `<label class="lec-slot-pill${selectedCls(sel.includes(o.value))}"><input type="checkbox" data-slot-of="${id}" value="${escapeHtml(o.value)}"${checked(sel.includes(o.value))}><span>${escapeHtml(loc(o.label, lang))}</span></label>`).join('')}</div><input class="field-input${errCls}" id="${id}-note" type="text" aria-label="${escapeHtml(t(lang, 'wsSlotsNoteLabel', { label: loc(field.label, lang) }))}"${maxLen} value="${escapeHtml(value?.extraNote)}" placeholder="${ph}">`;
    }
    case 'stay':
      return renderStayControl(field, value, { id, lang, errCls });
    case 'capacity':
      return renderCapacityControl(value, { id, lang, errCls });
    case 'equipment': {
      const sel = Array.isArray(value?.selectedItems) ? value.selectedItems : (value?.hasProjector ? ['Projektor'] : []);
      const checks = opts.length
        ? `<div class="lec-equip-checks${errCls}">${opts.map((o) => `<label class="checkbox-card"><input type="checkbox" data-equip-of="${id}" value="${escapeHtml(o.value)}"${checked(sel.includes(o.value))}><span class="checkbox-card-text">${escapeHtml(loc(o.label, lang))}</span></label>`).join('')}</div><label class="field-label" for="${id}-other">${escapeHtml(t(lang, 'wsEquipOtherLabel'))}</label>`
        : '';
      return `<div class="lec-equip-box">${checks}<input class="field-input${errCls}" id="${id}-other" type="text" aria-label="${escapeHtml(t(lang, 'wsEquipOtherLabel'))}"${maxLen} value="${escapeHtml(value?.otherText)}" placeholder="${ph}"></div>`;
    }
    case 'photo': {
      const photo = attachments[0];
      const preview = photo ? `<div class="lec-photo-preview">${photo.src ? `<img src="${escapeHtml(photo.src)}" alt="${escapeHtml(photo.filename)}">` : ''}<span>${escapeHtml(photo.filename)}</span><button type="button" class="lec-btn-mini" data-action="remove-photo">${escapeHtml(t(lang, 'profPhotoRemoveBtn'))}</button></div>` : '';
      return `<div class="lec-upload-box${errCls}"><div class="lec-upload-controls"><label class="lec-upload-btn" for="${id}-file">📷 ${escapeHtml(t(lang, isUploading ? 'profPhotoUploading' : 'profPhotoUploadBtn'))}</label><input class="lec-upload-input" id="${id}-file" data-upload="lecturers" type="file" accept="image/webp,image/jpeg,image/png"${uploadLocked ? ' disabled' : ''}></div>${preview}</div>`;
    }
    case 'attachments': {
      const list = attachments.map((a) => `<div class="lec-att-item"><div class="lec-att-info">${a.mimeType === 'application/pdf' ? '<span>📄</span>' : `<img class="lec-att-thumb" src="${escapeHtml(a.src)}" alt="${escapeHtml(a.filename)}">`}<span class="lec-att-name">${escapeHtml(a.filename)}</span><span class="lec-att-size">${escapeHtml(formatFileSize(a.sizeBytes))}</span></div><label class="lec-att-share"><input type="checkbox" data-share-att="${Number(a.id)}"${checked(a.sharedWithParticipants)}><span>${escapeHtml(t(lang, 'wsAttShareLabel'))}</span></label><button type="button" class="lec-btn-mini" data-action="remove-ws-att" data-ws="${wsIndex}" data-att-id="${Number(a.id)}">${escapeHtml(t(lang, 'wsAttRemoveBtn'))}</button></div>`).join('');
      return `<div class="lec-upload-box${errCls}"><div class="lec-upload-controls"><label class="lec-upload-btn" for="${id}-file">📎 ${escapeHtml(t(lang, isUploading ? 'wsAttUploading' : 'wsAttUploadBtn'))}</label><input class="lec-upload-input" id="${id}-file" data-upload="workshops" data-ws="${wsIndex}" type="file" accept="application/pdf,.pdf" multiple${uploadLocked ? ' disabled' : ''}></div>${list ? `<div class="lec-att-list">${list}</div>` : ''}</div>`;
    }
    default: {
      const token = AUTOFILL_TOKENS[`${field.entity}.${field.key}`];
      const autofill = token ? ` name="${token}" autocomplete="${token}"` : '';
      return `<input class="field-input${errCls}" id="${id}" type="text"${maxLen}${autofill} value="${escapeHtml(value)}" placeholder="${ph}">`;
    }
  }
}

/**
 * Renders one schema field (label, star, help, control, error) as an HTML string.
 * @param {object} field Schema field.
 * @param {unknown} value UI value.
 * `offer` + `stay` feed the meal grid, `notice` is an info box under the control (issue #277),
 * `allowedSlots` limits the slot options to the lecturer's stay (null = all).
 * @param {{ id: string, errKey: string, lang: 'cs'|'en', error?: string, wsIndex?: number|null, attachments?: object[], isUploading?: boolean, uploadLocked?: boolean, offer?: object, stay?: object, notice?: string, allowedSlots?: Set<string>|null }} ctx
 * @returns {string}
 */
export function renderPortalField(field, value, { id, errKey, lang, error = '', wsIndex = null, attachments = [], isUploading = false, uploadLocked = isUploading, offer = null, stay = null, notice = '', allowedSlots = null }) {
  const wide = WIDE_TYPES.has(field.type) || WIDE_KEYS.has(`${field.entity}.${field.key}`);
  const labelText = `${escapeHtml(loc(field.label, lang))}${field.required ? '<span class="required-star">*</span>' : ''}`;
  const isSingle = ['text', 'textarea', 'number'].includes(field.type);
  const label = isSingle ? `<label class="field-label" for="${id}">${labelText}</label>` : `<span class="field-label">${labelText}</span>`;
  const help = loc(field.help, lang);
  const errBlock = errHtml(errKey, error);
  const control = renderControl(field, value, { id, lang, error, errBlock, wsIndex, attachments, isUploading, uploadLocked, offer, stay, allowedSlots });
  const noticeHtml = notice ? `<p class="lec-notice">${escapeHtml(notice)}</p>` : '';
  const controlWithNotice = noticeHtml && field.type === 'yes_no' ? `<div class="lec-control-with-notice">${control}${noticeHtml}</div>` : `${control}${noticeHtml}`;
  const body = field.type === 'textarea' && field.maxWords ? controlWithNotice : `${controlWithNotice}${errBlock}`;
  return `<div class="field-item${wide ? ' full-width' : ''}" data-err-key="${escapeHtml(errKey)}">${label}${help ? `<p class="lec-field-hint">${escapeHtml(help)}</p>` : ''}${body}</div>`;
}

/**
 * Reads the current UI value of a field from the DOM; returns `undefined` when the DOM has no control.
 * @param {object} field @param {string} id @param {Document} doc
 * @returns {unknown}
 */
export function readFieldFromDom(field, id, doc) {
  const el = doc.getElementById(id);
  if (['text', 'textarea', 'number'].includes(field.type)) return el ? el.value : undefined;
  if (field.type === 'meals') return readMealsFromDom(id, doc);
  if (OPTION_TYPES.has(field.type)) {
    const picked = doc.querySelectorAll?.(`input[name="${id}"]:checked`);
    return picked?.length ? picked[0].value : undefined;
  }
  if (field.type === 'slots') {
    const boxes = doc.querySelectorAll?.(`input[data-slot-of="${id}"]`), note = doc.getElementById(`${id}-note`);
    if (!boxes?.length && !note) return undefined;
    return { selectedSlots: [...(boxes || [])].filter((b) => b.checked).map((b) => b.value), extraNote: note ? note.value : '' };
  }
  if (field.type === 'stay') return readStayFromDom(id, doc);
  if (field.type === 'capacity') return readCapacityFromDom(id, doc);
  if (field.type === 'equipment') {
    const boxes = doc.querySelectorAll?.(`input[data-equip-of="${id}"]`), other = doc.getElementById(`${id}-other`);
    if (!boxes?.length && !other) return undefined;
    return { selectedItems: [...(boxes || [])].filter((b) => b.checked).map((b) => b.value), otherText: other ? other.value : '' };
  }
  return undefined;
}
