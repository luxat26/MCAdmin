import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  tx,
  audit,
  kvGet,
  kvSet,
  createForm,
  getForm,
  deleteForm,
  getCurrentEditionFormId,
  insertRegistration,
  getRegistration,
  deleteRegistration,
  updateRegistrationField,
} from '../src/db.js';
import { FIELDS, STATIC_OPTIONS, resolveFieldOptions, buildEffectiveField } from '../src/fields.js';
import { validateRegistration } from '../src/validate.js';
import { getCatalogDetail, createCatalog, deleteCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import {
  getCatalogState,
  invalidateCatalogState,
  refreshCatalogOptions,
  getFieldOptionsMeta,
  getAccommodationPricingHouses,
  isUnlimitedAccommodationHouse,
  getCatalogStatsMeta,
} from '../src/services/catalog-options.service.js';
import { updateRowWithCascade, revertAuditWithCatalogs } from '../src/services/catalog-migration.service.js';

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
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
    },
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}),
  });
}

let ipCounter = 10;
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.177.0.${ipCounter}` },
    body: JSON.stringify({
      slug,
      gdpr_consent: true,
      first_name: 'Karel',
      last_name: 'Ročníkový',
      ...data,
    }),
  });
}

test('PR2 unit: FIELDS se nikdy nemutuje, parita form 1, per-form catalogSource a getCatalogStatsMeta(null)', () => {
  const stamp = Date.now();
  const prevLive = kvGet('catalogs_live', false);
  let customCatId = null;
  let customDietRowId = null;

  try {
    // Přidáme do form 1 dočasnou dietu a zapneme catalogs_live
    const dietRow = createRow('diets', { name: `Parita Dieta ${stamp}` }, 'Test', { formId: 1 });
    customDietRowId = dietRow.id;
    kvSet('catalogs_live', true);
    invalidateCatalogState();

    // 1. FIELDS zůstává nedotčené (žádná globální mutace!)
    const rawDiet = FIELDS.find((f) => f.key === 'diet');
    assert.deepEqual(rawDiet.options, [...STATIC_OPTIONS.diet]);
    assert.equal(rawDiet.optionsFromCatalog, undefined);
    assert.equal(rawDiet.optionAliases, undefined);

    // 2. getCatalogState(1) a buildEffectiveField vrátí živé možnosti pro form 1
    const state1 = getCatalogState(1);
    assert.equal(state1.live, true);
    const effDiet = buildEffectiveField(rawDiet, null, state1);
    assert.equal(effDiet.optionsFromCatalog, true);
    assert.ok(effDiet.options.includes(`Parita Dieta ${stamp}`));
    assert.deepEqual(resolveFieldOptions(rawDiet, null, state1), effDiet.options);

    // Ruční override na formuláři vrátí STATIC_OPTIONS
    const effManual = buildEffectiveField(rawDiet, { optionsSource: 'manual' }, state1);
    assert.equal(effManual.optionsFromCatalog, false);
    assert.deepEqual(effManual.options, [...STATIC_OPTIONS.diet]);

    // Validace s catalogState projde pro položku z číselníku form 1, bez něj neprojde
    const okVal = validateRegistration(
      { first_name: 'Jan', last_name: 'Novák', email: `p1.${stamp}@test.local`, diet: `Parita Dieta ${stamp}` },
      null,
      { catalogState: state1 },
    );
    assert.equal(okVal.ok, true, JSON.stringify(okVal.errors));

    const staticVal = validateRegistration(
      { first_name: 'Jan', last_name: 'Novák', email: `p2.${stamp}@test.local`, diet: `Parita Dieta ${stamp}` },
      null,
      { catalogState: { ...state1, live: false } },
    );
    assert.equal(staticVal.ok, false);
    assert.ok(staticVal.errors.diet);

    // optionsMeta pro form 1 funguje stejně jako před refaktorem
    const meta1 = getFieldOptionsMeta(1, effDiet, null);
    assert.ok(Array.isArray(meta1));
    assert.ok(meta1.some((m) => m.value === `Parita Dieta ${stamp}`));

    // 3. Per-form catalogSource override v fieldsConfig
    const createdCat = createCatalog({ name: `Speciální ${stamp}`, group: 'Test' }, 'Test', { formId: 1 });
    customCatId = createdCat.id;
    createRow(customCatId, { name: `Spec Položka ${stamp}` }, 'Test');

    const overrideCfg = { team_role_desc: { type: 'select', catalogSource: { catalog: createdCat.slug, column: 'name' } } };
    const stateWithOverride = getCatalogState(1, overrideCfg);
    const teamDescField = FIELDS.find((f) => f.key === 'team_role_desc');
    const effOverride = buildEffectiveField(teamDescField, overrideCfg.team_role_desc, stateWithOverride);
    assert.equal(effOverride.optionsFromCatalog, true);
    assert.deepEqual(effOverride.options, [`Spec Položka ${stamp}`]);

    const overrideValid = validateRegistration(
      { first_name: 'Jan', last_name: 'Novák', email: `p3.${stamp}@test.local`, team_role_desc: `Spec Položka ${stamp}` },
      overrideCfg,
      { catalogState: stateWithOverride },
    );
    assert.equal(overrideValid.ok, true, JSON.stringify(overrideValid.errors));

    // 4. getCatalogStatsMeta(null) vrací null; getCatalogStatsMeta(1) vrací metadata
    assert.equal(getCatalogStatsMeta(null), null);
    assert.equal(getCatalogStatsMeta(0), null);
    assert.ok(getCatalogStatsMeta(1) !== null);
  } finally {
    if (customCatId) {
      try { deleteCatalog(customCatId, 'Test cleanup'); } catch {}
    }
    if (customDietRowId) {
      try { deleteRow('diets', customDietRowId, 'Test cleanup', { formId: 1 }); } catch {}
    }
    kvSet('catalogs_live', prevLive);
    refreshCatalogOptions();
  }
});

test('PR2 integrace: kaskáda přejmenování v ročníku 2 nezmění registraci ročníku 1; Time-Travel kanonizuje per form_id', () => {
  const stamp = Date.now();
  const prevLive = kvGet('catalogs_live', false);
  const createdRegIds = [];
  let form2Id = null;
  let diet1RowId = null;

  try {
    kvSet('catalogs_live', true);
    const sharedOldName = `Sdílená strava ${stamp}`;
    const renamedIn2 = `Nová strava 2027 ${stamp}`;

    const d1 = createRow('diets', { name: sharedOldName }, 'Test', { formId: 1 });
    diet1RowId = d1.id;

    // Založíme ročník 2 s klonem struktury (prázdné řádky kromě bloků) a přidáme stejný název diety
    const form2Slug = `tt-2027-${stamp}`;
    form2Id = createForm({ slug: form2Slug, title: `TT 2027 ${stamp}`, cloneCatalogsFrom: 1, actor: 'Test' });
    const diets2 = getCatalogDetail('diets', { formId: form2Id });
    const d2 = createRow(diets2.id, { name: sharedOldName }, 'Test');
    invalidateCatalogState();

    const reg1Id = insertRegistration({
      first_name: 'Adam',
      last_name: 'Ročník1',
      email: `tt1.${stamp}@test.local`,
      diet: sharedOldName,
    }, { formId: 1 });
    createdRegIds.push(reg1Id);

    const reg2Id = insertRegistration({
      first_name: 'Bára',
      last_name: 'Ročník2',
      email: `tt2.${stamp}@test.local`,
      diet: sharedOldName,
    }, { formId: form2Id });
    createdRegIds.push(reg2Id);

    // Přejmenujeme dietu v ročníku 2 -> kaskáda smí přepsat JEN registraci ročníku 2!
    const updatedRow = updateRowWithCascade(diets2.id, d2.id, { name: renamedIn2 }, 'Test', { formId: form2Id });
    assert.equal(updatedRow.cascade.length, 1);
    assert.equal(updatedRow.cascade[0].count, 1);
    assert.equal(getRegistration(reg1Id).diet, sharedOldName, 'registrace 2026 musí zůstat beze změny');
    assert.equal(getRegistration(reg2Id).diet, renamedIn2, 'registrace 2027 musí být přejmenována');

    // Time-Travel: upravíme reg2 ručně na jinou hodnotu a vrátíme zpět update na starý název -> kanonizace přepíše jen reg2 na renamedIn2
    let auditIdToRevert = null;
    tx(() => {
      updateRegistrationField(reg2Id, 'diet', 'Dočasná');
      audit({ actor: 'Test', action: 'update', registrationId: reg2Id, field: 'diet', oldValue: sharedOldName, newValue: 'Dočasná' });
      auditIdToRevert = db.prepare("SELECT MAX(id) AS id FROM audit_log WHERE action = 'update' AND registration_id = ?").get(reg2Id).id;
    });
    revertAuditWithCatalogs(auditIdToRevert, 'Test');
    assert.equal(getRegistration(reg2Id).diet, renamedIn2, 'Time-Travel přeloží alias podle form_id ročníku 2');
    assert.equal(getRegistration(reg1Id).diet, sharedOldName, 'registrace ročníku 1 zůstává nezměněna');
  } finally {
    for (const id of createdRegIds) {
      try { deleteRegistration(id); } catch {}
    }
    if (form2Id) {
      try { deleteForm(form2Id); } catch {}
    }
    if (diet1RowId) {
      try { deleteRow('diets', diet1RowId, 'Test cleanup', { formId: 1 }); } catch {}
    }
    kvSet('catalogs_live', prevLive);
    invalidateCatalogState();
  }
});

test('PR2 API: dva ročníky izolovaně (validace, ceník, column-values, field-options ADR-003, current-edition)', async (t) => {
  const stamp = Date.now();
  const superCookie = await devLogin('superadmin@test.local');
  const pepikCookie = await devLogin('pepik@test.local');
  const prevLive = (await (await api(superCookie, 'GET', '/api/admin/catalogs/live')).json()).enabled;
  const origEditionId = getCurrentEditionFormId();
  const form1 = getForm(1);

  let form2Id = null;
  let form2Slug = `mc-2027-${stamp}`;
  let diet1RowId = null;
  const createdRegIds = [];

  try {
    // Připravíme specifickou dietu v ročníku 1
    const diet2026 = `Strava 2026 ${stamp}`;
    const d1 = createRow('diets', { name: diet2026 }, 'Test', { formId: 1 });
    diet1RowId = d1.id;

    // Založíme ročník 2 přes API s cloneCatalogsFrom: 1
    const createRes = await api(superCookie, 'POST', '/api/admin/forms', {
      title: `Mission Camp 2027 ${stamp}`,
      slug: form2Slug,
      sheetTab: `MC27-${String(stamp).slice(-6)}`,
      cloneCatalogsFrom: 1,
    });
    assert.equal(createRes.status, 200, await createRes.clone().text());
    const createBody = await createRes.json();
    form2Id = createBody.form.id;

    // Ověříme prázdné číselníky (kromě kostry blocks) a klonované sloupce v ročníku 2
    assert.equal(getCatalogDetail('diets', { formId: form2Id }).rows.length, 0);
    assert.ok(getCatalogDetail('blocks', { formId: form2Id }).rows.length >= 9);

    // Naplníme ročník 2 odlišnou stravou, ubytováním (jiná cena 950 Kč) a workshopem v BLOK1
    const diet2027 = `Strava 2027 ${stamp}`;
    const house2027 = `Penzion 2027 ${stamp}`;
    const room2027 = `Apartmán 2027 ${stamp}`;
    const ws2027 = `Workshop 2027 ${stamp}`;

    createRow('diets', { name: diet2027 }, 'Test', { formId: form2Id });
    const h2 = createRow('houses', { name: house2027, short_name: 'P27', price_czk: 950, price_eur: 38, unlimited: false }, 'Test', { formId: form2Id });
    createRow('rooms_accommodation', { house: h2.id, name: room2027, beds: 2, price_czk: 950, price_eur: 38, audience: 'Kdokoli' }, 'Test', { formId: form2Id });
    const l2 = createRow('lecturers', { name: `Lektor 2027 ${stamp}` }, 'Test', { formId: form2Id });
    const w2 = createRow('workshops', { name: ws2027, lecturers: [l2.id] }, 'Test', { formId: form2Id });
    const b2 = getCatalogDetail('blocks', { formId: form2Id }).rows.find((r) => r.data.code === 'BLOK1');
    createRow('workshop_terms', { block: b2.id, workshop: w2.id, capacity: 10 }, 'Test', { formId: form2Id });

    // Zapneme catalogs_live (tím se také zneplatní serverová stateCache)
    assert.equal((await api(superCookie, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);

    await t.test('GET /api/forms/:slug vrací odlišné možnosti a organizátor vidí optionsFromCatalog', async () => {
      const f1Res = await api(superCookie, 'GET', `/api/forms/${form1.slug}`);
      assert.equal(f1Res.status, 200);
      const f1Body = await f1Res.json();
      const f1Diet = f1Body.allFields.find((f) => f.key === 'diet');
      assert.equal(f1Diet.optionsFromCatalog, true);
      assert.ok(f1Diet.options.includes(diet2026));
      assert.equal(f1Diet.options.includes(diet2027), false);

      const f2Res = await api(superCookie, 'GET', `/api/forms/${form2Slug}`);
      assert.equal(f2Res.status, 200);
      const f2Body = await f2Res.json();
      const f2Diet = f2Body.allFields.find((f) => f.key === 'diet');
      assert.equal(f2Diet.optionsFromCatalog, true);
      assert.deepEqual(f2Diet.options, [diet2027]);
      assert.deepEqual(f2Body.fields.find((f) => f.key === 'ws_block1').options, [ws2027]);
    });

    await t.test('POST /api/register validuje každý ročník i ceník proti jeho vlastním číselníkům', async () => {
      // Položka z 2027 neprojde v 2026 a naopak
      const cross1 = await register(form1.slug, { email: `cross1.${stamp}@test.local`, diet: diet2027 });
      assert.equal(cross1.status, 400);
      const cross2 = await register(form2Slug, { email: `cross2.${stamp}@test.local`, diet: diet2026 });
      assert.equal(cross2.status, 400);

      // Platná registrace do 2027 včetně ubytování za 950 Kč + Standard vstupenka (1100 Kč) = 2050 Kč
      const ok2 = await register(form2Slug, {
        email: `ok2027.${stamp}@test.local`,
        ticket_type: 'Standard',
        diet: diet2027,
        ws_block1: ws2027,
        accommodation: 'Ano',
        accommodation_house: house2027,
        accommodation_bed: `${room2027} / Lůžko 1`,
      });
      assert.equal(ok2.status, 200, await ok2.clone().text());
      const ok2Body = await ok2.json();
      createdRegIds.push(ok2Body.internalId);
      assert.equal(ok2Body.totalPrice, 2050);

      // Ověříme getAccommodationPricingHouses a isUnlimitedAccommodationHouse per formId v procesu
      const houses2 = getAccommodationPricingHouses(form2Id);
      assert.equal(houses2.length, 1);
      assert.equal(houses2[0].priceCzk, 950);
      assert.equal(isUnlimitedAccommodationHouse(form2Id, house2027), false);
    });

    await t.test('GET /api/admin/column-values?formId=2 vrací možnosti 2027 a při formId=all jen DB hodnoty', async () => {
      const res2 = await api(superCookie, 'GET', `/api/admin/column-values?formId=${form2Id}`);
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.deepEqual(body2.diet.map((x) => x.value), [diet2027]);
      assert.deepEqual(body2.ws_block1.map((x) => x.value), [ws2027]);

      const resAll = await api(superCookie, 'GET', '/api/admin/column-values?formId=all');
      assert.equal(resAll.status, 200);
      const bodyAll = await resAll.json();
      // Při formId=all nesmí obsahovat nepoužité předvyplněné položky ze STATIC_OPTIONS/číselníku
      assert.equal(bodyAll.diet.some((x) => x.value === diet2026), false);
      assert.ok(bodyAll.diet.some((x) => x.value === diet2027 && x.count >= 1));
    });

    await t.test('GET /api/admin/forms/:id/field-options respektuje ADR-003 (req.perms.columns)', async () => {
      assert.equal((await api(null, 'GET', `/api/admin/forms/${form2Id}/field-options`)).status, 401);
      assert.equal((await api(superCookie, 'GET', '/api/admin/forms/999999/field-options')).status, 404);

      const superRes = await api(superCookie, 'GET', `/api/admin/forms/${form2Id}/field-options`);
      assert.equal(superRes.status, 200);
      const superBody = await superRes.json();
      assert.equal(superBody.formId, form2Id);
      assert.deepEqual(superBody.fieldOptions.diet, { options: [diet2027], optionsFromCatalog: true });

      const pepikRes = await api(pepikCookie, 'GET', `/api/admin/forms/${form2Id}/field-options`);
      assert.equal(pepikRes.status, 200);
      const pepikBody = await pepikRes.json();
      // Pepík nemá oprávnění na diet ani ws_block1 ani allergies
      assert.equal(Object.hasOwn(pepikBody.fieldOptions, 'diet'), false);
      assert.equal(Object.hasOwn(pepikBody.fieldOptions, 'ws_block1'), false);
      assert.equal(Object.hasOwn(pepikBody.fieldOptions, 'allergies'), false);
      assert.ok(Object.hasOwn(pepikBody.fieldOptions, 'first_name'));
    });

    await t.test('PUT /api/admin/forms/:id/current-edition (401/403/404/200 + audit + /api/me + GET /forms)', async () => {
      assert.equal((await api(null, 'PUT', `/api/admin/forms/${form2Id}/current-edition`)).status, 401);
      assert.equal((await api(pepikCookie, 'PUT', `/api/admin/forms/${form2Id}/current-edition`)).status, 403);
      assert.equal((await api(superCookie, 'PUT', '/api/admin/forms/999999/current-edition')).status, 404);

      const setRes = await api(superCookie, 'PUT', `/api/admin/forms/${form2Id}/current-edition`);
      assert.equal(setRes.status, 200);
      const setBody = await setRes.json();
      assert.deepEqual(setBody, { ok: true, currentEditionFormId: form2Id });

      const meBody = await (await api(superCookie, 'GET', '/api/me')).json();
      assert.equal(meBody.currentEditionFormId, form2Id);

      const formsList = await (await api(superCookie, 'GET', '/api/admin/forms')).json();
      assert.equal(formsList.find((f) => f.id === form2Id)?.is_current_edition, true);
      assert.equal(formsList.find((f) => f.id === 1)?.is_current_edition, false);

      const auditEntry = db.prepare("SELECT * FROM audit_log WHERE action = 'current_edition_change' ORDER BY id DESC LIMIT 1").get();
      assert.ok(auditEntry);
      assert.equal(auditEntry.new_value, String(form2Id));

      // Aktuální ročník nelze smazat
      const delCurrent = await api(superCookie, 'DELETE', `/api/admin/forms/${form2Id}`);
      assert.equal(delCurrent.status, 400);

      // Vrátíme zpět původní ročník
      assert.equal((await api(superCookie, 'PUT', `/api/admin/forms/${origEditionId}/current-edition`)).status, 200);
    });
  } finally {
    try { await api(superCookie, 'PUT', `/api/admin/forms/${origEditionId}/current-edition`); } catch {}
    for (const id of createdRegIds) {
      try { deleteRegistration(id); } catch {}
    }
    if (form2Id) {
      try { await api(superCookie, 'DELETE', `/api/admin/forms/${form2Id}`); } catch {}
      try { deleteForm(form2Id); } catch {}
    }
    if (diet1RowId) {
      try { deleteRow('diets', diet1RowId, 'Test cleanup', { formId: 1 }); } catch {}
    }
    try { await api(superCookie, 'PUT', '/api/admin/catalogs/live', { enabled: prevLive }); } catch {}
  }
});
