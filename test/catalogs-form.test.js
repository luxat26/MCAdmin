import test from 'node:test';
import assert from 'node:assert/strict';
import { db, getCurrentEditionFormId, getForm, deleteRegistration } from '../src/db.js';
import { WORKSHOPS } from '../src/fields.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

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

let ipCounter = 0;
/** Veřejná registrace z vlastní IP, aby testy nenarazily na rate-limit. */
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.77.0.${ipCounter}` },
    body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Kapacita', ...data }),
  });
}

async function getFormField(slug, key) {
  const form = await (await fetch(`${BASE}/api/forms/${slug}`)).json();
  return form.fields.find((f) => f.key === key);
}

test('PR3: formulář čte číselníky jen se zapnutým catalogs_live', async (t) => {
  const stamp = Date.now();
  const formId = getCurrentEditionFormId();
  const origForm = getForm(formId);
  const slug = origForm.slug;
  const admin = await devLogin('superadmin@test.local');
  const email = (n) => `pr3.${n}.${stamp}@test.local`;

  const blocks = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
  const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1');
  const terms = await (await api(admin, 'GET', '/api/admin/catalogs/workshop_terms')).json();
  const workshops = await (await api(admin, 'GET', '/api/admin/catalogs/workshops')).json();
  const block1Terms = terms.rows.filter((r) => r.data.block === block1.id);
  const [termA, termB] = block1Terms;
  const nameOf = (term) => workshops.rows.find((w) => w.id === term.data.workshop).data.name;
  const tshirts = await (await api(admin, 'GET', '/api/admin/catalogs/tshirts')).json();
  const shirtS = tshirts.rows.find((r) => r.data.size === 'S' && r.data.color === 'Zelené');

  try {
    await t.test('vypnuto: platí ruční seznamy z fields.js, žádné optionsMeta', async () => {
      assert.equal((await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled, false);
      const field = await getFormField(slug, 'ws_block1');
      assert.deepEqual(field.options, WORKSHOPS.ws_block1);
      assert.equal(field.optionsMeta, undefined);
      const res = await register(slug, { email: email('off'), ws_block1: WORKSHOPS.ws_block1[0] });
      assert.equal(res.status, 200);
    });

    await t.test('zapnutí jen pro superadmina', async () => {
      const pepik = await devLogin('pepik@test.local');
      assert.equal((await api(pepik, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 403);
      const res = await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: true });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).enabled, true);
    });

    await t.test('zapnuto: hodnoty jsou názvy workshopů, popisek „Název – Lektor“', async () => {
      const field = await getFormField(slug, 'ws_block1');
      assert.ok(field.options.includes(nameOf(termA)));
      assert.ok(!field.options.some((o) => WORKSHOPS.ws_block1.includes(o)), 'staré texty „Název - Lektor“ už nejsou hodnoty');
      const meta = field.optionsMeta.find((m) => m.value === nameOf(termA));
      assert.match(meta.label, / – /);
      assert.equal(meta.capacity, null);
      assert.equal(meta.full, false);

      const old = await register(slug, { email: email('old'), ws_block1: WORKSHOPS.ws_block1[0] });
      assert.equal(old.status, 400);
      assert.ok((await old.json()).errors.ws_block1);
    });

    await t.test('plný termín vrátí 409 a ve formuláři je PLNO', async () => {
      assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${termA.id}`, { data: { capacity: 1 } })).status, 200);
      assert.equal((await register(slug, { email: email('a1'), ws_block1: nameOf(termA) })).status, 200);
      const full = await register(slug, { email: email('a2'), ws_block1: nameOf(termA) });
      assert.equal(full.status, 409);
      const body = await full.json();
      assert.match(body.errors.ws_block1, /plně obsazený/);

      const meta = (await getFormField(slug, 'ws_block1')).optionsMeta.find((m) => m.value === nameOf(termA));
      assert.deepEqual({ taken: meta.taken, left: meta.left, full: meta.full }, { taken: 1, left: 0, full: true });

      const occ = await (await api(admin, 'GET', `/api/admin/catalogs/workshop_terms/occupancy?formId=${formId}`)).json();
      assert.equal(occ.counts[termA.id], 2, 'Obsazeno chrání i přihlášku se starým textem „Název - Lektor“ (#355)');
    });

    await t.test('souběžné registrace na poslední místo: projde jen jedna', async () => {
      assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${termB.id}`, { data: { capacity: 1 } })).status, 200);
      const results = await Promise.all([
        register(slug, { email: email('c1'), ws_block1: nameOf(termB) }),
        register(slug, { email: email('c2'), ws_block1: nameOf(termB) }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    });

    await t.test('admin smí přeplnit s varováním', async () => {
      const res = await api(admin, 'POST', '/api/admin/registrations', {
        formId, data: { first_name: 'Admin', last_name: 'Přeplnil', email: email('admin'), ws_block1: nameOf(termA) },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.warnings.length, 1);
      assert.match(body.warnings[0], /nad kapacitu/);
    });

    await t.test('archivovaný termín: veřejně odmítnut, v adminu platný', async () => {
      const termC = block1Terms[2];
      assert.equal((await api(admin, 'POST', `/api/admin/catalogs/workshop_terms/rows/${termC.id}/archive`, { archived: true })).status, 200);
      const field = await getFormField(slug, 'ws_block1');
      assert.ok(field.options.includes(nameOf(termC)), 'archivovaná hodnota zůstává platná');
      assert.ok(!field.optionsMeta.some((m) => m.value === nameOf(termC)), 'veřejný formulář ji nenabízí');

      const pub = await register(slug, { email: email('arch'), ws_block1: nameOf(termC) });
      assert.equal(pub.status, 409);
      assert.match((await pub.json()).errors.ws_block1, /není v nabídce/);

      const reg = db.prepare('SELECT id FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('a1'));
      const edit = await api(admin, 'PATCH', `/api/admin/registrations/${reg.id}`, { field: 'ws_block1', value: nameOf(termC) });
      assert.equal(edit.status, 200);
    });

    await t.test('vyprodané tričko (velikost + barva) vrátí 409', async () => {
      assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/tshirts/rows/${shirtS.id}`, { data: { stock: 0 } })).status, 200);
      const res = await register(slug, { email: email('shirt'), tshirt_wanted: 'Ano', tshirt_size: 'S', tshirt_color: 'Zelené' });
      assert.equal(res.status, 409);
      assert.match((await res.json()).errors.tshirt_size, /vyprodané/);
      const none = await register(slug, { email: email('noshirt'), tshirt_wanted: 'Ne', tshirt_size: 'S', tshirt_color: 'Zelené' });
      assert.equal(none.status, 200, 'bez zájmu o tričko se sklad nehlídá');
    });

    await t.test('formulář může přepnout zdroj zpět na ruční seznam', async () => {
      db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify({ ws_block1: { optionsSource: 'manual' } }), formId);
      const field = await getFormField(slug, 'ws_block1');
      assert.deepEqual(field.options, WORKSHOPS.ws_block1);
      assert.equal(field.optionsMeta, undefined);
      assert.equal((await register(slug, { email: email('manual'), ws_block1: WORKSHOPS.ws_block1[1] })).status, 200);

      const reg = db.prepare('SELECT id FROM registrations WHERE form_id = ? AND email = ?').get(formId, email('manual'));
      const edit = await api(admin, 'PATCH', `/api/admin/registrations/${reg.id}`, { field: 'ws_block1', value: WORKSHOPS.ws_block1[2] });
      assert.equal(edit.status, 200, 'úprava v adminu respektuje ruční seznam formuláře');
      assert.deepEqual((await edit.json()).warnings, []);
    });
  } finally {
    await api(admin, 'POST', `/api/admin/catalogs/workshop_terms/rows/${block1Terms[2].id}/archive`, { archived: false });
    await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${termA.id}`, { data: { capacity: '' } });
    await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${termB.id}`, { data: { capacity: '' } });
    await api(admin, 'PATCH', `/api/admin/catalogs/tshirts/rows/${shirtS.id}`, { data: { stock: '' } });
    await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: false });
    db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify(origForm.fieldsConfig || {}), formId);
    for (const r of db.prepare('SELECT id FROM registrations WHERE form_id = ? AND email LIKE ?').all(formId, `pr3.%.${stamp}@test.local`)) {
      try { deleteRegistration(r.id); } catch {}
    }
  }
});
