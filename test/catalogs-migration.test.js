import test from 'node:test';
import assert from 'node:assert/strict';
import { db, getCurrentEditionFormId, getForm, insertRegistration, getRegistration, deleteRegistration } from '../src/db.js';
import { WORKSHOPS } from '../src/fields.js';
import { normalizeValue } from '../src/validate.js';
import { withAliases } from '../src/domain/catalog-values.js';
import { buildAliasMap } from '../src/domain/catalog-options.js';
import { splitWorkshopLabel } from '../src/domain/catalog-seed.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

// ------------------------------------------------------------ čistá logika ----

test('PR4 domain: aliasy starých názvů', async (t) => {
  await t.test('aliasy bez duplicit a bez aktuální hodnoty', () => {
    const next = withAliases({ name: ['A'] }, 'name', ['a', 'B', 'C'], 'C');
    assert.deepEqual(next.name, ['A', 'B']);
    const map = buildAliasMap([{ value: 'X', aliases: ['Y', 'Z'] }, { value: 'Z', aliases: [] }]);
    assert.deepEqual(map, { y: 'X' }, 'alias shodný s platnou hodnotou jiné položky se ignoruje');
  });

  await t.test('validace přeloží starý název na aktuální', () => {
    const col = { key: 'ws_block1', type: 'select', options: ['Modlitba'], optionAliases: { 'modlitba - jan': 'Modlitba' } };
    assert.deepEqual(normalizeValue(col, 'Modlitba - Jan'), { ok: true, value: 'Modlitba' });
    assert.equal(normalizeValue(col, 'Něco jiného').ok, false);
    assert.equal(normalizeValue({ ...col, options: ['Jiná'] }, 'Modlitba - Jan').ok, false, 'alias mimo povolený seznam neprojde');
  });
});

// --------------------------------------------------------------- API / DB ----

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
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

function register(slug, data) {
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.78.0.${Math.floor(Math.random() * 200) + 1}` },
    body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Migrace', ...data }),
  });
}

test('PR4: kaskáda přejmenování, aliasy a Time-Travel (bez průvodce migrace, #169)', async (t) => {
  const stamp = Date.now();
  const formId = getCurrentEditionFormId();
  const slug = getForm(formId).slug;
  const admin = await devLogin('superadmin@test.local');
  const wasLive = (await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled;
  assert.equal((await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);

  const [labelA, labelB] = WORKSHOPS.ws_block1;
  const titleA = splitWorkshopLabel(labelA).title;
  const titleB = splitWorkshopLabel(labelB).title;
  const email = (n) => `pr4.${n}.${stamp}@test.local`;
  const regA = insertRegistration({ first_name: 'Anna', last_name: 'Stará', email: email('a'), ws_block1: titleA }, { formId });
  const regB = insertRegistration({ first_name: 'Bára', last_name: 'Stará', email: email('b'), ws_block1: titleB }, { formId });

  const workshops = await (await api(admin, 'GET', '/api/admin/catalogs/workshops')).json();
  const workshopA = workshops.rows.find((r) => r.data.name === titleA);
  const renamed = `${titleA} (nově) ${stamp}`;
  let renamedActive = false;

  try {
    await t.test('průvodce Migrace hodnot je pryč: /migration* vrací 404', async () => {
      for (const [method, url] of [['GET', '/migration'], ['POST', '/migration/apply'], ['POST', '/migration/revert']]) {
        assert.equal((await api(admin, method, `/api/admin/catalogs${url}`, {})).status, 404, url);
      }
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, true, 'catalogs_live zůstává zapnutý');
    });

    let updateAuditId = 0;
    await t.test('kaskáda: přejmenování workshopu přepíše registrace v jedné akci', async () => {
      // Úpravy před přejmenováním: poslední update má v auditu starou hodnotu titleA.
      const edit = await api(admin, 'PATCH', `/api/admin/registrations/${regB}`, { field: 'ws_block1', value: titleA });
      assert.equal(edit.status, 200);
      const back = await api(admin, 'PATCH', `/api/admin/registrations/${regB}`, { field: 'ws_block1', value: titleB });
      assert.equal(back.status, 200);
      updateAuditId = db.prepare("SELECT MAX(id) AS id FROM audit_log WHERE action = 'update' AND registration_id = ?").get(regB).id;

      const res = await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopA.id}`, { data: { name: renamed } });
      assert.equal(res.status, 200, await res.clone().text());
      renamedActive = true;
      const row = await res.json();
      assert.ok(row.cascade.some((c) => c.field === 'ws_block1' && c.from === titleA && c.to === renamed));
      assert.equal(getRegistration(regA).ws_block1, renamed);
      assert.deepEqual(row.aliases.name.includes(titleA), true);
      const cascade = db.prepare("SELECT * FROM audit_log WHERE action = 'catalog_cascade' ORDER BY id DESC LIMIT 1").get();
      assert.ok(cascade.note.includes(renamed));
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'update' AND new_value = ?").get(renamed).n, 0,
        'kaskáda nezapisuje update po registracích');

      const old = await register(slug, { email: email('after-rename'), ws_block1: titleA });
      assert.equal(old.status, 200, 'starý název projde přes alias');
      assert.equal(db.prepare('SELECT ws_block1 FROM registrations WHERE email = ?').get(email('after-rename')).ws_block1, renamed);
    });

    await t.test('Time-Travel: vrácená stará hodnota se přeloží na aktuální název', async () => {
      const res = await api(admin, 'POST', `/api/admin/audit/${updateAuditId}/revert`, {});
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(getRegistration(regB).ws_block1, renamed, 'žádný sirotek po Time-Travel');
    });

    await t.test('Time-Travel: hromadný návrat kaskádu po kusech nevrací', async () => {
      const cascadeId = db.prepare("SELECT MAX(id) AS id FROM audit_log WHERE action = 'catalog_cascade' AND field = 'catalog:workshops'").get().id;
      const res = await api(admin, 'POST', `/api/admin/audit/${cascadeId}/rollback-to`, {});
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(getRegistration(regA).ws_block1, renamed);
      assert.ok(!db.prepare('SELECT reverted_at FROM audit_log WHERE id = ?').get(cascadeId).reverted_at);
      const revertOne = await api(admin, 'POST', `/api/admin/audit/${cascadeId}/revert`, {});
      assert.equal(revertOne.status, 400, 'kaskáda se nevrací samostatně');
    });

    await t.test('přejmenování zpět', async () => {
      const res = await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopA.id}`, { data: { name: titleA } });
      assert.equal(res.status, 200);
      renamedActive = false;
      assert.equal(getRegistration(regA).ws_block1, titleA);
      assert.ok(!(await res.json()).aliases.name.includes(titleA), 'aktuální název není mezi aliasy');
    });
  } finally {
    if (renamedActive) await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopA.id}`, { data: { name: titleA } });
    await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: wasLive });
    for (const r of db.prepare('SELECT id FROM registrations WHERE form_id = ? AND email LIKE ?').all(formId, `pr4.%.${stamp}@test.local`)) {
      try { deleteRegistration(r.id); } catch {}
    }
  }
});

// ---------------------------------------------------------------------- UI ----

test('#169 UI: okno Číselníky nemá průvodce Migrace hodnot', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync('public/admin.html', 'utf8');
  assert.ok(!html.includes('catalogMigrationBtn') && !html.includes('openCatalogMigrationDialog'));
  assert.ok(!fs.existsSync('public/js/admin/windows/catalog-migration.js'));
  assert.ok(!fs.readFileSync('public/js/admin/windows/catalogs.js', 'utf8').includes('catalog-migration'));
});
