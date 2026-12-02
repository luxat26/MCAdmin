import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { db, tx, runMigrations, getAppliedMigrations, getCurrentEditionFormId } from '../src/db.js';
import { migrateLecturerPortal } from '../src/db/migrations-lecturer.js';
import {
  CATALOG_COLUMN_TYPES,
  CATALOG_TYPE_LABELS,
  CatalogError,
  MAX_CATALOG_TEXTAREA,
  normalizeCatalogValue,
} from '../src/domain/catalog-values.js';
import { LECTURER_PORTAL_COLUMNS } from '../src/domain/catalog-seed.js';
import { getCatalogDetail } from '../src/db/repos/catalogs.repo.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  createCatalogAttachment,
  createLecturerSubmission,
  deleteCatalogAttachment,
  deleteLecturerAccount,
  findCatalogAttachmentById,
  findLecturerAccountByEmail,
  findLecturerAccountByTokenHash,
  findLecturerSessionByToken,
  hashLecturerToken,
  listCatalogAttachmentsByOwner,
  listLecturerEmailsByRowIds,
  rotateLecturerToken,
  updateLecturerSubmission,
} from '../src/db/repos/lecturer-portal.repo.js';

const FORM_ID = getCurrentEditionFormId();

function countBegins(fn) {
  const original = db.exec;
  let begins = 0;
  let result;
  db.exec = function patchedExec(sql, ...rest) {
    if (/^\s*BEGIN IMMEDIATE/i.test(String(sql))) begins++;
    return original.call(this, sql, ...rest);
  };
  try {
    result = fn();
  } finally {
    delete db.exec;
  }
  return { begins, result };
}

test('catalog-values: typ textarea validuje délku a zachovává odřádkování', () => {
  assert.ok(CATALOG_COLUMN_TYPES.includes('textarea'));
  assert.equal(CATALOG_TYPE_LABELS.textarea, 'Dlouhý text');
  assert.equal(MAX_CATALOG_TEXTAREA, 4000);

  const col = { type: 'textarea', label: 'Anotace' };
  const body1500 = `${'První odstavec.\n'.repeat(50)}${'A'.repeat(700)}`.slice(0, 1500);
  const resValid = normalizeCatalogValue(col, `  ${body1500.replace(/\n/g, '\r\n')}  `);
  assert.equal(resValid.ok, true);
  assert.equal(resValid.value, body1500.trim());
  assert.ok(resValid.value.includes('\n'));

  const resTooLong = normalizeCatalogValue(col, 'x'.repeat(4001));
  assert.equal(resTooLong.ok, false);
  assert.match(resTooLong.error, /4000/);

  const resTextTooLong = normalizeCatalogValue({ type: 'text', label: 'Krátký' }, 'x'.repeat(501));
  assert.equal(resTextTooLong.ok, false);
  assert.match(resTextTooLong.error, /500/);
});

test('migrace 015_lecturer_portal: tabulky, systémové sloupce a idempotence', () => {
  const applied = getAppliedMigrations(db);
  assert.ok(applied.some((m) => m.name === '015_lecturer_portal'));

  const tableNames = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name),
  );
  assert.ok(tableNames.has('lecturer_accounts'));
  assert.ok(tableNames.has('catalog_attachments'));

  const rowsBefore = db.prepare('SELECT COUNT(*) AS n FROM catalog_rows').get().n;
  const colsBefore = db.prepare('SELECT COUNT(*) AS n FROM catalog_columns').get().n;

  tx(() => migrateLecturerPortal(db));
  assert.deepEqual(runMigrations(db, tx), []);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_rows').get().n, rowsBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM catalog_columns').get().n, colsBefore);

  const lecturerKeys = new Set(getCatalogDetail('lecturers', { formId: FORM_ID }).columns.map((c) => c.key));
  for (const col of LECTURER_PORTAL_COLUMNS.lecturers) {
    assert.ok(lecturerKeys.has(col.key), `lecturers.${col.key}`);
  }

  const workshopKeys = new Set(getCatalogDetail('workshops', { formId: FORM_ID }).columns.map((c) => c.key));
  for (const col of LECTURER_PORTAL_COLUMNS.workshops) {
    assert.ok(workshopKeys.has(col.key), `workshops.${col.key}`);
  }
});

