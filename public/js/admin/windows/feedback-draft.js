// =============================================================================
//  Win98 Admin Window: koncept rozepsaného ticketu (ticket #25)
//  Kategorie, předmět, popis i přiložené obrázky se průběžně ukládají do
//  localStorage (klíč podle uživatele) a vydrží zavření okna i obnovení stránky,
//  dokud se ticket neodešle nebo uživatel vše nesmaže.
// =============================================================================

import { adminState, updateAdminState } from '../core/index.js';

const DRAFT_KEY_PREFIX = 'mc_feedback_draft:';
const FIELD_IDS = { category: 'fbInputCategory', subject: 'fbInputSubject', description: 'fbInputDescription' };

const defaultStorage = () => (typeof localStorage !== 'undefined' ? localStorage : null);
const draftKey = () => (adminState.currentUser?.id ? `${DRAFT_KEY_PREFIX}${adminState.currentUser.id}` : '');
const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

/**
 * Uloží aktuální obsah formuláře a přílohy; prázdný formulář koncept smaže.
 * Když se obrázky nevejdou do úložiště, uloží aspoň text.
 * @param {Storage|null} [storage]
 */
export function saveFeedbackDraft(storage = defaultStorage()) {
  const key = draftKey();
  if (!storage || !key) return;
  const draft = {
    category: byId(FIELD_IDS.category)?.value || '',
    subject: byId(FIELD_IDS.subject)?.value || '',
    description: byId(FIELD_IDS.description)?.value || '',
    attachments: Array.isArray(adminState.feedbackDraftAttachments) ? adminState.feedbackDraftAttachments : [],
  };
  try {
    if (!draft.subject.trim() && !draft.description.trim() && !draft.attachments.length) return storage.removeItem(key);
    try {
      storage.setItem(key, JSON.stringify(draft));
    } catch {
      storage.setItem(key, JSON.stringify({ ...draft, attachments: [] }));
    }
  } catch {}
}

/**
 * Vrátí uložený koncept do formuláře a přílohy do `adminState`.
 * Bez konceptu formulář vyprázdní (aby text jednoho uživatele nezůstal dalšímu).
 * @param {Storage|null} [storage]
 */
export function restoreFeedbackDraft(storage = defaultStorage()) {
  const key = draftKey();
  if (!storage || !key) return;
  let draft;
  try { draft = JSON.parse(storage.getItem(key) || 'null') || {}; } catch { return; }
  const category = byId(FIELD_IDS.category);
  if (category && draft.category) category.value = draft.category;
  const subject = byId(FIELD_IDS.subject);
  if (subject) subject.value = String(draft.subject || '');
  const description = byId(FIELD_IDS.description);
  if (description) description.value = String(draft.description || '');
  updateAdminState({ feedbackDraftAttachments: Array.isArray(draft.attachments) ? draft.attachments : [] });
}

/** Napojí průběžné ukládání na pole formuláře (jen jednou). */
export function bindFeedbackDraftInputs() {
  for (const id of Object.values(FIELD_IDS)) {
    const el = byId(id);
    if (!el || el.dataset?.draftBound) continue;
    if (el.dataset) el.dataset.draftBound = '1';
    el.addEventListener?.('input', () => saveFeedbackDraft());
    el.addEventListener?.('change', () => saveFeedbackDraft());
  }
}
