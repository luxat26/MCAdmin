import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  createForm,
  deleteForm,
  getForm,
  getCurrentEditionFormId,
  setCurrentEditionFormId,
} from '../src/db.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { deleteLecturerAccount } from '../src/db/repos/lecturer-portal.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

let ipCounter = 1;
const nextIp = () => `10.99.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function adminApi(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

function portalApi(method, url, body, { ip = nextIp(), token = null } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    'X-Forwarded-For': ip,
  };
  if (token) headers['x-lecturer-token'] = token;
  return fetch(`${BASE}${url}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

test('Fáze 4a: lektorský portál, /api/program a /api/admin/catalogs po ročnících', async (t) => {
  const stamp = Date.now();
  const programToken = process.env.PROGRAM_API_TOKEN;
  assert.ok(programToken && programToken.length >= 16, 'Test runner musí nastavit PROGRAM_API_TOKEN');

  const origEditionId = getCurrentEditionFormId();
  const form1 = getForm(origEditionId);
  assert.ok(form1, 'Výchozí formulář musí existovat');

  const admin = await devLogin('superadmin@test.local');
  const sharedEmail = `per-edition.${stamp}@test.local`;

  const form2Id = createForm({
    slug: `rocnik-2027-${stamp}`,
    title: `Ročník 2027 (${stamp})`,
    actor: 'Test',
  });
  const form2 = getForm(form2Id);

  let account1Id = null;
  let lecturer1RowId = null;
  let ws1Id = null;
  let block1Id = null;
  let term1Id = null;
  let token1 = '';

  let token2 = '';

  try {
    await t.test('Ročník 1 (2026): založení účtu lektora a programového termínu', async () => {
      const subRes = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: sharedEmail,
        lecturer: { name: `Lektor 2026 ${stamp}`, stay_duration: 'Celý víkend', meals_wanted: 'Ano' },
        workshops: [{ name: `WS 2026 ${stamp}`, recording_consent: 'Ano' }],
      });
      assert.equal(subRes.status, 200, await subRes.clone().text());
      const sub = await subRes.json();
      token1 = sub.token;
      lecturer1RowId = sub.lecturer.id;
      ws1Id = sub.workshops[0].id;

      const blocks1 = await (await adminApi(admin, 'GET', `/api/admin/catalogs/blocks?formId=${origEditionId}`)).json();
      if (blocks1.rows.length) {
        block1Id = blocks1.rows[0].id;
      } else {
        block1Id = createRow('blocks', { code: `B26_${stamp}`, day: 'Sobota', time: '10:00' }, 'Test', { formId: origEditionId }).id;
      }
      term1Id = createRow('workshop_terms', { block: block1Id, workshop: ws1Id }, 'Test', { formId: origEditionId }).id;

      const cat1 = await (await adminApi(admin, 'GET', `/api/admin/catalogs/lecturers?formId=${origEditionId}`)).json();
      const row1 = cat1.rows.find((r) => r.id === lecturer1RowId);
      assert.equal(row1?.email, sharedEmail);
    });

    await t.test('Přepnutí current_edition_form_id na 2: stejný e-mail může mít nový účet, nevidí data z 2026', async () => {
      const sw = await adminApi(admin, 'PUT', `/api/admin/forms/${form2Id}/current-edition`);
      assert.equal(sw.status, 200);
      assert.equal(getCurrentEditionFormId(), form2Id);

      // Nově založený ročník má portál výchoze uzavřený, po otevření přijímá registrace
      const closedSchema = await (await portalApi('GET', '/api/lecturer-portal/schema')).json();
      assert.equal(closedSchema.isOpen, false);
      const open2 = await adminApi(admin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${form2Id}`, { isOpen: true });
      assert.equal(open2.status, 200);
      assert.equal((await open2.json()).isOpen, true);

      // Lookup v novém ročníku zatím e-mail nezná
      const lookupBeforeRes = await portalApi('POST', '/api/lecturer-portal/lookup', { email: sharedEmail });
      assert.equal(lookupBeforeRes.status, 200);
      const lookupBefore = await lookupBeforeRes.json();
      assert.equal(lookupBefore.exists, false);

      // Stejný e-mail založí nový účet v ročníku 2
      const sub2Res = await portalApi('POST', '/api/lecturer-portal/submit', {
        email: sharedEmail,
        lecturer: { name: `Lektor 2027 ${stamp}`, stay_duration: 'Pátek–Sobota', meals_wanted: 'Ne' },
        workshops: [{ name: `WS 2027 ${stamp}`, recording_consent: 'Ne' }],
      });
      assert.equal(sub2Res.status, 200, await sub2Res.clone().text());
      const sub2 = await sub2Res.json();
      token2 = sub2.token;
      assert.equal(sub2.lecturer.data.name, `Lektor 2027 ${stamp}`);
      assert.equal(sub2.workshops.length, 1);
      assert.equal(sub2.workshops[0].data.name, `WS 2027 ${stamp}`);
      assert.notEqual(sub2.lecturer.id, lecturer1RowId);

      // Session nového ročníku nevidí workshop z 2026
      const sess2 = await (await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(token2)}`)).json();
      assert.equal(sess2.workshops.some((w) => w.id === ws1Id), false);
    });

    await t.test('Token z roku 2026 vrací 410 PAST_EDITION na GET/PUT /session i POST /attachments s ownerRowId', async () => {
      const g = await portalApi('GET', `/api/lecturer-portal/session?token=${encodeURIComponent(token1)}`);
      assert.equal(g.status, 410);
      assert.equal((await g.json()).code, 'PAST_EDITION');

      const p = await portalApi('PUT', '/api/lecturer-portal/session', {
        token: token1,
        lecturer: { note: 'Pokus o úpravu starého ročníku' },
      });
      assert.equal(p.status, 410);
      assert.equal((await p.json()).code, 'PAST_EDITION');

      const att = await portalApi('POST', '/api/lecturer-portal/attachments', {
        token: token1,
        ownerSlug: 'lecturers',
        ownerRowId: lecturer1RowId,
        filename: 'photo.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('png').toString('base64'),
      });
      assert.equal(att.status, 410);
      assert.equal((await att.json()).code, 'PAST_EDITION');
    });

    await t.test('/api/admin/lecturer-portal/schema?formId= a PATCH /status izolovaně upravují ročník 2', async () => {
      assert.equal((await adminApi(admin, 'GET', '/api/admin/lecturer-portal/schema?formId=999999')).status, 404);
      assert.equal((await adminApi(admin, 'PATCH', '/api/admin/lecturer-portal/status?formId=999999', { isOpen: false })).status, 404);

      const close2 = await adminApi(admin, 'PATCH', `/api/admin/lecturer-portal/status?formId=${form2Id}`, { isOpen: false });
      assert.equal(close2.status, 200);
      assert.equal((await close2.json()).isOpen, false);

      const pub2 = await (await portalApi('GET', '/api/lecturer-portal/schema')).json();
      assert.equal(pub2.isOpen, false);

      // Schéma ročníku 1 zůstalo otevřené
      const admin1 = await (await adminApi(admin, 'GET', `/api/admin/lecturer-portal/schema?formId=${origEditionId}`)).json();
      assert.equal(admin1.isOpen, true);

      // Přidání volitelného pole jen do ročníku 2
      const admin2 = await (await adminApi(admin, 'GET', `/api/admin/lecturer-portal/schema?formId=${form2Id}`)).json();
      const nextFields = [
        ...admin2.fields,
        {
          id: `custom_note_${stamp}`,
          entity: 'lecturer',
          type: 'text',
          label: { cs: `Poznámka 2027 ${stamp}`, en: `Note 2027 ${stamp}` },
          required: false,
          visible: true,
        },
      ];
      const put2 = await adminApi(admin, 'PUT', `/api/admin/lecturer-portal/schema?formId=${form2Id}`, {
        fields: nextFields,
        isOpen: true,
      });
      assert.equal(put2.status, 200, await put2.clone().text());
      assert.equal((await put2.json()).isOpen, true);

      const pubAfter = await (await portalApi('GET', '/api/lecturer-portal/schema')).json();
      assert.equal(pubAfter.isOpen, true);
      assert.ok(pubAfter.fields.some((f) => f.label.cs === `Poznámka 2027 ${stamp}`));

      const admin1After = await (await adminApi(admin, 'GET', `/api/admin/lecturer-portal/schema?formId=${origEditionId}`)).json();
      assert.equal(admin1After.fields.some((f) => f.label.cs === `Poznámka 2027 ${stamp}`), false);
    });

    await t.test('GET /api/program vrací aktuální ročník + ?form=<slug> + 404 pro neznámý slug', async () => {
      const auth = { Authorization: `Bearer ${programToken}` };
      const cur = await (await fetch(`${BASE}/api/program`, { headers: auth })).json();
      assert.equal(cur.ok, true);
      assert.deepEqual(cur.edition, { slug: form2.slug, title: form2.title });
      assert.ok(cur.workshops.some((w) => w.name === `WS 2027 ${stamp}`));
      assert.equal(cur.workshops.some((w) => w.id === ws1Id), false);

      const bySlug = await (await fetch(`${BASE}/api/program?form=${encodeURIComponent(form1.slug)}`, { headers: auth })).json();
      assert.equal(bySlug.ok, true);
      assert.deepEqual(bySlug.edition, { slug: form1.slug, title: form1.title });
      assert.ok(bySlug.workshops.some((w) => w.id === ws1Id));
      assert.equal(bySlug.workshops.some((w) => w.name === `WS 2027 ${stamp}`), false);

      const missing = await fetch(`${BASE}/api/program?form=neexistuje-${stamp}`, { headers: auth });
      assert.equal(missing.status, 404);
    });

    await t.test('GET /api/admin/catalogs bez formId vrací 400, s ?formId=2 vrací číselníky formuláře 2', async () => {
      const noForm = await adminApi(admin, 'GET', '/api/admin/catalogs');
      assert.equal(noForm.status, 400);

      const badForm = await adminApi(admin, 'GET', '/api/admin/catalogs?formId=abc');
      assert.equal(badForm.status, 400);

      const missingForm = await adminApi(admin, 'GET', '/api/admin/catalogs?formId=999999');
      assert.equal(missingForm.status, 404);

      const res2 = await adminApi(admin, 'GET', `/api/admin/catalogs?formId=${form2Id}`);
      assert.equal(res2.status, 200);
      const list2 = await res2.json();
      assert.ok(list2.length > 0);
      assert.ok(list2.every((c) => c.formId === form2Id));
      assert.ok(list2.some((c) => c.slug === 'workshops'));
    });
  } finally {
    setCurrentEditionFormId(origEditionId, 'Test');
    try { deleteForm(form2Id); } catch {}
    if (account1Id) {
      try { deleteLecturerAccount(account1Id, { actor: 'Test' }); } catch {}
    } else {
      try {
        const { findLecturerAccountByEmail } = await import('../src/db/repos/lecturer-portal.repo.js');
        const acc = findLecturerAccountByEmail(sharedEmail, { formId: origEditionId });
        if (acc) deleteLecturerAccount(acc.id, { actor: 'Test' });
      } catch {}
    }
    if (term1Id) try { deleteRow('workshop_terms', term1Id, 'Test', { formId: origEditionId }); } catch {}
    if (ws1Id) try { deleteRow('workshops', ws1Id, 'Test', { formId: origEditionId }); } catch {}
    if (lecturer1RowId) try { deleteRow('lecturers', lecturer1RowId, 'Test', { formId: origEditionId }); } catch {}
  }
});
