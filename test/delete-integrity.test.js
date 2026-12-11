import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, insertRegistration, deleteRegistration, audit, revertAuditAction } from '../src/db.js';
import { clearAllAuditLogs } from '../src/db/repos/audit.repo.js';

function regData(first) {
  return { first_name: first, last_name: 'Integrita', email: `${first.toLowerCase()}@test.local` };
}

test('Smazání ročníku zapíše snapshot a tombstone každé registrace a obnovu odmítne (#272)', () => {
  const form = { id: Number(createForm({ title: `Integrita ${Date.now()}` })) };
  const regIds = [insertRegistration(regData('Alfa'), { formId: form.id }), insertRegistration(regData('Beta'), { formId: form.id })]
    .map((r) => Number(r?.id ?? r));
  deleteForm(form.id, { actor: 'Test' });

  for (const id of regIds) {
    assert.ok(db.prepare('SELECT 1 FROM deleted_registrations WHERE id = ?').get(id), `tombstone #${id}`);
    const snap = db.prepare("SELECT * FROM audit_log WHERE action = 'delete' AND registration_id = ? ORDER BY id DESC").get(id);
    assert.ok(snap?.old_value, `snapshot #${id}`);
    assert.equal(JSON.parse(snap.old_value).form_id, form.id);
    assert.throws(() => revertAuditAction(snap.id, 'Test'), /smazán/);
    assert.equal(db.prepare('SELECT 1 FROM registrations WHERE id = ?').get(id), undefined);
  }
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'form_delete' AND note LIKE ?").get(`%#${form.id}:%`));
});

test('„Smazat vše“ v audit logu ponechá snapshoty obnovitelných smazaných registrací (#272)', () => {
  const reg = insertRegistration(regData('Gama'));
  const id = Number(reg?.id ?? reg);
  const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
  deleteRegistration(id);
  audit({ actor: 'Test', action: 'delete', registrationId: id, oldValue: JSON.stringify(rec), note: 'test' });
  audit({ actor: 'Test', action: 'update', registrationId: id, field: 'phone', oldValue: '1', newValue: '2' });

  clearAllAuditLogs();

  const left = db.prepare('SELECT action, registration_id FROM audit_log').all();
  assert.ok(left.length >= 1);
  assert.ok(left.every((r) => r.action === 'delete'), 'zůstanou jen snapshoty smazaných');
  const snap = db.prepare("SELECT id FROM audit_log WHERE action = 'delete' AND registration_id = ?").get(id);
  assert.ok(snap, 'snapshot smazané registrace zůstal');
  revertAuditAction(snap.id, 'Test');
  assert.ok(db.prepare('SELECT 1 FROM registrations WHERE id = ?').get(id), 'registrace jde po promazání logu obnovit');
  db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
});
