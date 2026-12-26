import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import { buildSystemCatalogSeed } from '../src/domain/catalog-seed.js';
import { migrateLockDefaultCatalogColumns } from '../src/db/migrations-catalogs.js';
import { MIGRATIONS } from '../src/db/migrations.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function api(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

test('#327: všechny výchozí sloupce systémových tabulek jsou zamčené', () => {
  const unlocked = buildSystemCatalogSeed().flatMap((c) => c.columns.filter((col) => !col.locked).map((col) => `${c.slug}.${col.key}`));
  assert.deepEqual(unlocked, []);
});

test('#327: migrace 031 zamkne dřív odemčené výchozí sloupce, vlastní tabulky nechá a je idempotentní', () => {
  assert.equal(MIGRATIONS.find((m) => m.name === '031_lock_default_catalog_columns')?.up, migrateLockDefaultCatalogColumns);
  const mem = new DatabaseSync(':memory:');
  try {
    mem.exec(`
      CREATE TABLE catalogs (id INTEGER PRIMARY KEY, form_id INTEGER, slug TEXT, is_system INTEGER);
      CREATE TABLE catalog_columns (id INTEGER PRIMARY KEY, catalog_id INTEGER, key TEXT, label TEXT, is_locked INTEGER);
      INSERT INTO catalogs VALUES (1, 1, 'workshops', 1), (2, 2, 'workshops', 1), (3, 1, 'lecturers', 1), (4, 1, 'pricing', 1),
        (5, 1, 'houses', 1), (6, 1, 'rooms_accommodation', 1), (7, 1, 'diets', 1), (8, 1, 'custom_x', 0);
      INSERT INTO catalog_columns (catalog_id, key, label, is_locked) VALUES
        (1, 'note', 'Technika (přejmenováno)', 0), (2, 'note', 'Poznámka pro techniku', 0), (3, 'note', 'Poznámka', 0),
        (3, 'vlastni', 'Vlastní', 0), (4, 'name', 'Položka', 0), (5, 'short_name', 'Zkratka', 0), (5, 'subtitle', 'Popis', 0),
        (6, 'badge', 'Štítek', 0), (6, 'badge_color', 'Barva štítku', 0), (7, 'kitchen_note', 'Pro kuchyň', 0), (8, 'note', 'Poznámka', 0);
    `);
    migrateLockDefaultCatalogColumns(mem);
    migrateLockDefaultCatalogColumns(mem);
    const cols = mem.prepare('SELECT catalog_id, key, label, is_locked FROM catalog_columns ORDER BY id').all().map((r) => ({ ...r }));
    const unlocked = cols.filter((c) => !c.is_locked).map((c) => `${c.catalog_id}.${c.key}`);
    assert.deepEqual(unlocked, ['3.vlastni', '8.note'], 'vlastní sloupec a vlastní tabulka zůstanou odemčené');
    assert.equal(cols.filter((c) => c.is_locked).length, 9);
    assert.equal(cols[0].label, 'Technika (přejmenováno)', 'název sloupce zůstane');
  } finally {
    mem.close();
  }
});

