// Lektorský portál: preferované časy jen ve dnech pobytu lektora na otočku (zpětná vazba P2 a).
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, getCurrentEditionFormId } from '../src/db.js';
import { STAY_TYPE_FULL, STAY_TYPE_SHORT, dropSlotsOutsideStay, parseStayText, slotsWithinStay } from '../src/domain/lecturer-stay.js';
import { buildDefaultLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { eventDays } from '../src/domain/edition-days.js';
import { deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteLecturerAccount, findLecturerAccountByEmail } from '../src/db/repos/lecturer-portal.repo.js';
import { renderPortalField } from '../public/js/lecturer/schema-fields.js';
import { parseStay } from '../public/js/lecturer/stay-range.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const DAYS = eventDays('2027-03-25', '2027-03-29'); // čt–po
const SLOTS = buildDefaultLecturerPortalSchema().fields.find((f) => f.key === 'preferred_slots');
const allowed = (stayText) => [...(slotsWithinStay({ options: SLOTS.options, days: DAYS, stay: parseStayText(stayText) }) || [])];

test('L0: sloty jen ve dnech a částech dne pobytu', () => {
  assert.deepEqual(allowed('pá 26. 3. 2027 odpoledne – so 27. 3. 2027 večer'), ['Pátek odpoledne', 'Sobota dopoledne']);
  assert.deepEqual(allowed('so 27. 3. 2027 – ne 28. 3. 2027 dopoledne'), ['Sobota dopoledne', 'Neděle dopoledne']);
  assert.deepEqual(allowed('čt 25. 3. 2027 večer – po 29. 3. 2027'), SLOTS.options.map((o) => o.value));
  assert.equal(slotsWithinStay({ options: SLOTS.options, days: [], stay: parseStayText('pá 26. 3. 2027 – pá 26. 3. 2027') }), null, 'bez dat akce bez omezení');
  assert.equal(slotsWithinStay({ options: SLOTS.options, days: DAYS, stay: parseStayText('') }), null, 'bez termínu bez omezení');
  const odd = slotsWithinStay({ options: [{ value: 'Kdykoli' }, { value: 'Neděle večer' }], days: DAYS, stay: parseStayText('pá 26. 3. 2027 – so 27. 3. 2027') });
  assert.deepEqual([...odd], ['Kdykoli'], 'slot bez dne akce zůstává');
});

test('L0: z uloženého textu zmizí jen sloty mimo pobyt, poznámka zůstane', () => {
  const set = new Set(['Pátek odpoledne']);
  assert.equal(dropSlotsOutsideStay('Pátek dopoledne, pátek odpoledne, Sunday morning, jen po 10:00', SLOTS.options, set), 'pátek odpoledne, jen po 10:00');
  assert.equal(dropSlotsOutsideStay('Pátek dopoledne', SLOTS.options, null), 'Pátek dopoledne');
  assert.deepEqual(parseStay('pá 26. 3. 2027 odpoledne – so 27. 3. 2027'), { from: '2027-03-26', fromPart: 'odpoledne', to: '2027-03-27', toPart: '', legacy: '' });
});

test('UI: zaškrtávání nabídne jen povolené sloty', () => {
  const value = { selectedSlots: ['Pátek dopoledne', 'Sobota dopoledne'], extraNote: '' };
  const html = renderPortalField(SLOTS, value, { id: 'ws', errKey: 'ws.0.preferred_slots', lang: 'cs', allowedSlots: new Set(['Sobota dopoledne']) });
  assert.match(html, /value="Sobota dopoledne" checked/);
  assert.doesNotMatch(html, /Pátek dopoledne|Neděle/);
  const all = renderPortalField(SLOTS, value, { id: 'ws', errKey: 'ws.0.preferred_slots', lang: 'cs' });
  assert.equal((all.match(/data-slot-of=/g) || []).length, SLOTS.options.length);
});

test('API: submit zahodí preferované časy mimo pobyt na otočku, u celého MC je nechá', async (t) => {
  const formId = getCurrentEditionFormId();
  const before = db.prepare('SELECT event_start, event_end FROM forms WHERE id = ?').get(formId);
  tx(() => db.prepare('UPDATE forms SET event_start = ?, event_end = ? WHERE id = ?').run('2027-03-25', '2027-03-29', formId));
  t.after(() => tx(() => db.prepare('UPDATE forms SET event_start = ?, event_end = ? WHERE id = ?').run(before.event_start, before.event_end, formId)));
  const stamp = Date.now();
  const ip = `10.78.${stamp % 250}.${(process.pid % 250) + 1}`;
  const submit = (email, lecturer) => fetch(`${BASE}/api/lecturer-portal/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-Forwarded-For': ip },
    body: JSON.stringify({ email, lang: 'cs', website: '', lecturer, workshops: [{ name: `Sloty WS ${email}`, recording_consent: 'Ano', preferred_slots: 'Pátek dopoledne, Sobota dopoledne, Neděle odpoledne, jen ráno' }] }),
  });
  const cases = [
    [`slots.short.${stamp}@test.local`, { name: 'Lektor Sloty', stay_type: STAY_TYPE_SHORT, stay_duration: 'pá 26. 3. 2027 odpoledne – so 27. 3. 2027 večer' }, 'Sobota dopoledne, jen ráno'],
    [`slots.full.${stamp}@test.local`, { name: 'Lektor Sloty', stay_type: STAY_TYPE_FULL }, 'Pátek dopoledne, Sobota dopoledne, Neděle odpoledne, jen ráno'],
  ];
  for (const [email, lecturer, expected] of cases) {
    let created = null;
    try {
      const res = await submit(email, lecturer);
      created = await res.json();
      assert.equal(res.status, 200, JSON.stringify(created));
      assert.equal(created.workshops[0].data.preferred_slots, expected);
    } finally {
      for (const w of created?.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
      const account = findLecturerAccountByEmail(email, { formId });
      if (account) { try { deleteLecturerAccount(account.id, { actor: 'Test cleanup' }); } catch {} }
      if (created?.lecturer?.id) { try { deleteRow('lecturers', created.lecturer.id, 'Test cleanup', { formId }); } catch {} }
    }
  }
});
