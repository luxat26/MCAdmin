import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  db,
  tx,
  runMigrations,
  getAppliedMigrations,
  getCurrentEditionFormId,
  getForm,
  deleteRegistration,
  kvGet,
  kvSet
} from '../src/db.js';
import { refreshCatalogOptions } from '../src/services/catalog-options.service.js';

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
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
  if (cookie) headers.Cookie = cookie;
  return fetch(`${BASE}${url}`, {
    method,
    headers,
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
  });
}

let ipCounter = 100;
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.88.0.${ipCounter}` },
    body: JSON.stringify({
      slug,
      gdpr_consent: true,
      first_name: 'Jan',
      last_name: 'Testovací',
      ...data,
    }),
  });
}

function createTempAdmin(email, { canEdit = 0, canCreate = 0, canManageStudio = 0, canCatalogs = 0 } = {}) {
  const r = db.prepare(`
    INSERT INTO users (
      email, name, role, status, columns,
      can_edit, can_create, can_manage_studio, can_catalogs,
      access_admin, is_test, created_at
    )
    VALUES (?, 'Test Admin', 'admin', 'active', '["first_name","last_name"]', ?, ?, ?, ?, 1, 1, datetime('now'))
  `).run(email, canEdit, canCreate, canManageStudio, canCatalogs);
  return Number(r.lastInsertRowid);
}

/**
 * Připojí se na SSE `/api/kiosk/card-events?uid=...`, po přijetí `event: connected`
 * spustí `triggerAction()` a čeká na `event: card_updated`. Vždy čistě zavře spojení.
 */
async function waitForCardUpdatedSse(uid, triggerAction) {
  const sseUrl = new URL(`${BASE}/api/kiosk/card-events?uid=${encodeURIComponent(uid)}`);
  let req = null;
  let timer = null;
  try {
    return await new Promise((resolve, reject) => {
      req = http.get(sseUrl, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Neočekávaný status SSE: ${res.statusCode}`));
          return;
        }
        let buf = '';
        let triggered = false;
        res.on('data', async (chunk) => {
          buf += chunk.toString('utf8');
          if (!triggered && buf.includes('event: connected')) {
            triggered = true;
            try {
              await triggerAction();
            } catch (err) {
              req.destroy();
              reject(err);
            }
          }
          if (buf.includes('event: card_updated')) {
            req.destroy();
            resolve(buf);
          }
        });
        res.on('error', () => {});
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      timer = setTimeout(() => {
        req?.destroy();
        reject(new Error('SSE timeout waiting for card_updated'));
      }, 5000);
    });
  } finally {
    if (timer) clearTimeout(timer);
    try { req?.destroy(); } catch {}
  }
}

