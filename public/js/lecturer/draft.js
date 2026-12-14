// ==========================================================================
//  Lecturer Portal – unsent form draft in localStorage (survives refresh / lost connection)
// ==========================================================================

import { emptyFieldValue } from './schema-fields.js';

export const DRAFT_STORAGE_KEY = 'mc_lecturer_draft';
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DRAFT_VERSION = 1;

const storageOf = (storage) => storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
const usedAttachmentIds = (lecturer, workshops) => new Set([
  Number(lecturer?.photo_attachment_id) || 0,
  ...workshops.flatMap((ws) => (Array.isArray(ws.values?.attachment_ids) ? ws.values.attachment_ids : []).map(Number)),
].filter((id) => id > 0));

/**
 * Builds a JSON-safe draft of the portal form (attachment previews are not stored, only metadata).
 * @param {{ email: string, isEditMode: boolean, lecturer: object, workshops: object[], attachmentsById: Map<number, object> }} state
 * @param {number} [now=Date.now()]
 */
export function buildDraft({ email, isEditMode, lecturer, workshops, attachmentsById, draftBase = '' }, now = Date.now()) {
  const ids = usedAttachmentIds(lecturer, workshops);
  const attachments = [...ids].map((id) => attachmentsById?.get(id)).filter(Boolean)
    .map(({ previewDataUrl: _preview, ...meta }) => meta);
  return {
    v: DRAFT_VERSION, savedAt: now, email: String(email || '').trim().toLowerCase(), mode: isEditMode ? 'edit' : 'new', base: isEditMode ? draftBase : '',
    lecturer, workshops: workshops.map((ws) => ({ id: ws.id || null, archived: Boolean(ws.archived), values: ws.values })), attachments,
  };
}

/** Stores the draft; a full or blocked storage is ignored. @returns {boolean} */
export function saveDraft(draft, storage) {
  try { storageOf(storage)?.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft)); return true; } catch { return false; }
}

/** Removes the stored draft. */
export function clearDraft(storage) {
  try { storageOf(storage)?.removeItem?.(DRAFT_STORAGE_KEY); } catch {}
}

/**
 * Returns the stored draft for the given mode (and e-mail / server version, when given), or null when missing, expired, foreign or stale.
 * @param {{ mode: 'new'|'edit', email?: string, base?: string }} match
 * @param {{ storage?: Storage, now?: number }} [options={}]
 */
export function readDraft({ mode, email, base }, { storage, now = Date.now() } = {}) {
  let draft = null;
  try { draft = JSON.parse(storageOf(storage)?.getItem(DRAFT_STORAGE_KEY) || 'null'); } catch { return null; }
  if (!draft || draft.v !== DRAFT_VERSION || draft.mode !== mode || !draft.email || !Array.isArray(draft.workshops)) return null;
  if (!(now - Number(draft.savedAt) < DRAFT_TTL_MS)) return null;
  if (email !== undefined && draft.email !== String(email || '').trim().toLowerCase()) return null;
  if (base !== undefined && draft.base !== base) return null; // saved elsewhere (other device, admin) since the draft was taken
  return draft;
}

/** Short fingerprint of the saved lecturer + workshops in a session payload (edit drafts apply only to the same server version). */
export function sessionSignature(data) {
  const shared = (Array.isArray(data?.attachments) ? data.attachments : []).filter((a) => a?.sharedWithParticipants).map((a) => a.id);
  const json = JSON.stringify({
    l: data?.lecturer?.data ?? null,
    w: (Array.isArray(data?.workshops) ? data.workshops : []).map((ws) => [ws.id ?? null, Boolean(ws.archived), ws.data ?? null]),
    ...(shared.length ? { s: shared } : {}), // Kiosk sharing (#322); omitted when empty so older drafts stay valid
  });
  let hash = 5381;
  for (let i = 0; i < json.length; i++) hash = ((hash * 33) ^ json.charCodeAt(i)) >>> 0;
  return `${json.length}:${hash.toString(36)}`;
}

/** Maps stored values onto the current schema fields of one entity (removed fields are dropped, new ones empty). */
export function draftValues(fields, entity, stored) {
  const src = stored && typeof stored === 'object' ? stored : {};
  return Object.fromEntries(fields.filter((f) => f.entity === entity)
    .map((f) => [f.key, Object.prototype.hasOwnProperty.call(src, f.key) ? src[f.key] : emptyFieldValue(f)]));
}

/**
 * Turns a stored draft into portal state parts; stored attachment metadata is added to `attachmentsById` (without previews),
 * known attachments only take over the unsaved „share with participants“ choice.
 * @returns {{ email: string, lecturer: object, workshops: object[] }}
 */
export function restoreDraft(fields, draft, attachmentsById) {
  for (const att of draft.attachments || []) {
    const known = attachmentsById.get(att.id);
    if (known) { if ('sharedWithParticipants' in att) known.sharedWithParticipants = Boolean(att.sharedWithParticipants); }
    else attachmentsById.set(att.id, { ...att, previewDataUrl: '' });
  }
  return {
    email: draft.email,
    lecturer: draftValues(fields, 'lecturer', draft.lecturer),
    workshops: draft.workshops.map((ws) => ({ id: ws.id || null, archived: Boolean(ws.archived), values: draftValues(fields, 'workshop', ws.values) })),
  };
}
