// #266: smazané číslo přihlášky (seq_id) se nesmí znovu přidělit ani zdvojit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  db,
  createForm,
  deleteForm,
  insertRegistration,
  getRegistration,
  deleteRegistration,
  restoreRegistration,
} from '../src/db.js';
import { ensureUniqueSeqIndex } from '../src/db/migrations.js';
import { planOneWayTabSync } from '../src/sheets.js';

const person = (n) => ({ first_name: `Seq${n}`, last_name: 'Test', email: `seq${n}.${Date.now()}@example.com` });
const seqCount = (formId, seq) =>
  db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE form_id = ? AND seq_id = ?').get(formId, seq).n;

test('seq_id: smazané nejvyšší číslo se znovu nepřidělí a obnova nevytvoří duplicitu', async (t) => {
  const formId = createForm({ slug: `seq-reuse-${Date.now()}`, title: `Seq reuse ${Date.now()}` });
  t.after(() => {
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(formId);
    try { deleteForm(formId); } catch {}
  });

  const r1 = insertRegistration(person(1), { formId });
  const r2 = insertRegistration(person(2), { formId });
  assert.equal(getRegistration(r1).seq_id, 1);
  assert.equal(getRegistration(r2).seq_id, 2);

  await t.test('po smazání #2 dostane nová přihláška #3, ne znovu #2', () => {
    const snapshot = getRegistration(r2);
    deleteRegistration(r2);
    const r3 = insertRegistration(person(3), { formId });
    assert.equal(getRegistration(r3).seq_id, 3);

    // Starší data: #2 mezitím dostal někdo jiný (přiděleno před opravou).
    const legacy = insertRegistration(person(4), { formId, seqId: 2 });
    const restored = restoreRegistration(snapshot);
    assert.equal(restored.id, snapshot.id);
    assert.ok(getRegistration(legacy), 'obnova nesmí přepsat jiný záznam');
    assert.equal(seqCount(formId, 2), 1, 'číslo #2 smí mít jen jeden záznam');
    assert.notEqual(restored.seq_id, 2);
    assert.equal(seqCount(formId, restored.seq_id), 1);
  });
});

test('Sheets: živý řádek se nesmaže kvůli tombstonu ani interní ID jiného ročníku', () => {
  const cols = [{ key: 'first_name', label: 'Jméno' }];
  const plan = planOneWayTabSync({
    header: ['ID', 'Jméno'],
    rows: [['ID', 'Jméno'], ['7', 'Živý'], ['8', 'Smazaný']],
    formRecs: [{ id: 120, seq_id: 7, first_name: 'Živý' }],
    columns: cols,
    deletedGlobalIds: new Set([7]),
    deletedSeqSet: new Set([7, 8]),
    isPrimaryForm: true,
    tabName: 'Registrace',
  });
  assert.deepEqual(plan.rowsToDelete, [2], 'smazat jen řádek #8 bez živého záznamu');
  assert.equal(plan.toAppend.length, 0, 'řádek #7 se nesmí znovu připojit');
});

test('ensureUniqueSeqIndex(): index jen nad čistými daty, duplicity nahlásí', () => {
  const mem = new DatabaseSync(':memory:');
  try {
    mem.exec('CREATE TABLE registrations (id INTEGER PRIMARY KEY, form_id INTEGER, seq_id INTEGER)');
    mem.exec('INSERT INTO registrations (form_id, seq_id) VALUES (1, 1), (1, 2), (1, 2), (2, 1)');
    const dirty = ensureUniqueSeqIndex(mem);
    assert.equal(dirty.created, false);
    assert.deepEqual(dirty.duplicates, [{ form_id: 1, seq_id: 2, n: 2 }]);

    mem.exec('DELETE FROM registrations WHERE id = 3');
    assert.equal(ensureUniqueSeqIndex(mem).created, true);
    assert.throws(() => mem.exec('INSERT INTO registrations (form_id, seq_id) VALUES (1, 2)'), /UNIQUE/);
    assert.equal(ensureUniqueSeqIndex(mem).created, true, 'opakované volání je idempotentní');
  } finally {
    mem.close();
  }
});
