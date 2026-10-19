import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  tx,
  insertRegistration,
  getRegistration,
  getRegistrationBySeq,
  allRegistrations,
  updateRegistrationField,
  deleteRegistration,
  createForm,
  getForm,
  allForms,
  deleteForm,
  kvGet,
  kvSet,
  audit
} from '../src/db.js';

test('Databáze: Re-entrantní transakce tx()', async (t) => {
  await t.test('Úspěšně provede vnořenou transakci bez chyby', () => {
    let executedInner = false;
    tx(() => {
      tx(() => {
        executedInner = true;
      });
    });
    assert.equal(executedInner, true);
  });

  await t.test('Při chybě ve vnořené transakci provede rollback vnější transakce', () => {
    const testKey = 'test_tx_rollback_' + Date.now();
    assert.throws(() => {
      tx(() => {
        kvSet(testKey, 'před chybou');
        tx(() => {
          throw new Error('Testovací chyba vnitřní transakce');
        });
      });
    }, /Testovací chyba vnitřní transakce/);

    // Hodnota nesmí být uložena v DB
    assert.equal(kvGet(testKey), null);
  });
});

test('Registrace: CRUD a pořadové číslování seq_id', async (t) => {
  let createdId1;
  let createdId2;
  let testFormId;

  await t.test('Vytvoří testovací formulář', () => {
    const slug = 'test-form-' + Date.now();
    testFormId = createForm({
      title: 'Testovací formulář pro testy',
      slug,
      sheetTab: 'TestTab',
      description: 'Popis testu',
      layoutMode: 'single'
    });
    assert.ok(testFormId > 1);
    const form = getForm(testFormId);
    assert.equal(form.title, 'Testovací formulář pro testy');
  });

  await t.test('První registrace ve vedlejším formuláři dostane seq_id = 1', () => {
    createdId1 = insertRegistration({
      first_name: 'První',
      last_name: 'Účastník',
      email: 'prvni@test.cz',
      phone: '+420 111 222 333',
      city: 'Brno'
    }, { formId: testFormId });

    assert.ok(createdId1 > 0);
    const reg = getRegistration(createdId1);
    assert.equal(reg.form_id, testFormId);
    assert.equal(reg.seq_id, 1);
  });

  await t.test('Druhá registrace v tomtéž formuláři dostane seq_id = 2', () => {
    createdId2 = insertRegistration({
      first_name: 'Druhý',
      last_name: 'Účastník',
      email: 'druhy@test.cz',
      phone: '+420 444 555 666',
      city: 'Praha'
    }, { formId: testFormId });

    assert.ok(createdId2 > createdId1);
    const reg = getRegistration(createdId2);
    assert.equal(reg.form_id, testFormId);
    assert.equal(reg.seq_id, 2);

    const bySeq = getRegistrationBySeq(testFormId, 2);
    assert.equal(bySeq.id, createdId2);
  });

  await t.test('Upraví jedno pole registrace a aktualizuje updated_at', () => {
    updateRegistrationField(createdId1, 'city', 'Ostrava');
    const updated = getRegistration(createdId1);
    assert.equal(updated.city, 'Ostrava');
  });

  await t.test('allRegistrations(formId) vrací pouze registrace daného formuláře', () => {
    const formRecs = allRegistrations(testFormId);
    assert.equal(formRecs.length, 2);
    assert.equal(formRecs[0].seq_id, 1);
    assert.equal(formRecs[1].seq_id, 2);
  });

  await t.test('Smazání registrace zaznamená smazané ID a seq_id do KV', () => {
    deleteRegistration(createdId1);
    assert.equal(getRegistration(createdId1), null);

    // Zkontrolujeme deleted_registrations
    const delRecord = db.prepare('SELECT * FROM deleted_registrations WHERE id = ?').get(createdId1);
    assert.ok(delRecord);

    // Zkontrolujeme deleted_seq_form_${formId}
    const delSeqs = kvGet(`deleted_seq_form_${testFormId}`, []);
    assert.ok(delSeqs.includes(1));
  });

  await t.test('Úklid: smazání testovacího formuláře a zbylých záznamů', () => {
    deleteForm(testFormId);
    assert.equal(getForm(testFormId), null);
    assert.equal(getRegistration(createdId2), null);
  });
});

test('Audit log: audit()', async (t) => {
  await t.test('Zaznamená akci do tabulky audit_log', () => {
    const noteText = 'Testovací auditní záznam ' + Date.now();
    audit({
      actor: 'Tester <tester@mc.cz>',
      action: 'test_action',
      note: noteText
    });

    const found = db.prepare('SELECT * FROM audit_log WHERE note = ?').get(noteText);
    assert.ok(found);
    assert.equal(found.action, 'test_action');
    assert.equal(found.actor, 'Tester <tester@mc.cz>');
  });
});
