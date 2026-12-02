import test from 'node:test';
import assert from 'node:assert/strict';
import { db, getForm, deleteForm, getCurrentEditionFormId } from '../src/db.js';
import { insertRegistration } from '../src/db/repos/registrations.repo.js';
import { columnsForForm } from '../src/fields.js';
import { adminState, getColumnsForForm, getHiddenColumnKeysForForm } from '../public/js/admin/core/state.js';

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
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
  });
}

test('#196 columnsForForm a getColumnsForForm vynechají jen vlastní otázky jiných ročníků', () => {
  const cols = [
    { key: 'first_name', label: 'Jméno' },
    { key: 'diet', label: 'Strava' },
    { key: 'custom_2026', label: 'Otázka 2026', isCustom: true },
    { key: 'custom_2027', label: 'Otázka 2027', isCustom: true },
  ];
  const cfg2027 = { custom_2026: { deleted: true, enabled: false }, diet: { deleted: true } };
  assert.deepEqual(columnsForForm(cols, cfg2027).map((c) => c.key), ['first_name', 'diet', 'custom_2027']);
  assert.equal(columnsForForm(cols, null).length, 4);

  const orig = { cols: adminState.allMetaColumns, byForm: adminState.fieldOptionsByForm };
  try {
    adminState.allMetaColumns = cols;
    adminState.fieldOptionsByForm = { 2: { custom_2026: { options: [], hidden: true } } };
    assert.deepEqual(getColumnsForForm(2).map((c) => c.key), ['first_name', 'diet', 'custom_2027']);
    assert.deepEqual([...getHiddenColumnKeysForForm(2)], ['custom_2026']);
    assert.equal(getColumnsForForm(1).length, 4);
  } finally {
    adminState.allMetaColumns = orig.cols;
    adminState.fieldOptionsByForm = orig.byForm;
  }
});

const regColumns = () => new Set(db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name));
const customKeys = () => new Set(db.prepare('SELECT key FROM custom_fields').all().map((r) => r.key));

