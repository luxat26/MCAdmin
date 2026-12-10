import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpreadsheetId,
  resolveFormSheetTarget,
  gridColumnExpansion,
  PARTICIPANTS_TAB,
  WORKSHOPS_TAB,
  buildWorkshopSheet,
} from '../src/domain/sheet-targets.js';

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xyz';

test('gridColumnExpansion(): rozšíří mřížku, když hlavička přesáhne okraj (produkční chyba BS1, #230)', () => {
  // Produkce: list má 70 sloupců, sync zapisuje hlavičku do 71. sloupce (BS).
  assert.deepEqual(gridColumnExpansion({ sheetId: 7, columnCount: 70 }, 71), {
    appendDimension: { sheetId: 7, dimension: 'COLUMNS', length: 1 },
  });
  assert.deepEqual(gridColumnExpansion({ sheetId: 0, columnCount: 26 }, 67), {
    appendDimension: { sheetId: 0, dimension: 'COLUMNS', length: 41 },
  });
  assert.equal(gridColumnExpansion({ sheetId: 7, columnCount: 70 }, 70), null);
  assert.equal(gridColumnExpansion({ sheetId: 7, columnCount: 70 }, 12), null);
  // Neznámá šířka (chybí gridProperties) = výchozí mřížka Googlu 26 sloupců.
  assert.deepEqual(gridColumnExpansion({ sheetId: 3 }, 30), {
    appendDimension: { sheetId: 3, dimension: 'COLUMNS', length: 4 },
  });
});