test('#327: API – zamčený sloupec nejde přejmenovat, smazání lektora i s jeho workshopy', async (t) => {
  const stamp = Date.now();
  const admin = await devLogin('superadmin@test.local');
  const formId = getCurrentEditionFormId();
  const created = { rows: [], regIds: [] };
  const createRow = async (slug, data) => {
    const res = await api(admin, 'POST', `/api/admin/catalogs/${slug}/rows`, { data });
    assert.equal(res.status, 200, `${slug}: ${await res.clone().text()}`);
    const id = (await res.json()).id;
    created.rows.push(id);
    return id;
  };
  const rowExists = (id) => !!db.prepare('SELECT 1 FROM catalog_rows WHERE id = ?').get(id);

  try {
    await t.test('přejmenování zamčeného sloupce → 409, název zůstane', async () => {
      const lecturers = await (await api(admin, 'GET', '/api/admin/catalogs/lecturers')).json();
      const note = lecturers.columns.find((c) => c.key === 'note');
      assert.equal(note.locked, true);
      const res = await api(admin, 'PATCH', `/api/admin/catalogs/${lecturers.id}/columns/${note.id}`, { label: `Jiný název ${stamp}` });
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /Systémový sloupec nelze přejmenovat/);
      const after = await (await api(admin, 'GET', '/api/admin/catalogs/lecturers')).json();
      assert.equal(after.columns.find((c) => c.key === 'note').label, note.label);
    });

    const blocks = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1').id;
    const solo = await createRow('lecturers', { name: `Lektor Sám ${stamp}` });
    const partner = await createRow('lecturers', { name: `Lektor Partner ${stamp}` });
    const ownWs = await createRow('workshops', { name: `WS Vlastní ${stamp}`, lecturers: [solo] });
    const ownTerm = await createRow('workshop_terms', { block: block1, workshop: ownWs });
    const sharedWs = await createRow('workshops', { name: `WS Společný ${stamp}`, lecturers: [solo, partner] });

    await t.test('náhled smazání: vlastní workshop se smaže, ze společného se lektor odebere', async () => {
      const res = await api(admin, 'GET', `/api/admin/catalogs/lecturers/rows/${solo}/impact?formId=${formId}`);
      assert.equal(res.status, 200);
      const plan = await res.json();
      assert.deepEqual(plan.ownWorkshops, [{ id: ownWs, name: `WS Vlastní ${stamp}`, affected: 0 }]);
      assert.deepEqual(plan.sharedWorkshops, [{ id: sharedWs, name: `WS Společný ${stamp}` }]);
      assert.deepEqual(plan.blocked, []);
    });

    await t.test('DELETE lektora smaže vlastní workshop i termín, společný zůstane partnerovi, vše v auditu', async () => {
      const res = await api(admin, 'DELETE', `/api/admin/catalogs/lecturers/rows/${solo}`);
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal((await res.json()).deletedWorkshops, 1);
      assert.equal(rowExists(solo), false);
      assert.equal(rowExists(ownWs), false);
      assert.equal(rowExists(ownTerm), false);
      const shared = JSON.parse(db.prepare('SELECT data FROM catalog_rows WHERE id = ?').get(sharedWs).data);
      assert.deepEqual(shared.lecturers, [partner]);
      const notes = db.prepare("SELECT note FROM audit_log WHERE action = 'catalog_change' AND note LIKE ?").all(`%${stamp}%`).map((r) => r.note);
      for (const name of [`Lektor Sám ${stamp}`, `WS Vlastní ${stamp}`]) {
        assert.ok(notes.some((n) => n.includes(`smazán záznam „${name}“`)), name);
      }
      assert.ok(notes.some((n) => n.includes(`upraven záznam „WS Společný ${stamp}“`)));
    });

    const busy = await createRow('lecturers', { name: `Lektor Obsazený ${stamp}` });
    const busyWs = await createRow('workshops', { name: `WS Obsazený ${stamp}`, lecturers: [busy] });
    const busyTerm = await createRow('workshop_terms', { block: block1, workshop: busyWs });
    created.regIds.push(insertRegistration({ first_name: 'Tajne', last_name: 'Ucastnik', email: `busy.${stamp}@test.local`, ws_block1: `WS Obsazený ${stamp}` }, { formId }));

    await t.test('přihlášení účastníci smazání lektora zablokují (409) a nic se nesmaže', async () => {
      const plan = await (await api(admin, 'GET', `/api/admin/catalogs/lecturers/rows/${busy}/impact?formId=${formId}`)).json();
      assert.deepEqual(plan.blocked, [{ id: busyWs, name: `WS Obsazený ${stamp}`, affected: 1 }]);
      assert.ok(!JSON.stringify(plan).includes('Tajne'), 'bez PII (ADR-003)');
      const res = await api(admin, 'DELETE', `/api/admin/catalogs/lecturers/rows/${busy}`);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /Nejdřív je přesuňte/);
      assert.ok(rowExists(busy) && rowExists(busyWs) && rowExists(busyTerm));
    });
  } finally {
    for (const id of created.regIds) {
      try { deleteRegistration(id); } catch {}
    }
    for (const id of created.rows.reverse()) db.prepare('DELETE FROM catalog_rows WHERE id = ?').run(id);
  }
});

test('#327: UI – lišta bez Upravit/Smazat, Rozvrh jen u Workshopů, Smazat/Obnovit v dialogu', () => {
  const html = read('public/admin.html');
  assert.ok(!html.includes('catalogDeleteRowBtn'));
  // „Upravit“ je jen náhrada dvojkliku na dotyku (#416), na PC s myší zůstává lišta bez něj.
  assert.match(read('public/css/win98.css'), /@media \(min-width: 901px\) and \(pointer: fine\) \{\s*#catalogEditRowBtn \{\s*display: none;/);
  assert.match(html, /id="catalogArchivedToggle" style="display: none;"/);
  const catalogs = read('public/js/admin/windows/catalogs.js');
  assert.match(catalogs, /btn\('catalogPlannerBtn', isBoard\(\)\);/);
  assert.match(catalogs, /if \(!selected \|\| selected\.archived\) return;/, 'Delete archivovaný řádek neobnoví');
  const dialogs = read('public/js/admin/windows/catalog-dialogs.js');
  assert.match(dialogs, /row\.archived \? '↩️ Obnovit' : '🗑️ Smazat'/);
  assert.match(dialogs, /detail\.slug === 'lecturers'\) return await openLecturerDeleteDialog/);
  assert.match(dialogs, /'Lektora nelze smazat'/);
  assert.ok(!/\bconfirm\(|\balert\(/.test(dialogs), 'žádný nativní confirm()/alert() (ADR-005)');
  assert.match(read('public/js/admin/windows/workshop-board.js'), /boardRow\.archived \? '↩️ Obnovit' : '🗑️ Smazat'/);
});
