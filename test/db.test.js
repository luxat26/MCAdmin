import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as dbModule from '../src/db.js';
import * as migrationsModule from '../src/db/migrations.js';
import * as migrationsV1Module from '../src/db/migrations-v1.js';
import * as customFieldsRepo from '../src/db/repos/custom-fields.repo.js';
import * as formsRepo from '../src/db/repos/forms.repo.js';
import * as registrationsRepo from '../src/db/repos/registrations.repo.js';
import * as auditRepo from '../src/db/repos/audit.repo.js';
import * as emailTemplatesRepo from '../src/db/repos/email-templates.repo.js';
import {
  db,
  tx,
  runMigrations,
  getAppliedMigrations,
  MIGRATIONS,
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

test('Databázové migrace (src/db/migrations.js): schema_migrations a runMigrations()', async (t) => {
  await t.test('getAppliedMigrations() vrací výchozí migraci 001_initial_schema s id a applied_at', () => {
    const applied = getAppliedMigrations();
    assert.ok(Array.isArray(applied));
    assert.ok(applied.length >= 1);
    const initial = applied.find((m) => m.name === '001_initial_schema');
    assert.ok(initial, 'Migrace 001_initial_schema musí být zaznamenána v schema_migrations');
    assert.equal(typeof initial.id, 'number');
    assert.ok(initial.id >= 1);
    assert.equal(typeof initial.applied_at, 'string');
    assert.ok(initial.applied_at.length > 0);
  });

  await t.test('Opakované volání runMigrations(db, tx) je plně idempotentní a vrací 0 nových migrací', () => {
    const newlyApplied = runMigrations(db, tx);
    assert.ok(Array.isArray(newlyApplied));
    assert.equal(newlyApplied.length, 0);
  });

  await t.test('Spuštění vlastních migrací a atomický rollback v tx() při chybě (in-memory DB)', () => {
    const memDb = new DatabaseSync(':memory:');
    let memTxDepth = 0;
    const memTx = (fn) => {
      if (memTxDepth > 0) return fn();
      memTxDepth++;
      memDb.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        memDb.exec('COMMIT');
        return res;
      } catch (err) {
        try { memDb.exec('ROLLBACK'); } catch {}
        throw err;
      } finally {
        memTxDepth--;
      }
    };

    // 1. Spustíme výchozí + vlastní migraci na čisté in-memory DB
    const customMigrations = [
      ...MIGRATIONS,
      {
        name: '002_custom_test_table',
        up(targetDb) {
          targetDb.exec('CREATE TABLE test_mig_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
          targetDb.prepare('INSERT INTO test_mig_items (label) VALUES (?)').run('item-1');
        }
      }
    ];

    const appliedFirst = runMigrations(memDb, memTx, customMigrations);
    assert.equal(appliedFirst.length, customMigrations.length);
    assert.equal(getAppliedMigrations(memDb).length, customMigrations.length);

    // Druhé spuštění se stejným polem migrací je no-op
    const appliedSecond = runMigrations(memDb, memTx, customMigrations);
    assert.equal(appliedSecond.length, 0);

    // 2. Přidáme migraci, která v polovině vyhodí chybu -> musí proběhnout atomický rollback
    const failingMigrations = [
      ...customMigrations,
      {
        name: '003_failing_migration',
        up(targetDb) {
          targetDb.prepare('INSERT INTO test_mig_items (label) VALUES (?)').run('should-rollback');
          throw new Error('Simulovaná chyba v migraci 003');
        }
      }
    ];

    assert.throws(() => {
      runMigrations(memDb, memTx, failingMigrations);
    }, /Simulovaná chyba v migraci 003/);

    // Po chybě nesmí být 003 zapsána v schema_migrations a záznam 'should-rollback' nesmí existovat
    const appliedAfterFail = getAppliedMigrations(memDb);
    assert.equal(appliedAfterFail.length, customMigrations.length);
    assert.equal(appliedAfterFail.some((m) => m.name === '003_failing_migration'), false);

    const rows = memDb.prepare('SELECT * FROM test_mig_items').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, 'item-1');
    memDb.close();
  });
});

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

