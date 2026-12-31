// ==========================================================================
//  Lecturer Portal – shared state, DOM helpers, API fetch & draft persistence
// ==========================================================================

import { normalizeLang, t } from './i18n.js';
import { emptyFieldValue } from './schema-fields.js';
import { emptyStayOffer, visibleLecturerFields } from './stay-plan.js';
import { buildDraft, saveDraft } from './draft.js';

// Fixed columns of the special field types (see src/domain/lecturer-portal-schema.js).
export const PHOTO_KEY = 'photo_attachment_id';
export const ATT_KEY = 'attachment_ids';

export const valuesFor = (fields, entity, pick) => Object.fromEntries(fields.filter((f) => f.entity === entity).map((f) => [f.key, pick(f)]));

export const createEmptyLecturer = (fields, lang = 'cs') => {
  const values = valuesFor(fields, 'lecturer', emptyFieldValue);
  if ('lang' in values) values.lang = normalizeLang(lang);
  return values;
};

// Answers live in `values` so a schema key can never clash with `id` / `archived`.
export const createEmptyWorkshop = (fields) => ({ id: null, archived: false, values: valuesFor(fields, 'workshop', emptyFieldValue) });

const createInitialState = (lang = 'cs', fields = []) => ({
  lang: normalizeLang(lang), fields, stayOffer: emptyStayOffer(), schemaError: false, isClosed: false, mode: 'lookup', isEditMode: false, token: '', editUrl: '', email: '', emailSent: false,
  lecturer: createEmptyLecturer(fields, lang), workshops: [createEmptyWorkshop(fields)], attachmentsById: new Map(),
  lookupError: '', recoveryError: '', formError: '', fieldErrors: {}, tokenErrorIsPastEdition: false,
  isSubmitting: false, isLookingUp: false, isRecovering: false, isUploadingPhoto: false, draftDirty: false, draftBase: '',
});

export const portalState = createInitialState('cs');
portalState.mode = 'loading';

/** Resets portalState for isolated tests. @param {'cs'|'en'} [lang='cs'] @param {object[]} [fields=[]] Visible schema fields. */
export function resetPortalStateForTest(lang = 'cs', fields = []) { Object.assign(portalState, createInitialState(lang, fields)); }

/** True while the photo or a file of any present workshop card is being uploaded (`ws.isUploading` lives on the card, so it survives index changes). */
export const isUploadingFile = () => portalState.isUploadingPhoto || portalState.workshops.some((ws) => ws.isUploading);

export const fieldsOf = (entity) => portalState.fields.filter((f) => f.entity === entity);
export const shownLecturerFields = () => visibleLecturerFields(fieldsOf('lecturer'), portalState.lecturer); // full stay hides accommodation and meals (#277)
export const fieldDomId = (wsIndex, key) => `lec-${wsIndex === null ? 'lecturer' : `ws${wsIndex}`}-${key}`;
export const fieldErrKey = (wsIndex, key) => (wsIndex === null ? `lecturer.${key}` : `ws.${wsIndex}.${key}`);

/** Sends JSON HTTP request to `/api/lecturer-portal/*` with required CSRF header. @param {string} url @param {{ method?: string, body?: unknown, signal?: AbortSignal }} [options={}] @returns {Promise<any>} */
export async function portalFetch(url, { method = 'GET', body = undefined, signal = undefined } = {}) {
  const headers = { 'X-Requested-With': 'fetch' };
  const init = { method, headers, signal };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(url, init).catch(() => { throw new Error(t(portalState.lang, 'errGenericNetwork')); }); // browser messages are English
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.code === 'PORTAL_CLOSED' ? t(portalState.lang, 'portalClosed') : (data?.error || t(portalState.lang, 'errGenericNetwork')));
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
export const setElText = (id, txt) => { const el = byId(id); if (el) el.textContent = txt; };

/** Stores unsent form answers in localStorage once the lecturer changed something (survives refresh / lost connection). */
export function persistDraft() {
  if (!portalState.draftDirty || portalState.mode !== 'form' || !portalState.email) return;
  saveDraft(buildDraft(portalState));
}