test('#196 vlastní otázky jsou nezávislé pro každý ročník', async (t) => {
  const stamp = Date.now();
  const admin = await devLogin('superadmin@test.local');
  const form1 = getForm(getCurrentEditionFormId());
  assert.ok(form1, 'Aktuální ročník musí existovat');

  async function createFormApi(suffix) {
    const res = await api(admin, 'POST', '/api/admin/forms', { title: `Ročník ${suffix} ${stamp}`, slug: `rocnik-${suffix}-${stamp}` });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()).form;
  }
  async function createField(formId, label) {
    const res = await api(admin, 'POST', '/api/admin/custom-fields', { label: `${label} ${stamp}`, type: 'text', formId });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()).key;
  }
  async function publicKeys(slug) {
    const res = await api(admin, 'GET', `/api/forms/${slug}`);
    assert.equal(res.status, 200);
    return new Set((await res.json()).fields.map((f) => f.key));
  }
  async function registrationColumns(formId) {
    const res = await api(admin, 'GET', `/api/admin/registrations?formId=${formId}`);
    assert.equal(res.status, 200);
    return new Set((await res.json()).columns);
  }

  const form2 = await createFormApi('2027');
  const createdForms = [form2.id];
  const createdKeys = [];

  try {
    let keyA = '';
    await t.test('nová otázka v 2027 se v 2026 neobjeví (formulář, sloupce, field-options)', async () => {
      keyA = await createField(form2.id, 'Otazka A');
      createdKeys.push(keyA);
      assert.equal(getForm(form1.id).fieldsConfig?.[keyA]?.deleted, true, '2026 musí mít otázku označenou jako smazanou');
      assert.ok(!getForm(form2.id).fieldsConfig?.[keyA]?.deleted, '2027 otázku vidí');

      assert.ok((await publicKeys(form2.slug)).has(keyA));
      assert.ok(!(await publicKeys(form1.slug)).has(keyA));

      assert.ok((await registrationColumns(form2.id)).has(keyA));
      assert.ok(!(await registrationColumns(form1.id)).has(keyA), 'Administrativa 2026 nesmí mít sloupec otázky 2027');

      const opts = await (await api(admin, 'GET', `/api/admin/forms/${form1.id}/field-options`)).json();
      assert.equal(opts.fieldOptions?.[keyA]?.hidden, true);
      const opts2 = await (await api(admin, 'GET', `/api/admin/forms/${form2.id}/field-options`)).json();
      assert.ok(!opts2.fieldOptions?.[keyA]?.hidden);
    });

    await t.test('nový ročník začíná bez vlastních otázek z jiných ročníků', async () => {
      const form3 = await createFormApi('2028');
      createdForms.push(form3.id);
      assert.equal(getForm(form3.id).fieldsConfig?.[keyA]?.deleted, true);
      assert.ok(!(await publicKeys(form3.slug)).has(keyA));
    });

    await t.test('uložení Studia 2026 se starou konfigurací otázku 2027 znovu nezapne', async () => {
      const staleCfg = { ...(form1.fieldsConfig || {}) };
      delete staleCfg[keyA];
      const res = await api(admin, 'PATCH', `/api/admin/forms/${form1.id}`, { fieldsConfig: staleCfg });
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(getForm(form1.id).fieldsConfig?.[keyA]?.deleted, true);
      assert.ok(!(await publicKeys(form1.slug)).has(keyA));
    });

    await t.test('smazání v 2027 nechá otázku v ročníku, který ji výslovně používá', async () => {
      const keyB = await createField(form2.id, 'Otazka B');
      createdKeys.push(keyB);
      const cfg1 = { ...(getForm(form1.id).fieldsConfig || {}), [keyB]: { enabled: true, deleted: false } };
      assert.equal((await api(admin, 'PATCH', `/api/admin/forms/${form1.id}`, { fieldsConfig: cfg1 })).status, 200);
      assert.ok((await publicKeys(form1.slug)).has(keyB));

      const del = await api(admin, 'DELETE', `/api/admin/custom-fields/${keyB}?formId=${form2.id}`);
      assert.equal(del.status, 200, await del.clone().text());
      assert.ok(customKeys().has(keyB), 'Definice zůstává, 2026 ji používá');
      assert.equal(getForm(form2.id).fieldsConfig?.[keyB]?.deleted, true);
      assert.ok(!(await publicKeys(form2.slug)).has(keyB));
      assert.ok((await publicKeys(form1.slug)).has(keyB), '2026 otázku dál má');
      assert.ok(regColumns().has(keyB));

      const del1 = await api(admin, 'DELETE', `/api/admin/custom-fields/${keyB}?formId=${form1.id}`);
      assert.equal(del1.status, 200);
      assert.ok(!customKeys().has(keyB), 'Nikdo ji nepoužívá → definice pryč');
      assert.ok(!regColumns().has(keyB), 'Prázdný sloupec se odstraní');
    });

    await t.test('smazání otázky s daty: definice pryč, sloupec i data zůstávají', async () => {
      const keyC = await createField(form2.id, 'Otazka C');
      createdKeys.push(keyC);
      const regId = insertRegistration({ first_name: 'Test', last_name: `CF ${stamp}` }, { formId: form2.id });
      db.prepare(`UPDATE registrations SET "${keyC}" = ? WHERE id = ?`).run('odpověď 2027', regId);

      const del = await api(admin, 'DELETE', `/api/admin/custom-fields/${keyC}?formId=${form2.id}`);
      assert.equal(del.status, 200, await del.clone().text());
      assert.ok(!customKeys().has(keyC));
      assert.ok(regColumns().has(keyC), 'Sloupec s daty se nemaže');
      assert.equal(db.prepare(`SELECT "${keyC}" AS v FROM registrations WHERE id = ?`).get(regId).v, 'odpověď 2027');
    });
  } finally {
    for (const id of createdForms.reverse()) {
      try { deleteForm(id); } catch {}
    }
    for (const key of createdKeys) {
      if (customKeys().has(key)) await api(admin, 'DELETE', `/api/admin/custom-fields/${key}?formId=${form1.id}`);
    }
    const cfg = { ...(getForm(form1.id).fieldsConfig || {}) };
    for (const key of createdKeys) delete cfg[key];
    await api(admin, 'PATCH', `/api/admin/forms/${form1.id}`, { fieldsConfig: cfg });
  }
});
