// ==========================================================================
//  Lecturer Portal – attachment upload (photo compression, workshop PDFs)
// ==========================================================================

import { MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, t } from './i18n.js';
import { compressImageFile, readFileAsDataUrl, extractDataUrlParts } from './image-utils.js';
import { portalState, portalFetch, PHOTO_KEY, ATT_KEY } from './state.js';

const PHOTO_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const WS_ATT_MIMES = new Set(['application/pdf']);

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
  portalState.attachmentsById.set(att.id, { ...att, claimToken: res.claimToken, previewDataUrl });
  if (ownerSlug === 'lecturers') portalState.lecturer[PHOTO_KEY] = att.id;
  else if (portalState.workshops[wsIndex]) {
    const values = portalState.workshops[wsIndex].values;
    values[ATT_KEY] = [...new Set([...(values[ATT_KEY] || []), att.id])];
  }
  return att;
}