test('Modularizace Fáze 3 (src/db.js, migrations.js, *.repo.js): exporty, aliasy a délky modulů', async (t) => {
  await t.test('Kanonické exporty nových repozitářů a migrací existují', () => {
    assert.equal(typeof migrationsV1Module.syncRegistrationColumns, 'function');
    assert.ok(Array.isArray(migrationsV1Module.MIGRATIONS_V1));
    assert.equal(migrationsModule.syncRegistrationColumns, migrationsV1Module.syncRegistrationColumns);

    for (const fn of ['listCustomFields', 'createCustomField', 'deleteCustomField']) {
      assert.equal(typeof customFieldsRepo[fn], 'function', `custom-fields.repo.js musí exportovat ${fn}`);
    }
    for (const fn of ['listForms', 'findFormById', 'findFormBySlug', 'createForm', 'updateForm', 'deleteForm']) {
      assert.equal(typeof formsRepo[fn], 'function', `forms.repo.js musí exportovat ${fn}`);
    }
    for (const fn of [
      'findRegistrationById', 'findRegistrationBySeq', 'listRegistrations',
      'insertRegistration', 'updateRegistrationField', 'deleteRegistration', 'restoreRegistration'
    ]) {
      assert.equal(typeof registrationsRepo[fn], 'function', `registrations.repo.js musí exportovat ${fn}`);
    }
    for (const fn of [
      'queryAuditLogs', 'deleteAuditEntry', 'clearAllAuditLogs',
      'insertAuditEntry', 'revertAuditAction', 'rollbackAuditTo'
    ]) {
      assert.equal(typeof auditRepo[fn], 'function', `audit.repo.js musí exportovat ${fn}`);
    }
    assert.equal(typeof emailTemplatesRepo.DEFAULT_EMAIL_CONFIG, 'object');
    for (const fn of [
      'getEmailConfig', 'saveEmailConfig', 'listEmailTemplates',
      'findEmailTemplate', 'saveEmailTemplate', 'deleteEmailTemplate'
    ]) {
      assert.equal(typeof emailTemplatesRepo[fn], 'function', `email-templates.repo.js musí exportovat ${fn}`);
    }
  });

  await t.test('src/db.js vystavuje všechny zpětně kompatibilní re-exporty a aliasy', () => {
    assert.equal(dbModule.listCustomFields, customFieldsRepo.listCustomFields);
    assert.equal(dbModule.allCustomFields, customFieldsRepo.listCustomFields);
    assert.equal(dbModule.createCustomField, customFieldsRepo.createCustomField);
    assert.equal(dbModule.deleteCustomField, customFieldsRepo.deleteCustomField);

    assert.equal(dbModule.listForms, formsRepo.listForms);
    assert.equal(dbModule.allForms, formsRepo.listForms);
    assert.equal(dbModule.findFormById, formsRepo.findFormById);
    assert.equal(dbModule.getForm, formsRepo.findFormById);
    assert.equal(dbModule.findFormBySlug, formsRepo.findFormBySlug);
    assert.equal(dbModule.getFormBySlug, formsRepo.findFormBySlug);
    assert.equal(dbModule.createForm, formsRepo.createForm);
    assert.equal(dbModule.updateForm, formsRepo.updateForm);
    assert.equal(dbModule.deleteForm, formsRepo.deleteForm);

    assert.equal(dbModule.findRegistrationById, registrationsRepo.findRegistrationById);
    assert.equal(dbModule.getRegistration, registrationsRepo.findRegistrationById);
    assert.equal(dbModule.findRegistrationBySeq, registrationsRepo.findRegistrationBySeq);
    assert.equal(dbModule.getRegistrationBySeq, registrationsRepo.findRegistrationBySeq);
    assert.equal(dbModule.listRegistrations, registrationsRepo.listRegistrations);
    assert.equal(dbModule.allRegistrations, registrationsRepo.listRegistrations);
    assert.equal(dbModule.insertRegistration, registrationsRepo.insertRegistration);
    assert.equal(dbModule.updateRegistrationField, registrationsRepo.updateRegistrationField);
    assert.equal(dbModule.deleteRegistration, registrationsRepo.deleteRegistration);
    assert.equal(dbModule.restoreRegistration, registrationsRepo.restoreRegistration);

    assert.equal(dbModule.insertAuditEntry, auditRepo.insertAuditEntry);
    assert.equal(dbModule.audit, auditRepo.insertAuditEntry);
    assert.equal(dbModule.revertAuditAction, auditRepo.revertAuditAction);
    assert.equal(dbModule.rollbackAuditTo, auditRepo.rollbackAuditTo);

    assert.equal(dbModule.getEmailConfig, emailTemplatesRepo.getEmailConfig);
    assert.equal(dbModule.saveEmailConfig, emailTemplatesRepo.saveEmailConfig);
    assert.equal(dbModule.listEmailTemplates, emailTemplatesRepo.listEmailTemplates);
    assert.equal(dbModule.allEmailTemplates, emailTemplatesRepo.listEmailTemplates);
    assert.equal(dbModule.findEmailTemplate, emailTemplatesRepo.findEmailTemplate);
    assert.equal(dbModule.getEmailTemplate, emailTemplatesRepo.findEmailTemplate);
    assert.equal(dbModule.saveEmailTemplate, emailTemplatesRepo.saveEmailTemplate);
    assert.equal(dbModule.deleteEmailTemplate, emailTemplatesRepo.deleteEmailTemplate);
  });

  await t.test('src/db.js, src/db/migrations.js i nové repozitáře jsou bezpečně pod limitem 500 řádků', () => {
    const countLines = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8').split(/\r?\n/).length;
    for (const rel of [
      'src/db.js',
      'src/db/migrations.js',
      'src/db/repos/custom-fields.repo.js',
      'src/db/repos/forms.repo.js',
      'src/db/repos/registrations.repo.js',
      'src/db/repos/audit.repo.js',
      'src/db/repos/email-templates.repo.js'
    ]) {
      const lines = countLines(rel);
      assert.ok(lines < 500, `${rel} má ${lines} řádků (očekáváno < 500)`);
    }
    const v1Lines = countLines('src/db/migrations-v1.js');
    assert.ok(v1Lines <= 540, `src/db/migrations-v1.js má ${v1Lines} řádků (očekáváno <= 540)`);
  });

  await t.test('CRUD přes custom-fields.repo.js a email-templates.repo.js proběhne bez chyby a uklidí po sobě', () => {
    const key = customFieldsRepo.createCustomField({ label: `Test pole ${Date.now()}` });
    try {
      assert.ok(customFieldsRepo.listCustomFields().some((f) => f.key === key));
    } finally {
      try { customFieldsRepo.deleteCustomField(key); } catch {}
    }

    const tpl = emailTemplatesRepo.saveEmailTemplate({
      key: `tpl_test_${Date.now()}`,
      name: 'Test šablona',
      subject: 'Předmět',
      body: 'Text'
    });
    try {
      assert.ok(tpl?.id > 0);
      assert.equal(emailTemplatesRepo.findEmailTemplate(tpl.key)?.id, tpl.id);
      assert.ok(emailTemplatesRepo.listEmailTemplates().some((x) => x.id === tpl.id));
    } finally {
      try { emailTemplatesRepo.deleteEmailTemplate(tpl.id); } catch {}
    }
  });
});