test('parseSpreadsheetId(): odkaz nebo holé ID tabulky', () => {
  assert.equal(parseSpreadsheetId(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`), SHEET_ID);
  assert.equal(parseSpreadsheetId(`  ${SHEET_ID}  `), SHEET_ID);
  assert.equal(parseSpreadsheetId(''), '');
  assert.equal(parseSpreadsheetId(null), '');
  assert.throws(() => parseSpreadsheetId('https://example.com/neco'), /Google tabulk/);
  assert.throws(() => parseSpreadsheetId('kratke'), /Google tabulk/);
});

test('resolveFormSheetTarget(): jen ročník s tabulkou, ročník #1 má fallback na GOOGLE_SHEET_ID', () => {
  assert.deepEqual(
    resolveFormSheetTarget({ id: 175, sheet_tab: 'Mission Camp 2027', sheet_spreadsheet_id: SHEET_ID }, 'DEFAULT'),
    { spreadsheetId: SHEET_ID, participantsTab: PARTICIPANTS_TAB, workshopsTab: WORKSHOPS_TAB },
  );
  assert.deepEqual(
    resolveFormSheetTarget({ id: 1, sheet_tab: 'Registrace', sheet_spreadsheet_id: '' }, 'DEFAULT'),
    { spreadsheetId: 'DEFAULT', participantsTab: 'Registrace', workshopsTab: WORKSHOPS_TAB },
  );
  assert.equal(resolveFormSheetTarget({ id: 1, sheet_tab: 'Registrace', sheet_spreadsheet_id: '' }, ''), null);
  // Testovací / další databáze bez vlastní tabulky se nesyncují (žádné zbloudilé listy).
  assert.equal(resolveFormSheetTarget({ id: 42, sheet_tab: 'Test', sheet_spreadsheet_id: '' }, 'DEFAULT'), null);
});

function program() {
  return {
    lecturers: {
      columns: [{ key: 'name', label: 'Jméno', type: 'text' }],
      rows: [
        { id: 11, data: { name: 'Anna Nová' }, archived: false },
        { id: 12, data: { name: 'Petr Malý' }, archived: false },
      ],
    },
    blocks: {
      columns: [],
      rows: [
        { id: 21, data: { day: 'Sobota', part: 'dopoledne', time: '9:00' }, archived: false },
        { id: 22, data: { day: 'Pátek', part: 'odpoledne', time: '14:00' }, archived: false },
      ],
    },
    rooms: { columns: [], rows: [{ id: 31, data: { code: 'A1', name: 'Sál' }, archived: false }] },
    workshops: {
      columns: [
        { key: 'name', label: 'Název', type: 'text' },
        { key: 'lecturers', label: 'Lektoři', type: 'link', multi: true, linkSlug: 'lecturers' },
        { key: 'online', label: 'Online', type: 'bool' },
        { key: 'xy', label: 'Nový sloupec XY', type: 'text' },
      ],
      rows: [
        { id: 1, data: { name: 'Keramika', lecturers: [11, 12], online: true, xy: 'data xy' }, archived: false },
        { id: 2, data: { name: 'Starý', lecturers: [] }, archived: true },
        { id: 3, data: { name: 'Bez termínu', lecturers: [], online: false }, archived: false },
      ],
    },
    workshop_terms: {
      columns: [],
      rows: [
        { id: 41, data: { workshop: 1, block: 21, room: 31 }, archived: false },
        { id: 42, data: { workshop: 1, block: 22 }, archived: false },
      ],
    },
  };
}

test('buildWorkshopSheet(): řádek = workshop, sloupce z číselníku včetně nově přidaných', () => {
  const { columns, records } = buildWorkshopSheet(program(), {
    lecturerEmails: new Map([[11, 'anna@example.cz']]),
    eventStart: '2027-03-26', // pátek → pátek před sobotou
  });
  assert.deepEqual(columns.map((c) => c.label), [
    'Název', 'Lektoři', 'Online', 'Nový sloupec XY', 'Termíny', 'E-maily lektorů',
  ]);
  assert.equal(records.length, 2, 'archivovaný workshop se do listu nedostane');
  const byLabel = (rec) => Object.fromEntries(columns.map((c) => [c.label, rec[c.key]]));
  const keramika = byLabel(records[0]);
  assert.equal(records[0].seq_id, 1);
  assert.equal(keramika['Lektoři'], 'Anna Nová, Petr Malý');
  assert.equal(keramika['Online'], 'Ano');
  assert.equal(keramika['Nový sloupec XY'], 'data xy');
  assert.equal(keramika['Termíny'], 'Pátek odpoledne 14:00; Sobota dopoledne 9:00 (Sál)');
  assert.equal(keramika['E-maily lektorů'], 'anna@example.cz');
  const bez = byLabel(records[1]);
  assert.equal(bez['Online'], 'Ne');
  assert.equal(bez['Termíny'], '');
});

test('buildWorkshopSheet(): duplicitní popisky a „ID“ nekolidují s klíčem řádku', () => {
  const catalogs = program();
  catalogs.workshops.columns.push({ key: 'id_ext', label: 'ID', type: 'text' }, { key: 'name2', label: 'Název', type: 'text' });
  const labels = buildWorkshopSheet(catalogs).columns.map((c) => c.label);
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(!labels.includes('ID'));
});

test('API PATCH /api/admin/forms/:id: Google tabulku ročníku nastaví jen superadmin (#230)', async (t) => {
  const { db, createForm, deleteForm, getForm } = await import('../src/db.js');
  const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
  const stamp = Date.now();
  const formId = createForm({ slug: `sheet-target-${stamp}`, title: `Sheet ${stamp}` });
  const managerEmail = `sheet.manager.${stamp}@test.local`;
  const managerId = Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_manage_databases, access_admin, is_test, created_at)
    VALUES (?, 'Sheet Manager', 'admin', 'active', '["first_name"]', 1, 1, 1, datetime('now'))
  `).run(managerEmail).lastInsertRowid);
  t.after(() => { deleteForm(formId); db.prepare('DELETE FROM users WHERE id = ?').run(managerId); });

  const login = async (email) => {
    const res = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email }),
    });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') || '').split(';')[0];
  };
  const patch = (cookie, body) => fetch(`${BASE}/api/admin/forms/${formId}`, {
    method: 'PATCH',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  });

  assert.equal(getForm(formId).sheet_spreadsheet_id, '', 'nový ročník se nesyncuje');

  const manager = await login(managerEmail);
  const denied = await patch(manager, { sheetSpreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit` });
  assert.equal(denied.status, 403);
  assert.equal(getForm(formId).sheet_spreadsheet_id, '');
  assert.equal((await patch(manager, { title: `Sheet ${stamp} b` })).status, 200, 'bez odkazu může upravovat dál');

  const admin = await login('superadmin@test.local');
  const bad = await patch(admin, { sheetSpreadsheet: 'https://example.com/x' });
  assert.equal(bad.status, 400);
  const ok = await patch(admin, { sheetSpreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0` });
  assert.equal(ok.status, 200);
  assert.equal(getForm(formId).sheet_spreadsheet_id, SHEET_ID);
  assert.equal((await patch(admin, { sheetSpreadsheet: '' })).status, 200);
  assert.equal(getForm(formId).sheet_spreadsheet_id, '');
});

