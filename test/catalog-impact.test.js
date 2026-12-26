import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import {
  isImpactCatalog,
  buildImpactMailFilters,
  renderImpactBodyHtml,
  mailableImpactBlocks,
  impactDialogButtons,
} from '../public/js/admin/windows/catalog-impact-modal.js';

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

function createTempUser(email, canCatalogs) {
  const r = db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Impact Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canCatalogs ? 1 : 0);
  return Number(r.lastInsertRowid);
}

test('Issue #145: GET /impact – dopad zrušení workshopu po blocích bez PII (ADR-003)', async (t) => {
  const stamp = Date.now();
  const readerEmail = `impact.reader.${stamp}@test.local`;
  const readerId = createTempUser(readerEmail, false);
  const formId = getCurrentEditionFormId();
  const admin = await devLogin('superadmin@test.local');
  const wsName = `Workshop Dopad ${stamp}`;
  const created = { terms: [], workshop: null, regIds: [] };

  try {
    const blocks = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const blockId = (code) => blocks.rows.find((r) => r.data.code === code).id;
    const ws = await api(admin, 'POST', '/api/admin/catalogs/workshops/rows', { data: { name: wsName } });
    assert.equal(ws.status, 200);
    created.workshop = (await ws.json()).id;
    for (const code of ['BLOK1', 'BLOK4']) {
      const res = await api(admin, 'POST', '/api/admin/catalogs/workshop_terms/rows', { data: { block: blockId(code), workshop: created.workshop } });
      assert.equal(res.status, 200);
      created.terms.push((await res.json()).id);
    }

    // 12× BLOK1 (z toho 2 se starým popiskem „Název - Lektor“), 5× BLOK4, šum v jiném formuláři.
    for (let i = 0; i < 12; i += 1) {
      const value = i < 2 ? `${wsName} - Starý Lektor` : wsName;
      created.regIds.push(insertRegistration({ first_name: 'Tajne', last_name: `Jmeno${i}`, email: `tajny.${i}.${stamp}@test.local`, ws_block1: value }, { formId }));
    }
    for (let i = 0; i < 5; i += 1) {
      created.regIds.push(insertRegistration({ first_name: 'Tajne', last_name: `Blok4${i}`, email: `b4.${i}.${stamp}@test.local`, ws_block4: wsName }, { formId }));
    }
    created.regIds.push(insertRegistration({ first_name: 'Jiny', last_name: 'Workshop', email: `jiny.${stamp}@test.local`, ws_block1: 'Úplně jiný workshop' }, { formId }));

    await t.test('bez přihlášení 401, bez canCatalogs 403', async () => {
      const url = `/api/admin/catalogs/workshops/rows/${created.workshop}/impact?formId=${formId}`;
      assert.equal((await api(null, 'GET', url)).status, 401);
      const reader = await devLogin(readerEmail);
      assert.equal((await api(reader, 'GET', url)).status, 403);
    });

    await t.test('workshop: 12 + 5 = 17 napříč bloky, bez jmen a e-mailů', async () => {
      const res = await api(admin, 'GET', `/api/admin/catalogs/workshops/rows/${created.workshop}/impact?formId=${formId}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.formId, formId);
      assert.equal(body.totalAffected, 17);
      const byKey = Object.fromEntries(body.blocks.map((b) => [b.fieldKey, b]));
      assert.deepEqual(Object.keys(byKey).sort(), ['ws_block1', 'ws_block4']);
      assert.equal(byKey.ws_block1.count, 12);
      assert.equal(byKey.ws_block1.blockCode, 'BLOK1');
      assert.equal(byKey.ws_block1.value, wsName);
      assert.deepEqual([...byKey.ws_block1.values].sort(), [wsName, `${wsName} - Starý Lektor`].sort());
      assert.equal(byKey.ws_block4.count, 5);
      const raw = JSON.stringify(body);
      assert.ok(!raw.includes('Tajne') && !raw.includes('Jmeno') && !raw.includes('@test.local'), 'odpověď nesmí obsahovat PII');
    });

    await t.test('termín: počítá jen svůj blok', async () => {
      const body = await (await api(admin, 'GET', `/api/admin/catalogs/workshop_terms/rows/${created.terms[1]}/impact?formId=${formId}`)).json();
      assert.equal(body.totalAffected, 5);
      assert.deepEqual(body.blocks.map((b) => b.fieldKey), ['ws_block4']);
    });

    await t.test('neexistující formulář 404, jiný číselník: plán smazání', async () => {
      const other = await api(admin, 'GET', `/api/admin/catalogs/workshops/rows/${created.workshop}/impact?formId=999999`);
      assert.equal(other.status, 404);
      const lecturers = await (await api(admin, 'GET', '/api/admin/catalogs/lecturers')).json();
      // Lektoři vrací plán smazání (#327), viz test/catalog-locks-lecturer-delete.test.js.
      const lec = await (await api(admin, 'GET', `/api/admin/catalogs/lecturers/rows/${lecturers.rows[0].id}/impact?formId=${formId}`)).json();
      assert.ok(Array.isArray(lec.ownWorkshops) && Array.isArray(lec.blocked));
    });
  } finally {
    for (const id of created.terms) await api(admin, 'DELETE', `/api/admin/catalogs/workshop_terms/rows/${id}`);
    if (created.workshop) await api(admin, 'DELETE', `/api/admin/catalogs/workshops/rows/${created.workshop}`);
    for (const id of created.regIds) {
      try { deleteRegistration(id); } catch {}
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(readerId);
  }
});

test('Issue #145: UI – pomocné funkce hlídače dopadu', () => {
  assert.equal(isImpactCatalog({ slug: 'workshops' }), true);
  assert.equal(isImpactCatalog({ slug: 'workshop_terms' }), true);
  assert.equal(isImpactCatalog({ slug: 'lecturers' }), false);

  const block = { fieldKey: 'ws_block1', blockCode: 'BLOK1', label: 'Pátek <b>', value: 'WS', count: 3, values: ['WS', 'WS - X'] };
  assert.deepEqual(buildImpactMailFilters(block), { ws_block1: { values: ['WS', 'WS - X'] } });

  const impact = { formId: 1, totalAffected: 4, blocks: [block, { ...block, fieldKey: 'ws_block4', blockCode: 'BLOK4', count: 1 }] };
  const html = renderImpactBodyHtml('Název <script>', impact, ['ws_block1']);
  assert.ok(html.includes('Název &lt;script&gt;') && !html.includes('<script>'));
  assert.ok(html.includes('Pátek &lt;b&gt;'));
  assert.match(html, /name="catalogImpactBlock" value="ws_block1"[^>]*checked/);
  assert.match(html, /value="ws_block4"[^>]*disabled/);

  const user = (perms) => ({ permissions: perms });
  assert.deepEqual(mailableImpactBlocks(impact, user({ canEmail: true }), ['email', 'ws_block4']).map((b) => b.fieldKey), ['ws_block4']);
  assert.deepEqual(mailableImpactBlocks(impact, user({ canEmail: false }), ['email', 'ws_block1', 'ws_block4']), []);
  assert.equal(mailableImpactBlocks(impact, user({ superadmin: true }), ['email', 'ws_block1', 'ws_block4']).length, 2);
  // #411: bez Administrativy nebo sloupce e-mailu se Pošta nenabízí; blok mimo načtené sloupce by filtr zahodil.
  const cols = ['email', 'ws_block1', 'ws_block4'];
  assert.deepEqual(mailableImpactBlocks(impact, user({ canEmail: true, canCatalogs: true, accessAdmin: false }), cols), []);
  assert.deepEqual(mailableImpactBlocks(impact, user({ canEmail: true, accessAdmin: true }), ['ws_block1']), []);
  assert.deepEqual(mailableImpactBlocks(impact, user({ superadmin: true }), ['email']), []);
  assert.deepEqual(impactDialogButtons(async () => {}, [], 1).map((b) => b.label), ['Jen archivovat', 'Storno']);
});

test('Issue #145: UI – archivace workshopu nejdřív volá /impact a dialog jde přes openModal, bez confirm()', () => {
  const catalogs = read('public/js/admin/windows/catalogs.js');
  const dialogs = read('public/js/admin/windows/catalog-dialogs.js');
  const modal = read('public/js/admin/windows/catalog-impact-modal.js');
  assert.match(dialogs, /isImpactCatalog\(detail\)/);
  assert.match(dialogs, /\/impact\?formId=/);
  assert.ok(!/\bconfirm\(/.test(modal), 'žádný nativní confirm() (ADR-005)');
  assert.match(modal, /adminState\.columnFilters\s*=/);
  assert.match(modal, /switchToTab\?\.\('email'\)/);
  assert.ok(catalogs.split('\n').length <= 600, 'catalogs.js musí zůstat do 600 řádků');
  assert.ok(dialogs.split('\n').length <= 600, 'catalog-dialogs.js musí zůstat do 600 řádků');
  assert.ok(modal.split('\n').length < 200, 'catalog-impact-modal.js do 200 řádků');
});
