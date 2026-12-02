import test from 'node:test';
import assert from 'node:assert/strict';
import { getCurrentEditionFormId } from '../src/db.js';
import { createRow, deleteRow, setRowArchived } from '../src/db/repos/catalog-rows.repo.js';
import { buildPublicProgram } from '../src/domain/public-program.js';

const EDITION_FORM_ID = getCurrentEditionFormId();

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';
const PRIVATE_KEYS = ['note', 'stay_duration', 'meals_wanted', 'programme_detail', 'recording_consent', 'desired_capacity', 'attachment_ids', 'email', 'token'];

test('buildPublicProgram vrací jen povolená pole a vynechává archivované řádky', () => {
  const catalogs = {
    blocks: { rows: [{ id: 1, data: { code: 'B1', day: 'Sobota', part: 'Dopoledne', time: '10:00' } }] },
    rooms: { rows: [{ id: 2, data: { code: 'R1', name: 'Velký sál', location: 'Přízemí' } }] },
    lecturers: { rows: [
      { id: 3, data: { name: 'Jana', note: 'tajné', stay_duration: 'celý víkend', meals_wanted: 'Ano', photo_attachment_id: 7 } },
      { id: 4, archived: true, data: { name: 'Archivovaný lektor' } },
    ] },
    workshops: { rows: [
      { id: 5, data: {
        name: 'Modlitba', lecturers: [3, 4], category: 'Lifestyle', brief_description: 'O modlitbě',
        interaction_rate: 'High', target_audience: 'Mládež', what_to_bring: 'Bibli',
        note: 'HDMI', programme_detail: 'interní', recording_consent: 'Ne', desired_capacity: '30', attachment_ids: '9',
      } },
      { id: 6, archived: true, data: { name: 'Zrušený workshop' } },
      { id: 8, data: { name: '   ' } },
    ] },
    workshop_terms: { rows: [
      { id: 10, data: { block: 1, workshop: 5, room: 2, capacity: 30 } },
      { id: 11, archived: true, data: { block: 1, workshop: 5 } },
    ] },
  };

  const program = buildPublicProgram(catalogs, { baseUrl: 'https://mc.example' });
  assert.equal(program.workshops.length, 1);
  assert.deepEqual(program.workshops[0], {
    id: 5,
    name: 'Modlitba',
    category: 'Lifestyle',
    description: 'O modlitbě',
    interactionRate: 'High',
    targetAudience: 'Mládež',
    whatToBring: 'Bibli',
    lecturers: [{ id: 3, name: 'Jana', photoUrl: 'https://mc.example/api/public/catalog-attachments/7' }],
    terms: [{ day: 'Sobota', part: 'Dopoledne', time: '10:00', room: 'Velký sál', roomLocation: 'Přízemí' }],
  });
  const json = JSON.stringify(program);
  for (const secret of ['tajné', 'celý víkend', 'HDMI', 'interní', 'Archivovaný', 'Zrušený']) {
    assert.equal(json.includes(secret), false, `Odpověď nesmí obsahovat „${secret}“`);
  }
});

test('buildPublicProgram řadí termíny podle dne a bloku, místnost bez názvu nahradí označením', () => {
  const catalogs = {
    blocks: { rows: [
      { id: 1, data: { day: 'Sobota', time: '16:00' } },
      { id: 2, data: { day: 'Neděle', time: '09:00' } },
      { id: 3, data: { day: 'Pátek', time: '18:00' } },
      { id: 4, data: { day: 'Sobota', time: '10:00' } },
      { id: 5, archived: true, data: { day: 'Pátek', time: '08:00' } },
    ] },
    rooms: { rows: [{ id: 9, data: { code: 'R9' } }] },
    workshops: { rows: [{ id: 7, data: { name: 'W' } }] },
    workshop_terms: { rows: [1, 2, 3, 4, 5].map((block) => ({ id: 20 + block, data: { block, workshop: 7, room: 9 } })) },
  };
  const [ws] = buildPublicProgram(catalogs).workshops;
  assert.deepEqual(ws.terms.map((t) => `${t.day} ${t.time}`), ['Pátek 18:00', 'Sobota 16:00', 'Sobota 10:00', 'Neděle 09:00']);
  assert.equal(ws.terms[0].room, 'R9');
});

test('GET /api/program: 401 bez tokenu, 200 jen s povolenými poli', async () => {
  const token = process.env.PROGRAM_API_TOKEN;
  assert.ok(token && token.length >= 16, 'Test runner musí nastavit PROGRAM_API_TOKEN');
  const stamp = `${Date.now()}`;
  const created = [];
  const make = (slug, data) => {
    const row = createRow(slug, data, 'Test', { formId: EDITION_FORM_ID });
    created.unshift([slug, row.id]);
    return row;
  };

  try {
    const block = make('blocks', { code: `PB${stamp}`, day: 'Sobota', time: '14:00' });
    const lecturer = make('lecturers', { name: `Lektor ${stamp}`, note: `soukromé ${stamp}`, stay_duration: `pobyt ${stamp}` });
    const workshop = make('workshops', {
      name: `Workshop ${stamp}`, lecturers: [lecturer.id], category: 'Hands on', brief_description: 'Popis pro web',
      programme_detail: `interní program ${stamp}`, note: `technika ${stamp}`,
    });
    make('workshop_terms', { block: block.id, workshop: workshop.id });
    const archived = make('workshops', { name: `Archivovaný ${stamp}` });
    setRowArchived('workshops', archived.id, true, 'Test', { formId: EDITION_FORM_ID });

    const noToken = await fetch(`${BASE}/api/program`);
    assert.equal(noToken.status, 401);
    const badToken = await fetch(`${BASE}/api/program`, { headers: { Authorization: 'Bearer wrong-token-0123456789abcdef' } });
    assert.equal(badToken.status, 401);

    const res = await fetch(`${BASE}/api/program`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    const ws = body.workshops.find((w) => w.id === workshop.id);
    assert.ok(ws, 'Nový workshop musí být v přehledu');
    assert.equal(ws.description, 'Popis pro web');
    assert.deepEqual(ws.lecturers.map((l) => l.name), [`Lektor ${stamp}`]);
    assert.deepEqual(ws.terms.map((t) => t.time), ['14:00']);
    assert.equal(body.workshops.some((w) => w.id === archived.id), false, 'Archivovaný workshop se nesmí poslat');

    const text = JSON.stringify(body);
    for (const secret of [`soukromé ${stamp}`, `pobyt ${stamp}`, `interní program ${stamp}`, `technika ${stamp}`]) {
      assert.equal(text.includes(secret), false, `Odpověď nesmí obsahovat „${secret}“`);
    }
    for (const w of body.workshops) {
      for (const key of PRIVATE_KEYS) assert.equal(Object.hasOwn(w, key), false, `Workshop nesmí mít klíč ${key}`);
    }
  } finally {
    for (const [slug, id] of created) {
      try { deleteRow(slug, id, 'Test', { formId: EDITION_FORM_ID }); } catch { /* úklid je best-effort */ }
    }
  }
});
