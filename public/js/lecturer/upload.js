// ==========================================================================
//  Lecturer Portal – attachment upload (photo compression, workshop PDFs)
// ==========================================================================

import { MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, t } from './i18n.js';
import { compressImageFile, readFileAsDataUrl, extractDataUrlParts } from './image-utils.js';
import { portalState, portalFetch, PHOTO_KEY, ATT_KEY } from './state.js';

const PHOTO_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const WS_ATT_MIMES = new Set(['application/pdf']);
const MIME_BY_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;

/** File type; mobile and cloud pickers often report none, then the extension decides (the server checks the content). @param {File} file @returns {string} */
export function fileMimeType(file) {
  const type = String(file?.type || '').toLowerCase();
  if (type && type !== 'application/octet-stream') return type;
  return MIME_BY_EXT[/\.([a-z]+)$/i.exec(String(file?.name || '').trim())?.[1].toLowerCase()] || type;
}

/** Runs `work(signal)`, but gives up after UPLOAD_TIMEOUT_MS, so a stuck upload cannot block the form. */
async function withTimeout(work, lang) {
  const ctrl = new AbortController();
  let timer;
  const expired = new Promise((_, rej) => { timer = setTimeout(() => { rej(new Error(t(lang, 'attTimeoutError'))); ctrl.abort(); }, UPLOAD_TIMEOUT_MS); });
  try { return await Promise.race([work(ctrl.signal), expired]); } finally { clearTimeout(timer); }
}

/** Validates, compresses images, and uploads a staged attachment without ownerRowId. @param {File} file @param {{ ownerSlug: 'lecturers'|'workshops', wsIndex?: number|null }} [options={}] @returns {Promise<object>} */
export async function uploadAttachmentFile(file, { ownerSlug, wsIndex = null } = {}) {
  const lang = portalState.lang, rawMime = fileMimeType(file), ws = portalState.workshops[wsIndex];
  if (ownerSlug === 'lecturers' && !PHOTO_MIMES.has(rawMime)) throw new Error(t(lang, 'profPhotoTypeError'));
  if (ownerSlug === 'workshops') {
    if (!ws) throw new Error(t(lang, 'errGenericNetwork'));
    if ((ws.values[ATT_KEY] || []).length >= MAX_WORKSHOP_ATTACHMENTS) throw new Error(t(lang, 'wsAttLimitError'));
    if (!WS_ATT_MIMES.has(rawMime)) throw new Error(t(lang, 'wsAttTypeError'));
  }
  const { res, previewDataUrl } = await withTimeout((signal) => sendAttachment(file, { ownerSlug, mimeType: rawMime, lang, signal }), lang);
  const att = res.attachment;
  if (!att?.id) throw new Error(t(lang, 'errGenericNetwork')); // response cut off
  portalState.attachmentsById.set(att.id, { ...att, claimToken: res.claimToken, previewDataUrl });
  if (ownerSlug === 'lecturers') portalState.lecturer[PHOTO_KEY] = att.id;
  else ws.values[ATT_KEY] = [...new Set([...(ws.values[ATT_KEY] || []), att.id])]; // the card itself: its index may have changed meanwhile
  return att;
}

async function sendAttachment(file, { ownerSlug, mimeType, lang, signal }) {
  let payload, previewDataUrl = '';
  if (mimeType === 'application/pdf') {
    if ((Number(file.size) || 0) > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    const parsed = extractDataUrlParts(await readFileAsDataUrl(file, lang));
    if (parsed.sizeBytes > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    payload = { ownerSlug, filename: file.name || 'document.pdf', mimeType: 'application/pdf', dataBase64: parsed.base64 };
  } else {
    const comp = await compressImageFile(file, { lang, mimeType });
    if (comp.sizeBytes > MAX_ATTACHMENT_BYTES) throw new Error(t(lang, 'attSizeError'));
    previewDataUrl = comp.dataUrl;
    payload = { ownerSlug, filename: comp.filename, mimeType: comp.mimeType, dataBase64: comp.dataBase64 };
  }
  const res = await portalFetch('/api/lecturer-portal/attachments', { method: 'POST', body: payload, signal });
  return { res, previewDataUrl };
}
