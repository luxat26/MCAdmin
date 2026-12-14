// Lecturer Portal UI (/lektori) ↔ real test server round trip for the schema-driven form (issue #172).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDefaultLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { kvGet, kvSet, getCurrentEditionFormId } from '../src/db.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { schemaKeyForForm } from '../src/db/repos/lecturer-portal-schema.repo.js';
import {
  portalState, resetPortalStateForTest, loadPortalSchema, loadSessionByToken, handlePortalSubmit,
} from '../public/js/lecturer.js';
import { parseStay } from '../public/js/lecturer/stay-range.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();
const SCHEMA_KV_KEY = schemaKeyForForm(FORM_ID);

function createMockDom() {
  const domMap = new Map();
  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '', className: '', disabled: false, placeholder: '',
    style: { display: '' }, classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {}, addEventListener() {}, querySelectorAll: () => [],
  });
  for (const id of ['lecProfileContainer', 'lecWorkshopsContainer', 'lecSummaryBox', 'lecErrorBanner', 'lecSubmitBtn']) domMap.set(id, makeEl(id));
  return {
    document: {
      title: '', readyState: 'complete', documentElement: makeEl('html'),
      getElementById: (id) => domMap.get(id) || null, createElement: makeEl, querySelectorAll: () => [], addEventListener() {},
    },
    window: { location: { href: 'http://localhost/lektori', search: '' }, history: { replaceState() {} }, scrollTo() {} },
    localStorage: { getItem: () => null, setItem() {} },
  };
}

describe('Lecturer Portal UI ↔ real server round trip (issue #172)', () => {
  it('default-schema client payload is accepted by /submit; PUT /session after hiding a field keeps its stored answer', async () => {
    const orig = { fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
    Object.assign(globalThis, createMockDom());
    const ip = `10.72.${Date.now() % 250}.${(process.pid % 250) + 1}`;
    globalThis.fetch = (url, init = {}) => orig.fetch(`${BASE}${url}`, { ...init, headers: { ...init.headers, 'X-Forwarded-For': ip } });
    const email = `ui.roundtrip.${Date.now()}@test.local`;
    const originalSchema = kvGet(SCHEMA_KV_KEY, null);
    const readSession = async (token) => (await orig.fetch(`${BASE}/api/lecturer-portal/session?token=${encodeURIComponent(token)}`, {
      headers: { 'X-Requested-With': 'fetch' },
    })).json();
    let session = null;
    try {
      resetPortalStateForTest('cs');
      assert.equal(await loadPortalSchema(), true);
      resetPortalStateForTest('cs', portalState.fields);
      Object.assign(portalState, { mode: 'form', email });
      Object.assign(portalState.lecturer, { name: 'Eva Roundtrip', stay_type: 'Na otočku', stay_duration: parseStay('Pátek – Neděle'), meals_wanted: 'Ano' });
      Object.assign(portalState.workshops[0].values, {
        name: `Roundtrip WS ${Date.now()}`, recording_consent: 'Ano', category: 'Bible gems', interaction_rate: 'High',
        brief_description: 'Krátká anotace', preferred_slots: { selectedSlots: ['Neděle odpoledne', 'Pátek dopoledne'], extraNote: 'po 10:00' },
        note: { selectedItems: ['Projektor'], otherText: 'HDMI' },
      });
      await handlePortalSubmit();
      assert.equal(portalState.formError, '');
      assert.equal(portalState.mode, 'success');
      const token = portalState.token;
      session = await readSession(token);
      const ws = session.workshops[0].data;
      assert.equal(session.lecturer.data.stay_duration, 'Pátek – Neděle');
      assert.equal(session.lecturer.data.meals_wanted, 'Ano');
      assert.equal(ws.preferred_slots, 'Pátek dopoledne, Neděle odpoledne, po 10:00');
      assert.equal(ws.note, 'Projektor; HDMI');
      assert.equal(ws.category, 'Bible gems');
      assert.equal(ws.interaction_rate, 'High');

      const hidden = buildDefaultLecturerPortalSchema();
      hidden.fields.find((f) => f.entity === 'lecturer' && f.key === 'stay_duration').visible = false;
      kvSet(SCHEMA_KV_KEY, hidden);
      resetPortalStateForTest('cs');
      assert.equal(await loadPortalSchema(), true);
      await loadSessionByToken(token);
      assert.equal(portalState.mode, 'form');
      assert.equal('stay_duration' in portalState.lecturer, false);
      assert.deepEqual(portalState.workshops[0].values.preferred_slots, { selectedSlots: ['Pátek dopoledne', 'Neděle odpoledne'], extraNote: 'po 10:00' });
      portalState.lecturer.name = 'Eva Upravená';
      await handlePortalSubmit();
      assert.equal(portalState.formError, '');
      assert.equal(portalState.mode, 'success');
      session = await readSession(token);
      assert.equal(session.lecturer.data.name, 'Eva Upravená');
      assert.equal(session.lecturer.data.stay_duration, 'Pátek – Neděle', 'hidden answer must not be wiped on update');
      assert.equal(session.workshops[0].data.note, 'Projektor; HDMI');
    } finally {
      kvSet(SCHEMA_KV_KEY, originalSchema || buildDefaultLecturerPortalSchema());
      Object.assign(globalThis, orig);
      resetPortalStateForTest('cs');
      for (const w of session?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
      const account = findLecturerAccountByEmail(email, { formId: FORM_ID });
      if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
      if (session?.lecturer?.id) { try { deleteRow('lecturers', session.lecturer.id, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    }
  });
});
