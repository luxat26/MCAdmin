import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, insertRegistration, getRegistration } from '../src/db.js';
import { WORKSHOPS } from '../src/fields.js';
import { normalizeValue } from '../src/validate.js';
import {
  proposeValueMapping, withAliases, buildReverseMapping, editDistance,
} from '../src/domain/catalog-migration.js';
import { buildAliasMap } from '../src/domain/catalog-options.js';
import { splitWorkshopLabel } from '../src/domain/catalog-seed.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

// ------------------------------------------------------------ čistá logika ----

test('PR4 domain: návrh mapování, aliasy a zpětné mapování', async (t) => {
  const items = [
    { value: 'Kniha - Proč je čtení důležité?', aliases: [] },
    { value: 'Modlitba', aliases: ['Modlitba v praxi'] },
  ];

  await t.test('přesná shoda je beze změny, alias a „Název - Lektor“ automaticky', () => {
    assert.deepEqual(proposeValueMapping('modlitba', items), { status: 'ok', target: 'Modlitba' });
    assert.deepEqual(proposeValueMapping('Modlitba v praxi', items), { status: 'auto', target: 'Modlitba' });
    assert.deepEqual(proposeValueMapping('Modlitba - Jan Novák', items, { workshop: true }), { status: 'auto', target: 'Modlitba' });
    // Překlep ze seedu (WORKSHOP_TITLE_ALIASES) se sloučí automaticky.
    assert.deepEqual(proposeValueMapping('Kniha - proč je čtení důležité - Lektor', items, { workshop: true }).status, 'auto');
  });

  await t.test('podobná hodnota je návrh, nesouvisející sirotek', () => {
    assert.deepEqual(proposeValueMapping('Modlitbaa', items), { status: 'suggest', target: 'Modlitba' });
    assert.deepEqual(proposeValueMapping('Úplně jiný workshop', items), { status: 'orphan', target: '' });
    assert.equal(editDistance('kitten', 'sitting'), 3);
  });

  await t.test('aliasy bez duplicit a bez aktuální hodnoty', () => {
    const next = withAliases({ name: ['A'] }, 'name', ['a', 'B', 'C'], 'C');
    assert.deepEqual(next.name, ['A', 'B']);
    const map = buildAliasMap([{ value: 'X', aliases: ['Y', 'Z'] }, { value: 'Z', aliases: [] }]);
    assert.deepEqual(map, { y: 'X' }, 'alias shodný s platnou hodnotou jiné položky se ignoruje');
  });

  await t.test('zpětné mapování dává přednost hodnotě z ručního seznamu', () => {
    const reverse = buildReverseMapping({ 'Láska je více - L': 'Láska', 'Láska je víc - L': 'Láska' }, ['Láska je víc - L']);
    assert.deepEqual(reverse, { láska: 'Láska je víc - L' });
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

function createTempUser(email, canCatalogs) {
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Migration Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canCatalogs ? 1 : 0).lastInsertRowid);
}

test('PR4: migrace hodnot, aliasy, kaskáda a Time-Travel', async (t) => {
  const stamp = Date.now();
  const slug = `catalogs-pr4-${stamp}`;
  const formId = createForm({ slug, title: `Číselníky PR4 ${stamp}` });
  const editorEmail = `migration.editor.${stamp}@test.local`;
  const readerEmail = `migration.reader.${stamp}@test.local`;
  const editorId = createTempUser(editorEmail, true);
  const readerId = createTempUser(readerEmail, false);
  const admin = await devLogin('superadmin@test.local');
  const editor = await devLogin(editorEmail);
  const reader = await devLogin(readerEmail);

  const [labelA, labelB] = WORKSHOPS.ws_block1;
  const titleA = splitWorkshopLabel(labelA).title;
  const titleB = splitWorkshopLabel(labelB).title;
  const orphan = `Zrušený workshop ${stamp} - Nikdo`;
  const email = (n) => `pr4.${n}.${stamp}@test.local`;
  const regA = insertRegistration({ first_name: 'Anna', last_name: 'Stará', email: email('a'), ws_block1: labelA }, { formId });
  const regOrphan = insertRegistration({ first_name: 'Olga', last_name: 'Sirotek', email: email('o'), ws_block1: orphan }, { formId });
  const regB = insertRegistration({ first_name: 'Bára', last_name: 'Stará', email: email('b'), ws_block1: labelB }, { formId });

  const workshops = await (await api(admin, 'GET', '/api/admin/catalogs/workshops')).json();
  const workshopA = workshops.rows.find((r) => r.data.name === titleA);
  const renamed = `${titleA} (nově) ${stamp}`;
  let renamedActive = false;
  let applied = false;

  try {
    await t.test('náhled: jen s canCatalogs, staré hodnoty automaticky, sirotek', async () => {
      assert.equal((await api(reader, 'GET', '/api/admin/catalogs/migration')).status, 403);
      const res = await api(editor, 'GET', '/api/admin/catalogs/migration');
      assert.equal(res.status, 200);
      const preview = await res.json();
      const ws1 = preview.fields.find((f) => f.key === 'ws_block1');
      assert.ok(ws1.options.includes(titleA));
      const a = ws1.values.find((v) => v.value === labelA);
      assert.deepEqual([a.status, a.target], ['auto', titleA]);
      assert.ok(a.count >= 1);
      assert.equal(ws1.values.find((v) => v.value === orphan).status, 'orphan');
      assert.ok(Array.isArray(preview.templates));
      assert.ok(!JSON.stringify(preview).includes('Stará'), 'náhled neobsahuje jména účastníků');
    });

    await t.test('bez přihlášení 401', async () => {
      for (const [method, url] of [['GET', '/migration'], ['POST', '/migration/apply'], ['POST', '/migration/revert']]) {
        assert.equal((await api('', method, `/api/admin/catalogs${url}`, {})).status, 401, url);
      }
    });

    await t.test('provedení smí jen superadmin', async () => {
      assert.equal((await api(editor, 'POST', '/api/admin/catalogs/migration/apply', {})).status, 403);
    });

    await t.test('neplatný cíl volby: nic se nezmění', async () => {
      const res = await api(admin, 'POST', '/api/admin/catalogs/migration/apply', { choices: { ws_block1: { [orphan]: 'Neexistuje' } } });
      assert.equal(res.status, 400);
      assert.equal(getRegistration(regA).ws_block1, labelA);
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, false);
    });

    await t.test('provedení: přepíše hodnoty, sirotka podle volby, zapne catalogs_live', async () => {
      const res = await api(admin, 'POST', '/api/admin/catalogs/migration/apply', { choices: { ws_block1: { [orphan]: titleB } } });
      assert.equal(res.status, 200, await res.clone().text());
      applied = true;
      const body = await res.json();
      assert.equal(body.state.status, 'applied');
      assert.ok(body.changed >= 3);
      assert.equal(getRegistration(regA).ws_block1, titleA);
      assert.equal(getRegistration(regB).ws_block1, titleB);
      assert.equal(getRegistration(regOrphan).ws_block1, titleB);
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, true);
      const entry = db.prepare("SELECT * FROM audit_log WHERE action = 'catalog_migration' ORDER BY id DESC LIMIT 1").get();
      assert.ok(JSON.parse(entry.old_value).some(([id, key, from]) => id === regA && key === 'ws_block1' && from === labelA));
    });

    await t.test('druhé spuštění je odmítnuto (409)', async () => {
      assert.equal((await api(admin, 'POST', '/api/admin/catalogs/migration/apply', {})).status, 409);
    });

    await t.test('alias: otevřený starý formulář pošle „Název - Lektor“ a uloží se název', async () => {
      const res = await register(slug, { email: email('old-form'), ws_block1: labelA });
      assert.equal(res.status, 200, await res.clone().text());
      const reg = db.prepare('SELECT ws_block1 FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('old-form'));
      assert.equal(reg.ws_block1, titleA);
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
      // Znovu přejmenovat: vrácení migrace musí poradit i s názvem změněným po migraci.
      assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopA.id}`, { data: { name: renamed } })).status, 200);
      renamedActive = true;
      assert.equal(getRegistration(regA).ws_block1, renamed);
    });

    await t.test('vrácení migrace: obnoví hodnoty, nové registrace překlopí, vypne catalogs_live', async () => {
      assert.equal((await api(editor, 'POST', '/api/admin/catalogs/migration/revert', {})).status, 403);
      const res = await api(admin, 'POST', '/api/admin/catalogs/migration/revert', {});
      assert.equal(res.status, 200, await res.clone().text());
      applied = false;
      assert.equal(getRegistration(regA).ws_block1, labelA);
      assert.equal(getRegistration(regOrphan).ws_block1, orphan);
      const added = db.prepare('SELECT ws_block1 FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('old-form'));
      assert.equal(added.ws_block1, labelA, 'registrace přidaná po migraci zůstane a překlopí se zpět');
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, false);
      assert.equal((await api(admin, 'POST', '/api/admin/catalogs/migration/revert', {})).status, 409);
    });
  } finally {
    if (renamedActive) await api(admin, 'PATCH', `/api/admin/catalogs/workshops/rows/${workshopA.id}`, { data: { name: titleA } });
    if (applied) await api(admin, 'POST', '/api/admin/catalogs/migration/revert', {});
    await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: false });
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(editorId, readerId);
    deleteForm(formId);
  }
});

// ---------------------------------------------------------------------- UI ----

test('PR4 UI: dialog Migrace hodnot', async (t) => {
  const fs = await import('node:fs');
  const ui = await import('../public/js/admin/windows/catalog-migration.js');
  const preview = {
    state: null,
    live: false,
    summary: { ok: 5, auto: 3, suggest: 1, orphan: 1 },
    templates: [{ kind: 'E-mail', name: 'Potvrzení <b>' }],
    fields: [{
      key: 'ws_block1', label: 'Blok 1', options: ['Modlitba', 'Kniha'],
      values: [
        { value: 'Modlitba', count: 5, status: 'ok', target: 'Modlitba' },
        { value: 'Modlitba - Jan', count: 3, status: 'auto', target: 'Modlitba' },
        { value: 'Knihaa', count: 1, status: 'suggest', target: 'Kniha' },
        { value: '<script>x</script>', count: 1, status: 'orphan', target: '' },
        { value: 'Nikdo nemá', count: 0, status: 'auto', target: 'Kniha' },
      ],
    }],
  };

  await t.test('zobrazí jen hodnoty k rozhodnutí, sirotek bez cíle, vše escapované', () => {
    assert.deepEqual(ui.migrationRowsToShow(preview.fields[0]).map((r) => r.value), ['Modlitba - Jan', 'Knihaa', '<script>x</script>']);
    const html = ui.migrationDialogBody(preview, { isSuperadmin: true });
    assert.ok(!html.includes('<script>x'), 'hodnoty jsou escapované');
    assert.ok(html.includes('Potvrzení &lt;b&gt;'));
    assert.ok(html.includes('data-mig-value="Knihaa"'));
    assert.match(html, /data-mig-value="&lt;script&gt;x&lt;\/script&gt;"[^>]*>\s*<option value="" selected>/, 'sirotek má předvybráno „ponechat“');
    assert.ok(!html.includes('Migraci může provést nebo vrátit jen superadmin'));
  });

  await t.test('bez superadmina a po provedení jen náhled bez výběrů', () => {
    assert.ok(!ui.migrationDialogBody(preview, { isSuperadmin: false }).includes('<select'));
    const applied = { ...preview, state: { status: 'applied', appliedAt: '2026-11-24 10:00:00', appliedBy: 'Admin', changed: 4 } };
    assert.ok(!ui.migrationDialogBody(applied, { isSuperadmin: true }).includes('<select'));
    assert.match(ui.describeMigrationState(applied.state, true), /proběhla 2026-11-24/);
  });

  await t.test('tlačítko v okně Číselníky', () => {
    const html = fs.readFileSync('public/admin.html', 'utf8');
    assert.ok(html.includes('id="catalogMigrationBtn"') && html.includes('openCatalogMigrationDialog()'));
  });
});