test('lecturer-portal.repo: submit, ADR-003 izolace, session, rotace tokenu, update a 403 guard', () => {
  const stamp = Date.now();
  const rawEmail = `Lektor.${stamp}@Test.Local`;
  const expectedEmail = rawEmail.toLowerCase();
  const otherWorkshop = createRow('workshops', { name: `Cizí workshop ${stamp}` }, 'Test', { formId: FORM_ID });

  let accountId = null;
  let lecturerRowId = null;
  const createdWorkshopIds = [];
  const createdAttachmentIds = [];

  try {
    const photoAtt = createCatalogAttachment({
      ownerSlug: 'lecturers',
      filename: 'portret.png',
      mimeType: 'image/png',
      dataBase64: Buffer.from('fake-png-bytes').toString('base64'),
    });
    const handoutAtt = createCatalogAttachment({
      ownerSlug: 'workshops',
      filename: 'osnova.pdf',
      mimeType: 'application/pdf',
      dataBase64: Buffer.from('fake-pdf-bytes').toString('base64'),
    });
    createdAttachmentIds.push(photoAtt.id, handoutAtt.id);

    const { begins, result: sub } = countBegins(() => createLecturerSubmission({
      email: rawEmail,
      formId: FORM_ID,
      lecturer: {
        name: `Jan Lektor ${stamp}`,
        stay_duration: 'Pátek–Neděle',
        meals_wanted: 'Ano',
        lang: 'cs',
        photo_attachment_id: photoAtt.id,
        email: 'leak@test.local',
        token_hash: 'leak_hash',
      },
      workshops: [
        {
          name: `Workshop A ${stamp}`,
          category: 'Hands on',
          brief_description: 'Řádek 1\nŘádek 2',
          interaction_rate: 'High',
          recording_consent: 'Ano',
          attachment_ids: String(handoutAtt.id),
          email: 'ws-leak@test.local',
          token: 'ws-leak-token',
        },
        {
          name: `Workshop B ${stamp}`,
          category: 'Bible gems',
          brief_description: 'Druhý workshop',
          recording_consent: 'Ne',
        },
      ],
    }));

    assert.equal(begins, 1);
    accountId = sub.account.id;
    lecturerRowId = sub.lecturer.id;
    createdWorkshopIds.push(...sub.workshops.map((w) => w.id));

    assert.equal(sub.account.email, expectedEmail);
    assert.equal(sub.account.tokenHash, hashLecturerToken(sub.token));
    assert.equal(sub.workshops.length, 2);

    // ADR-003: žádné citlivé klíče v catalog_rows.data
    const rawLecturerRow = db.prepare('SELECT data FROM catalog_rows WHERE id = ?').get(lecturerRowId);
    const parsedLecturerData = JSON.parse(rawLecturerRow.data);
    assert.equal('email' in parsedLecturerData, false);
    assert.equal('token_hash' in parsedLecturerData, false);
    assert.equal('token' in parsedLecturerData, false);
    for (const ws of sub.workshops) {
      const rawWsRow = db.prepare('SELECT data FROM catalog_rows WHERE id = ?').get(ws.id);
      const parsedWsData = JSON.parse(rawWsRow.data);
      assert.equal('email' in parsedWsData, false);
      assert.equal('token' in parsedWsData, false);
      assert.ok(parsedWsData.lecturers.includes(lecturerRowId));
    }

    // Case-insensitive lookup + mapa e-mailů
    const byEmail = findLecturerAccountByEmail(rawEmail.toUpperCase(), { formId: FORM_ID });
    assert.equal(byEmail.id, accountId);
    assert.equal(findLecturerAccountByTokenHash(sub.account.tokenHash).id, accountId);
    const emailMap = listLecturerEmailsByRowIds([lecturerRowId]);
    assert.equal(emailMap.get(lecturerRowId), expectedEmail);

    // Duplicitní e-mail vrací 409
    assert.throws(
      () => createLecturerSubmission({
        email: rawEmail.toUpperCase(),
        formId: FORM_ID,
        lecturer: { name: `Jiný ${stamp}` },
        workshops: [{ name: `WS Dup ${stamp}` }],
      }),
      (e) => e instanceof CatalogError && e.status === 409,
    );

    // Session přes token (attachments bez dataBase64)
    const session = findLecturerSessionByToken(sub.token);
    assert.ok(session);
    assert.equal(session.lecturer.id, lecturerRowId);
    assert.equal(session.workshops.length, 2);
    assert.equal(session.attachments.length, 2);
    for (const att of session.attachments) {
      assert.equal('dataBase64' in att, false);
    }

    // Rotace tokenu zneplatní původní token
    const rotated = rotateLecturerToken(accountId, { actor: 'Test' });
    assert.notEqual(rotated.token, sub.token);
    assert.equal(findLecturerSessionByToken(sub.token), null);
    assert.equal(findLecturerSessionByToken(rotated.token).account.id, accountId);

    // Update: úprava workshopu, archivace druhého, přidání třetího + 403 pro cizí workshop
    const updated = updateLecturerSubmission({
      lecturerRowId,
      lecturer: { stay_duration: 'Celý víkend' },
      workshops: [
        { id: sub.workshops[0].id, desired_capacity: '30 osob' },
        { id: sub.workshops[1].id, archived: true },
        { name: `Workshop C ${stamp}`, category: 'Lifestyle' },
      ],
    });
    assert.equal(updated.lecturer.data.stay_duration, 'Celý víkend');
    assert.equal(updated.workshops[0].data.desired_capacity, '30 osob');
    assert.equal(updated.workshops[1].archived, true);
    assert.equal(updated.workshops[2].data.name, `Workshop C ${stamp}`);
    createdWorkshopIds.push(updated.workshops[2].id);

    assert.throws(
      () => updateLecturerSubmission({
        lecturerRowId,
        workshops: [{ id: otherWorkshop.id, desired_capacity: 'Hack' }],
      }),
      (e) => e instanceof CatalogError && e.status === 403,
    );
  } finally {
    for (const attId of createdAttachmentIds) {
      try { deleteCatalogAttachment(attId); } catch {}
    }
    for (const wsId of createdWorkshopIds) {
      try { deleteRow('workshops', wsId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
    try { deleteRow('workshops', otherWorkshop.id, 'Test cleanup', { formId: FORM_ID }); } catch {}
    if (accountId) {
      try { deleteLecturerAccount(accountId, { actor: 'Test cleanup' }); } catch {}
    }
    if (lecturerRowId) {
      try { deleteRow('lecturers', lecturerRowId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
  }
});

test('lecturer-portal.repo: napojení na existujícího lektora bez účtu a 409 při kolizi', () => {
  const stamp = Date.now();
  const existingLecturer = createRow('lecturers', { name: `Existující Lektor ${stamp}` }, 'Test', { formId: FORM_ID });
  let accountId = null;
  let workshopId = null;

  try {
    const sub = createLecturerSubmission({
      email: `existing.${stamp}@test.local`,
      formId: FORM_ID,
      lecturer: { name: `existujici lektor ${stamp}`, lang: 'en' },
      workshops: [{ name: `Existující WS ${stamp}` }],
    });
    accountId = sub.account.id;
    workshopId = sub.workshops[0].id;
    assert.equal(sub.lecturer.id, existingLecturer.id);
    assert.equal(sub.lecturer.data.lang, 'en');

    assert.throws(
      () => createLecturerSubmission({
        email: `other.${stamp}@test.local`,
        formId: FORM_ID,
        lecturer: { name: `Existující Lektor ${stamp}` },
        workshops: [{ name: `Jiný WS ${stamp}` }],
      }),
      (e) => e instanceof CatalogError && e.status === 409,
    );
  } finally {
    if (workshopId) {
      try { deleteRow('workshops', workshopId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
    if (accountId) {
      try { deleteLecturerAccount(accountId, { actor: 'Test cleanup' }); } catch {}
    }
    try { deleteRow('lecturers', existingLecturer.id, 'Test cleanup', { formId: FORM_ID }); } catch {}
  }
});

test('lecturer-portal.repo: CRUD příloh v catalog_attachments', () => {
  const rawBytes = Buffer.from('Hello MCAdmin attachment!').toString('base64');
  let createdId = null;

  try {
    const meta = createCatalogAttachment({
      ownerSlug: 'workshops',
      ownerRowId: 123456,
      filename: 'test.txt',
      mimeType: 'text/plain',
      dataBase64: rawBytes,
    });
    createdId = meta.id;
    assert.ok(meta.id > 0);
    assert.equal(meta.mimeType, 'text/plain');
    assert.equal(meta.sizeBytes, Buffer.from('Hello MCAdmin attachment!').byteLength);
    assert.equal('dataBase64' in meta, false);

    const full = findCatalogAttachmentById(meta.id);
    assert.ok(full);
    assert.equal(full.mimeType, 'text/plain');
    assert.equal(full.sizeBytes, meta.sizeBytes);
    assert.equal(full.dataBase64, rawBytes);

    const listed = listCatalogAttachmentsByOwner({ ownerSlug: 'workshops', ownerRowId: 123456 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, meta.id);
    assert.equal('dataBase64' in listed[0], false);

    assert.equal(deleteCatalogAttachment(meta.id), true);
    assert.equal(findCatalogAttachmentById(meta.id), null);
    createdId = null;
  } finally {
    if (createdId) {
      try { deleteCatalogAttachment(createdId); } catch {}
    }
  }
});

test('lecturer-portal.repo: validace vstupů (400) a ochrana vlastnictví přílohy proti převzetí', () => {
  const stamp = Date.now();
  assert.throws(
    () => createLecturerSubmission({ email: 'neplatny-email', formId: FORM_ID, lecturer: { name: 'A' }, workshops: [{ name: 'W' }] }),
    (e) => e instanceof CatalogError && e.status === 400,
  );
  assert.throws(
    () => createLecturerSubmission({ email: `valid.${stamp}@test.local`, formId: FORM_ID, lecturer: { name: 'A' }, workshops: [] }),
    (e) => e instanceof CatalogError && e.status === 400,
  );
  assert.throws(
    () => createCatalogAttachment({ filename: '', mimeType: 'text/plain', dataBase64: 'YQ==' }),
    (e) => e instanceof CatalogError && e.status === 400,
  );

  let attId = null;
  let accountId = null;
  let lecturerRowId = null;
  let workshopId = null;
  try {
    const owned = createCatalogAttachment({
      ownerSlug: 'lecturers',
      ownerRowId: 999001,
      filename: 'cizi-fotka.png',
      mimeType: 'image/png',
      dataBase64: Buffer.from('owned').toString('base64'),
    });
    attId = owned.id;

    const sub = createLecturerSubmission({
      email: `guard.${stamp}@test.local`,
      formId: FORM_ID,
      lecturer: { name: `Guard Lektor ${stamp}`, photo_attachment_id: attId },
      workshops: [{ name: `Guard WS ${stamp}` }],
    });
    accountId = sub.account.id;
    lecturerRowId = sub.lecturer.id;
    workshopId = sub.workshops[0].id;

    const reloaded = findCatalogAttachmentById(attId);
    assert.equal(reloaded.ownerSlug, 'lecturers');
    assert.equal(reloaded.ownerRowId, 999001);
  } finally {
    if (attId) {
      try { deleteCatalogAttachment(attId); } catch {}
    }
    if (workshopId) {
      try { deleteRow('workshops', workshopId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
    if (accountId) {
      try { deleteLecturerAccount(accountId, { actor: 'Test cleanup' }); } catch {}
    }
    if (lecturerRowId) {
      try { deleteRow('lecturers', lecturerRowId, 'Test cleanup', { formId: FORM_ID }); } catch {}
    }
  }
});