test('loadWorkshopSheet(): list Workshopy z číselníků ročníku včetně nového sloupce a odkazu (#230)', async (t) => {
  const { createForm, deleteForm, getForm } = await import('../src/db.js');
  const { findCatalog, createColumn } = await import('../src/db/repos/catalogs.repo.js');
  const { createRow } = await import('../src/db/repos/catalog-rows.repo.js');
  const { loadWorkshopSheet } = await import('../src/sheets.js');
  const stamp = Date.now() + 1;
  const formId = createForm({ slug: `ws-sheet-${stamp}`, title: `WS ${stamp}` });
  t.after(() => deleteForm(formId));
  const opts = { formId };
  const lecturers = findCatalog('lecturers', opts);
  const workshops = findCatalog('workshops', opts);
  const anna = createRow(lecturers.id, { name: `Anna ${stamp}` }, 'test', opts);
  createColumn(workshops.id, { label: 'Pomůcky XY', type: 'text' }, 'test', opts);
  createRow(workshops.id, { name: `Keramika ${stamp}`, lecturers: [anna.id], pomucky_xy: 'hlína' }, 'test', opts);

  const { columns, records } = loadWorkshopSheet(getForm(formId));
  const labels = columns.map((c) => c.label);
  assert.ok(labels.includes('Pomůcky XY'), 'nový sloupec číselníku je v listu');
  const rec = records.find((r) => Object.values(r).includes(`Keramika ${stamp}`));
  assert.ok(rec, 'workshop je v listu');
  const value = (label) => rec[columns.find((c) => c.label === label).key];
  assert.equal(value('Lektoři'), `Anna ${stamp}`);
  assert.equal(value('Pomůcky XY'), 'hlína');
});

test('updateForm(): jednu Google tabulku nesmí sdílet dva ročníky (#230)', async (t) => {
  const { createForm, deleteForm, updateForm, getForm } = await import('../src/db.js');
  const stamp = Date.now() + 2;
  const a = createForm({ slug: `sheet-dup-a-${stamp}`, title: `Dup A ${stamp}` });
  const b = createForm({ slug: `sheet-dup-b-${stamp}`, title: `Dup B ${stamp}` });
  t.after(() => { deleteForm(a); deleteForm(b); });
  const id = `${SHEET_ID}${stamp}`;
  updateForm(a, { sheetSpreadsheet: id });
  assert.throws(() => updateForm(b, { sheetSpreadsheet: `https://docs.google.com/spreadsheets/d/${id}/edit` }), /jiný ročník/);
  assert.equal(getForm(b).sheet_spreadsheet_id, '');
  updateForm(a, { sheetSpreadsheet: id, title: `Dup A2 ${stamp}` });
  assert.equal(getForm(a).sheet_spreadsheet_id, id, 'vlastní tabulka se při další úpravě neodmítne');
});