test('Napojení vlastních číselníků na vlastní pole & živá SSE obnova karty účastníka (#148)', async (t) => {
  const stamp = Date.now();
  const initialLive = kvGet('catalogs_live', false);
  const superCookie = await devLogin('superadmin@test.local');

  const roEmail = `readonly.cf.${stamp}@test.local`;
  const roUserId = createTempAdmin(roEmail, {});
  const roCookie = await devLogin(roEmail);

  const formId = getCurrentEditionFormId();
  const origForm = getForm(formId);
  const formSlug = origForm.slug;

  let customCatalogId = null;
  let customCatalogSlug = null;
  let textColId = null;
  let numColId = null;
  let activeRowId = null;
  let archivedRowId = null;
  let customFieldKey = null;
  const createdRegIds = [];

  let patchedRoomRow = null;
  let originalRoomData = null;
  let patchedTermRow = null;
  let originalTermData = null;
  let createdRoomId = null;

  try {
    await t.test('Migrace 014_custom_field_catalog_source je aplikována a idempotentní', () => {
      const applied = getAppliedMigrations(db);
      assert.ok(applied.some((m) => m.name === '014_custom_field_catalog_source'));
      assert.equal(runMigrations(db, tx).length, 0);
      const cols = new Set(db.prepare('PRAGMA table_info(custom_fields)').all().map((c) => c.name));
      assert.ok(cols.has('catalog_source'));
    });

    await t.test('Příprava vlastního číselníku se sloupci a řádky + auth/validace custom-fields', async () => {
      const catRes = await api(superCookie, 'POST', '/api/admin/catalogs', {
        name: `Týmy test ${stamp}`,
        group: 'Vlastní',
        formId: 1,
      });
      assert.equal(catRes.status, 200);
      const catBody = await catRes.json();
      customCatalogId = catBody.id;
      customCatalogSlug = catBody.slug;

      const addTextCol = await api(superCookie, 'POST', `/api/admin/catalogs/${customCatalogId}/columns`, {
        label: 'Zkratka',
        type: 'text',
      });
      assert.equal(addTextCol.status, 200);
      const afterText = await addTextCol.json();
      textColId = afterText.columns.find((c) => c.key === 'zkratka')?.id;
      assert.ok(textColId);

      const addNumCol = await api(superCookie, 'POST', `/api/admin/catalogs/${customCatalogId}/columns`, {
        label: 'Pořadí',
        type: 'number',
      });
      assert.equal(addNumCol.status, 200);
      const afterNum = await addNumCol.json();
      numColId = afterNum.columns.find((c) => c.key === 'poradi')?.id;
      assert.ok(numColId);

      const row1Res = await api(superCookie, 'POST', `/api/admin/catalogs/${customCatalogId}/rows`, {
        data: { name: 'Alfa tým', zkratka: 'ALF', poradi: 1 },
      });
      assert.equal(row1Res.status, 200);
      activeRowId = (await row1Res.json()).id;

      const row2Res = await api(superCookie, 'POST', `/api/admin/catalogs/${customCatalogId}/rows`, {
        data: { name: 'Starý tým', zkratka: 'OLD', poradi: 2 },
      });
      assert.equal(row2Res.status, 200);
      archivedRowId = (await row2Res.json()).id;

      const archRes = await api(superCookie, 'POST', `/api/admin/catalogs/${customCatalogId}/rows/${archivedRowId}/archive`, {
        archived: true,
      });
      assert.equal(archRes.status, 200);

      // 401 bez přihlášení
      assert.equal((await api(null, 'POST', '/api/admin/custom-fields', { label: 'Bez auth' })).status, 401);
      assert.equal((await api(null, 'PATCH', '/api/admin/custom-fields/neexistuje', { type: 'text' })).status, 401);

      // 403 pro admina bez práv úprav / studia
      assert.equal((await api(roCookie, 'POST', '/api/admin/custom-fields', { label: 'Bez práv' })).status, 403);
      assert.equal((await api(roCookie, 'PATCH', '/api/admin/custom-fields/neexistuje', { type: 'text' })).status, 403);

      // 400 pro neplatnou tabulku nebo ne-text/select sloupec
      const badTable = await api(superCookie, 'POST', '/api/admin/custom-fields', {
        label: `Špatná tabulka ${stamp}`,
        type: 'select',
        catalogSource: { catalog: 'neexistujici_ciselnik' },
      });
      assert.equal(badTable.status, 400);
      assert.match((await badTable.json()).error, /neexistuje/i);

      const badCol = await api(superCookie, 'POST', '/api/admin/custom-fields', {
        label: `Špatný sloupec ${stamp}`,
        type: 'select',
        catalogSource: { catalog: customCatalogSlug, column: 'poradi' },
      });
      assert.equal(badCol.status, 400);
      assert.match((await badCol.json()).error, /Text\/Výběr/i);

      // 200 založení vlastního pole s napojením na vlastní číselník
      const createRes = await api(superCookie, 'POST', '/api/admin/custom-fields', {
        label: `Tým ${stamp}`,
        type: 'select',
        options: ['Ruční 1', 'Ruční 2'],
        catalogSource: { catalog: customCatalogSlug, column: 'name' },
      });
      assert.equal(createRes.status, 200);
      const createdBody = await createRes.json();
      assert.equal(createdBody.ok, true);
      customFieldKey = createdBody.key;
      const cf = createdBody.customFields.find((f) => f.key === customFieldKey);
      assert.deepEqual(cf.catalogSource, { catalog: customCatalogSlug, column: 'name' });
      assert.deepEqual(cf.options, ['Ruční 1', 'Ruční 2']);

      // 404 pro neexistující klíč na PATCH
      const nfPatch = await api(superCookie, 'PATCH', '/api/admin/custom-fields/neexistujici_klic_123', { type: 'text' });
      assert.equal(nfPatch.status, 404);

      // 400 pro neplatný catalogSource na PATCH
      const badPatch = await api(superCookie, 'PATCH', `/api/admin/custom-fields/${customFieldKey}`, {
        type: 'select',
        catalogSource: { catalog: customCatalogSlug, column: 'poradi' },
      });
      assert.equal(badPatch.status, 400);

      // 200 PATCH změní sloupec na zkratka a zase zpět na name
      const patchCol = await api(superCookie, 'PATCH', `/api/admin/custom-fields/${customFieldKey}`, {
        type: 'select',
        catalogSource: { catalog: customCatalogSlug, column: 'zkratka' },
      });
      assert.equal(patchCol.status, 200);
      assert.deepEqual((await patchCol.json()).customField.catalogSource, { catalog: customCatalogSlug, column: 'zkratka' });

      const patchBack = await api(superCookie, 'PATCH', `/api/admin/custom-fields/${customFieldKey}`, {
        type: 'select',
        catalogSource: { catalog: customCatalogSlug, column: 'name' },
      });
      assert.equal(patchBack.status, 200);
      assert.deepEqual((await patchBack.json()).customField.catalogSource, { catalog: customCatalogSlug, column: 'name' });
    });

    await t.test('Životní cyklus při catalogs_live=true: optionsMeta, validace 409, kaskáda, ochrana mazání a manual override', async () => {
      const liveRes = await api(superCookie, 'PUT', '/api/admin/catalogs/live', { enabled: true });
      assert.equal(liveRes.status, 200);

      // GET /api/forms/:slug vrací jen aktivní položky z vlastního číselníku a optionsMeta
      const formJson = await (await fetch(`${BASE}/api/forms/${formSlug}`)).json();
      const field = formJson.fields.find((f) => f.key === customFieldKey);
      assert.ok(field, 'Vlastní pole musí být ve veřejném formuláři');
      assert.ok(field.options.includes('Alfa tým'));
      assert.equal(field.optionsMeta.length, 1);
      assert.equal(field.optionsMeta[0].value, 'Alfa tým');
      assert.equal(field.optionsMeta.some((m) => m.value === 'Starý tým'), false);

      // Veřejná registrace: neexistující možnost -> 400
      const invalidReg = await register(formSlug, {
        email: `cf.bad.${stamp}@test.local`,
        [customFieldKey]: 'Neexistující tým',
      });
      assert.equal(invalidReg.status, 400);

      // Veřejná registrace: archivovaná možnost -> 409
      const archivedReg = await register(formSlug, {
        email: `cf.arch.${stamp}@test.local`,
        [customFieldKey]: 'Starý tým',
      });
      assert.equal(archivedReg.status, 409);
      assert.ok((await archivedReg.json()).errors[customFieldKey]);

      // Veřejná registrace: aktivní možnost -> 200
      const okReg = await register(formSlug, {
        email: `cf.ok.${stamp}@test.local`,
        [customFieldKey]: 'Alfa tým',
      });
      assert.equal(okReg.status, 200);
      const okBody = await okReg.json();
      createdRegIds.push(okBody.internalId);

      // Kaskádové přejmenování řádku přepíše registraci a uloží alias
      const renameRes = await api(superCookie, 'PATCH', `/api/admin/catalogs/${customCatalogId}/rows/${activeRowId}`, {
        data: { name: 'Omega tým', zkratka: 'OMG', poradi: 1 },
      });
      assert.equal(renameRes.status, 200);
      const renameBody = await renameRes.json();
      assert.ok(Array.isArray(renameBody.cascade));
      assert.equal(renameBody.cascade[0].field, customFieldKey);
      assert.equal(renameBody.cascade[0].from, 'Alfa tým');
      assert.equal(renameBody.cascade[0].to, 'Omega tým');
      assert.equal(renameBody.cascade[0].count, 1);
      assert.ok(renameBody.aliases.name.includes('Alfa tým'));

      const regInDb = db.prepare(`SELECT "${customFieldKey}" AS val FROM registrations WHERE id = ?`).get(okBody.internalId);
      assert.equal(regInDb.val, 'Omega tým');

      // Otevřený formulář se starým názvem (aliasem) se při registraci přeloží na aktuální hodnotu
      const aliasReg = await register(formSlug, {
        email: `cf.alias.${stamp}@test.local`,
        [customFieldKey]: 'Alfa tým',
      });
      assert.equal(aliasReg.status, 200);
      const aliasBody = await aliasReg.json();
      createdRegIds.push(aliasBody.internalId);
      const aliasRegInDb = db.prepare(`SELECT "${customFieldKey}" AS val FROM registrations WHERE id = ?`).get(aliasBody.internalId);
      assert.equal(aliasRegInDb.val, 'Omega tým');

      // Ochrana proti smazání napojené tabulky i sloupce (409 Conflict)
      const delCatConflict = await api(superCookie, 'DELETE', `/api/admin/catalogs/${customCatalogId}`);
      assert.equal(delCatConflict.status, 409);
      assert.match((await delCatConflict.json()).error, /napojená otázka formuláře/i);

      // Přepneme na sloupec zkratka -> smazání sloupce zkratka vrátí 409
      await api(superCookie, 'PATCH', `/api/admin/custom-fields/${customFieldKey}`, {
        type: 'select',
        catalogSource: { catalog: customCatalogSlug, column: 'zkratka' },
      });
      const delColConflict = await api(superCookie, 'DELETE', `/api/admin/catalogs/${customCatalogId}/columns/${textColId}`);
      assert.equal(delColConflict.status, 409);
      assert.match((await delColConflict.json()).error, /napojená otázka formuláře/i);

      // Přepnutí formuláře na ruční seznam (optionsSource: 'manual')
      const overrideRes = await api(superCookie, 'PATCH', `/api/admin/forms/${formId}`, {
        fieldsConfig: {
          [customFieldKey]: { optionsSource: 'manual' },
        },
      });
      assert.equal(overrideRes.status, 200);

      const manualFormJson = await (await fetch(`${BASE}/api/forms/${formSlug}`)).json();
      const manualField = manualFormJson.fields.find((f) => f.key === customFieldKey);
      assert.deepEqual(manualField.options, ['Ruční 1', 'Ruční 2']);
      assert.equal(manualField.optionsMeta, undefined);
    });

    await t.test('Živý SSE push na kartu účastníka po změně číselníku, registrace a check-in scanu', async () => {
      await api(superCookie, 'PUT', '/api/admin/catalogs/live', { enabled: true });

      const blocks = await (await api(superCookie, 'GET', '/api/admin/catalogs/blocks')).json();
      const block1 = blocks.rows.find((r) => r.data.code === 'BLOK1');
      const terms = await (await api(superCookie, 'GET', '/api/admin/catalogs/workshop_terms')).json();
      const workshops = await (await api(superCookie, 'GET', '/api/admin/catalogs/workshops')).json();

      const term = terms.rows.find((r) => r.data.block === block1.id);
      assert.ok(term, 'Musí existovat termín BLOK1');
      const workshopName = workshops.rows.find((w) => w.id === term.data.workshop)?.data?.name;
      assert.ok(workshopName);

      const newRoomRes = await api(superCookie, 'POST', '/api/admin/catalogs/rooms/rows', {
        data: { name: `Sál ${stamp}`, code: `S${String(stamp).slice(-4)}`, location: `Původní křídlo ${stamp}` },
      });
      assert.equal(newRoomRes.status, 200);
      const roomRow = await newRoomRes.json();
      createdRoomId = roomRow.id;
      patchedRoomRow = roomRow;
      originalRoomData = { ...roomRow.data };

      patchedTermRow = term;
      originalTermData = { ...term.data };
      const attachRoomRes = await api(superCookie, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${term.id}`, {
        data: { ...term.data, room: roomRow.id },
      });
      assert.equal(attachRoomRes.status, 200);

      const createRegRes = await api(superCookie, 'POST', '/api/admin/registrations', {
        formId,
        data: {
          first_name: 'Karel',
          last_name: 'SseTest',
          email: `sse.kiosk.${stamp}@test.local`,
          ws_block1: workshopName,
        },
      });
      assert.equal(createRegRes.status, 200);
      const regId = (await createRegRes.json()).id;
      createdRegIds.push(regId);

      const testUid = `MC-${stamp.toString(16).slice(-8).toUpperCase()}`;
      const pairRes = await api(superCookie, 'PATCH', `/api/admin/kiosk/participants/${regId}`, {
        nfcUid: testUid,
      });
      assert.equal(pairRes.status, 200);

      // 1. SSE ping po úpravě místnosti v číselníku rooms + okamžitá změna v lookup
      const newLocation = `Nové křídlo ${stamp}`;
      const framesCatalog = await waitForCardUpdatedSse(testUid, async () => {
        const res = await api(superCookie, 'PATCH', `/api/admin/catalogs/rooms/rows/${roomRow.id}`, {
          data: { ...roomRow.data, location: newLocation },
        });
        assert.equal(res.status, 200);
      });
      assert.ok(framesCatalog.includes('event: card_updated'));

      const lookupAfterRoom = await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(testUid)}`)).json();
      assert.equal(lookupAfterRoom.card.workshop_details.ws_block1.location, newLocation);

      // 2. SSE ping po PATCH /api/admin/registrations/:id
      const framesReg = await waitForCardUpdatedSse(testUid, async () => {
        const res = await api(superCookie, 'PATCH', `/api/admin/registrations/${regId}`, {
          field: 'diet',
          value: 'Vegetariánská/Veganská',
        });
        assert.equal(res.status, 200);
      });
      assert.ok(framesReg.includes('event: card_updated'));
      const lookupAfterReg = await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(testUid)}`)).json();
      assert.equal(lookupAfterReg.card.diet, 'Vegetariánská/Veganská');

      // 3. SSE ping po prvním check-in scanu
      const framesScan = await waitForCardUpdatedSse(testUid, async () => {
        const res = await api(superCookie, 'POST', '/api/admin/kiosk/scan', { uid: testUid });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).alreadyCheckedIn, false);
      });
      assert.ok(framesScan.includes('event: card_updated'));
      const lookupAfterScan = await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(testUid)}`)).json();
      assert.equal(lookupAfterScan.card.is_checked_in, true);
    });
  } finally {
    if (patchedTermRow && originalTermData) {
      try {
        await api(superCookie, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${patchedTermRow.id}`, {
          data: originalTermData,
        });
      } catch {}
    }
    if (createdRoomId) {
      try { await api(superCookie, 'DELETE', `/api/admin/catalogs/rooms/rows/${createdRoomId}`); } catch {}
    } else if (patchedRoomRow && originalRoomData) {
      try {
        await api(superCookie, 'PATCH', `/api/admin/catalogs/rooms/rows/${patchedRoomRow.id}`, {
          data: originalRoomData,
        });
      } catch {}
    }
    if (customFieldKey) {
      try { await api(superCookie, 'DELETE', `/api/admin/custom-fields/${customFieldKey}`); } catch {}
    }
    if (customCatalogId) {
      try { await api(superCookie, 'DELETE', `/api/admin/catalogs/${customCatalogId}`); } catch {}
    }
    for (const id of createdRegIds) {
      try { deleteRegistration(id); } catch {}
    }
    try {
      await api(superCookie, 'PATCH', `/api/admin/forms/${formId}`, { fieldsConfig: origForm.fieldsConfig || {} });
    } catch {}
    try { db.prepare('DELETE FROM users WHERE id = ?').run(roUserId); } catch {}
    try {
      await api(superCookie, 'PUT', '/api/admin/catalogs/live', { enabled: initialLive === true });
      kvSet('catalogs_live', initialLive);
      refreshCatalogOptions();
    } catch {}
  }
});
