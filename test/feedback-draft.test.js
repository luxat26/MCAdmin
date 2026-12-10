import test from 'node:test';
import assert from 'node:assert/strict';
import { adminState, updateAdminState } from '../public/js/admin/core/state.js';
import { saveFeedbackDraft, restoreFeedbackDraft } from '../public/js/admin/windows/feedback-draft.js';

const IMG = { name: 'a.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAAA' };

function memoryStorage({ maxLen = Infinity } = {}) {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { if (String(v).length > maxLen) throw new Error('QuotaExceededError'); map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function withFakeForm(fn) {
  const prevDoc = globalThis.document;
  const prevUser = adminState.currentUser;
  const fields = { fbInputCategory: { value: 'idea' }, fbInputSubject: { value: '' }, fbInputDescription: { value: '' } };
  globalThis.document = { getElementById: (id) => fields[id] || null };
  updateAdminState({ currentUser: { id: 7 }, feedbackDraftAttachments: [] });
  try { return fn(fields); } finally {
    globalThis.document = prevDoc;
    updateAdminState({ currentUser: prevUser, feedbackDraftAttachments: [] });
  }
}

test('Koncept ticketu: text, kategorie i obrázky přežijí obnovení (ticket #25)', () => withFakeForm((fields) => {
  const storage = memoryStorage();
  fields.fbInputCategory.value = 'bug';
  fields.fbInputSubject.value = 'Předmět';
  fields.fbInputDescription.value = 'Popis chyby';
  updateAdminState({ feedbackDraftAttachments: [IMG] });
  saveFeedbackDraft(storage);
  assert.ok(storage.map.has('mc_feedback_draft:7'));

  fields.fbInputCategory.value = 'idea';
  fields.fbInputSubject.value = '';
  fields.fbInputDescription.value = '';
  updateAdminState({ feedbackDraftAttachments: [] });
  restoreFeedbackDraft(storage);
  assert.equal(fields.fbInputCategory.value, 'bug');
  assert.equal(fields.fbInputSubject.value, 'Předmět');
  assert.equal(fields.fbInputDescription.value, 'Popis chyby');
  assert.deepEqual(adminState.feedbackDraftAttachments, [IMG]);
}));

test('Koncept ticketu: prázdný formulář (odesláno / smazáno) koncept odstraní', () => withFakeForm((fields) => {
  const storage = memoryStorage();
  fields.fbInputSubject.value = 'Něco';
  saveFeedbackDraft(storage);
  fields.fbInputSubject.value = '';
  saveFeedbackDraft(storage);
  assert.equal(storage.map.size, 0);
}));

test('Koncept ticketu: když se obrázky nevejdou, uloží se aspoň text', () => withFakeForm((fields) => {
  const storage = memoryStorage({ maxLen: 200 });
  fields.fbInputSubject.value = 'Text';
  updateAdminState({ feedbackDraftAttachments: [{ ...IMG, dataUrl: `data:image/jpeg;base64,${'A'.repeat(500)}` }] });
  saveFeedbackDraft(storage);
  const saved = JSON.parse(storage.map.get('mc_feedback_draft:7'));
  assert.equal(saved.subject, 'Text');
  assert.deepEqual(saved.attachments, []);
}));

test('Koncept ticketu: jiný uživatel nedostane cizí rozepsaný text', () => withFakeForm((fields) => {
  const storage = memoryStorage();
  fields.fbInputSubject.value = 'Cizí text';
  saveFeedbackDraft(storage);
  updateAdminState({ currentUser: { id: 8 } });
  restoreFeedbackDraft(storage);
  assert.equal(fields.fbInputSubject.value, '');
}));
