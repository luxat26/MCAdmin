import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPriceList, resolveFeeTier, normalizeMealsForPlan, computePrice, PRICE_LIST_ROWS,
} from '../src/domain/pricing.js';
import { PRICING_CATALOG } from '../src/domain/catalog-seed.js';
import { migratePricingCatalog } from '../src/db/migrations-catalogs.js';
import { db, createForm, deleteForm, getRegistration, deleteRegistration } from '../src/db.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const PLAN_2027 = 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)';
const ALL_MEALS = 'Čtvrtek (V), Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S, O)';

/** Ceník MC2027 z podkladu od organizátorů (#243). */
const PRICES_2027 = {
  fee_eb: { amount_czk: 700, valid_until: '2027-01-31' },
  fee_standard: { amount_czk: 900, valid_until: '2027-02-28' },
  fee_late: { amount_czk: 1100 },
  discount_student: { amount_czk: 200 },
  discount_sibling: { amount_czk: 200 },
  discount_first_time: { amount_czk: 100 },
  meal_breakfast: { amount_czk: 80 },
  meal_lunch: { amount_czk: 150 },
  meal_dinner: { amount_czk: 150 },
  meal_plan: { value: PLAN_2027 },
  special_diet: { amount_czk: 300 },
  tshirt: { amount_czk: 150 },
};

function rows2027() {
  return PRICE_LIST_ROWS.map((r) => ({ data: { code: r.code, amount_czk: null, valid_until: '', value: '', ...PRICES_2027[r.code] } }));
}

test('#243 ceník: bez ceny Standard zůstává výpočet jako dřív', () => {
  const skeleton = PRICING_CATALOG.rows.map((r) => ({ data: r.data }));
  assert.equal(buildPriceList(skeleton), null);
  assert.equal(buildPriceList([]), null);
  assert.equal(computePrice({ tshirt_wanted: 'Ano', is_student: 'Ano', meals: ALL_MEALS }, { priceList: null }).total, 1450);
});

test('#243 ceník: cenové vlny podle data odeslání včetně hranic', () => {
  const pl = buildPriceList(rows2027());
  assert.equal(resolveFeeTier(pl, '2026-12-10').key, 'eb');
  assert.equal(resolveFeeTier(pl, '2027-01-31').key, 'eb');
  assert.equal(resolveFeeTier(pl, '2027-02-01').key, 'standard');
  assert.equal(resolveFeeTier(pl, '2027-02-28').key, 'standard');
  assert.equal(resolveFeeTier(pl, '2027-03-01').key, 'late');

  const noLate = buildPriceList(rows2027().filter((r) => r.data.code !== 'fee_late'));
  assert.equal(resolveFeeTier(noLate, '2027-03-01').key, 'standard');
  assert.equal(computePrice({}, { priceList: pl, today: '2027-03-01' }).total, 1100);
});

test('#243 ceník: slevy student/sourozenec/nováček se sčítají jen z přihlášky', () => {
  const pl = buildPriceList(rows2027());
  const opts = { priceList: pl, today: '2027-02-10' };
  assert.equal(computePrice({ is_student: 'Ano' }, opts).total, 700);
  const all = computePrice({ is_student: 'Ano', sibling_discount: 'Ano', first_time: 'Ano', tshirt_wanted: 'Ano' }, opts);
  assert.equal(all.total, 400 + 150);
  assert.equal(all.items.filter((i) => i.kind === 'edition_discount').length, 3);

  // EB 700 − 500 slev = 200; u kapely (−50 %) 350 − 500 → přihláška 0, tričko se nesníží
  const band = computePrice({ team_role: 'Kapela (-50%)', is_student: 'Ano', sibling_discount: 'Ano', first_time: 'Ano', tshirt_wanted: 'Ano' }, { priceList: pl, today: '2027-01-01' });
  assert.equal(band.total, 150);
});

test('#243 ceník: jídla po kusech jen z nabídky, speciální strava a tričko', () => {
  const pl = buildPriceList(rows2027());
  assert.equal(normalizeMealsForPlan(ALL_MEALS, pl.mealPlan), PLAN_2027);
  const opts = { priceList: pl, today: '2027-02-10', specialDiets: ['Bezlepková'] };

  const allMeals = computePrice({ meals: ALL_MEALS }, opts);
  assert.equal(allMeals.total, 900 + 1220);

  assert.equal(computePrice({ meals: 'Sobota (O, V)', diet: 'Bez omezení' }, opts).total, 900 + 300);
  assert.equal(computePrice({ meals: 'Sobota (O, V)', diet: 'bezlepková' }, opts).total, 900 + 300 + 300);
  assert.equal(computePrice({ meals: '', diet: 'Bezlepková' }, opts).total, 900, 'bez jídla se příplatek nepočítá');

  assert.equal(computePrice({ tshirt_wanted: 'Ano' }, opts).total, 1050);
  const freeShirt = computePrice({ tshirt_wanted: 'Ano', team_role: 'Misijní tým (tričko zdarma)' }, opts);
  assert.equal(freeShirt.total, 900);
  assert.equal(freeShirt.items.find((i) => i.kind === 'tshirt')?.amount, 0);
  assert.equal(computePrice({ team_role: 'Komunikační tým (-150 Kč)' }, opts).total, 750);
});

test('#243 migrace 024: Ceník všem ročníkům a příplatek ve Stravě, opakovaně bez duplicit', () => {
  const mem = new DatabaseSync(':memory:');
  mem.exec(`
    CREATE TABLE forms (id INTEGER PRIMARY KEY);
    CREATE TABLE catalogs (id INTEGER PRIMARY KEY AUTOINCREMENT, form_id INTEGER NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '', is_system INTEGER NOT NULL DEFAULT 0, unique_keys TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (form_id, slug));
    CREATE TABLE catalog_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'text', options TEXT NOT NULL DEFAULT '[]', link_catalog_id INTEGER, link_multi INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0, is_required INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, UNIQUE (catalog_id, key));
    CREATE TABLE catalog_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, catalog_id INTEGER NOT NULL, data TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0, archived_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO forms (id) VALUES (1), (2);
    INSERT INTO catalogs (form_id, slug, name, sort_order, created_at, updated_at) VALUES (1, 'diets', 'Strava', 60, '', ''), (2, 'diets', 'Strava', 60, '', '');
  `);
  migratePricingCatalog(mem);
  migratePricingCatalog(mem);

  const pricing = mem.prepare("SELECT id, form_id, sort_order FROM catalogs WHERE slug = 'pricing' ORDER BY form_id").all();
  assert.deepEqual(pricing.map((c) => c.form_id), [1, 2]);
  assert.equal(pricing[0].sort_order, 70);
  for (const c of pricing) {
    const rows = mem.prepare('SELECT data FROM catalog_rows WHERE catalog_id = ?').all(c.id).map((r) => JSON.parse(r.data));
    assert.deepEqual(rows.map((r) => r.code), PRICE_LIST_ROWS.map((r) => r.code));
    assert.equal(mem.prepare('SELECT COUNT(*) AS n FROM catalog_columns WHERE catalog_id = ?').get(c.id).n, PRICING_CATALOG.columns.length);
  }
  const surcharge = mem.prepare("SELECT COUNT(*) AS n FROM catalog_columns WHERE key = 'surcharge'").get().n;
  assert.equal(surcharge, 2);
});

function setPricing(formId, prices) {
  const catalogId = db.prepare("SELECT id FROM catalogs WHERE form_id = ? AND slug = 'pricing'").get(formId).id;
  for (const row of db.prepare('SELECT id, data FROM catalog_rows WHERE catalog_id = ?').all(catalogId)) {
    const data = JSON.parse(row.data);
    if (prices[data.code]) db.prepare('UPDATE catalog_rows SET data = ? WHERE id = ?').run(JSON.stringify({ ...data, ...prices[data.code] }), row.id);
  }
}

test('#243 API: nový ročník má Ceník, /api/forms vrací ceník a registrace počítá cenu podle něj', async () => {
  const stamp = Date.now();
  const slug = `cenik-2027-${stamp}`;
  const formId = createForm({
    slug,
    title: `Ceník 2027 ${stamp}`,
    fieldsConfig: { is_student: { enabled: true }, first_time: { enabled: true } },
  });
  const ids = [];
  try {
    const today = new Date().toISOString().slice(0, 10);
    setPricing(formId, { ...PRICES_2027, fee_eb: { amount_czk: 700, valid_until: '2099-12-31' } });

    const meta = await (await fetch(`${BASE}/api/forms/${slug}`)).json();
    assert.equal(meta.pricing.priceList.fees[0].amount, 700);
    assert.deepEqual(Object.keys(meta.pricing.priceList.mealPlan), ['Pátek', 'Sobota', 'Neděle', 'Pondělí']);
    assert.ok(today < '2099-12-31');

    const res = await fetch(`${BASE}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.243.0.1' },
      body: JSON.stringify({
        slug, gdpr_consent: true, first_name: 'Test', last_name: 'Cenik2027', email: `cenik.${stamp}@test.local`,
        is_student: 'Ano', first_time: 'Ano', meals: ALL_MEALS, tshirt_wanted: 'Ano', total_price: '1',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    ids.push(body.internalId);
    const reg = getRegistration(body.internalId);
    // EB 700 − 200 student − 100 nováček + 1 220 jídla + 150 tričko
    assert.equal(reg.total_price, '1770');
    assert.equal(reg.meals, PLAN_2027, 'jídla mimo nabídku se neuloží');
  } finally {
    for (const id of ids) deleteRegistration(id, 'test');
    deleteForm(formId);
  }
});

test('#243 verify: Ceník upravený přes repo + dieta s příplatkem → getFormPricing, klon ročníku přebírá ceník', async () => {
  const { findCatalog, listRows } = await import('../src/db/repos/catalogs.repo.js');
  const { updateRow, createRow } = await import('../src/db/repos/catalog-rows.repo.js');
  const { getFormPricing, invalidateCatalogState } = await import('../src/services/catalog-options.service.js');
  const stamp = Date.now();
  let formA = null;
  let formB = null;
  try {
    formA = createForm({ slug: `cenik-verify-a-${stamp}`, title: `Ceník verify A ${stamp}` });
    assert.equal(getFormPricing(formA).priceList, null, 'kostra bez ceny Standard = legacy výpočet');

    const pricing = findCatalog('pricing', { formId: formA });
    for (const row of listRows(pricing.id)) {
      const p = PRICES_2027[row.data.code];
      if (!p) continue;
      const input = { ...p };
      if (input.amount_czk !== undefined) input.amount_czk = String(input.amount_czk); // jako z UI
      updateRow(pricing.id, row.id, input, 'Test', { formId: formA });
    }
    const diets = findCatalog('diets', { formId: formA });
    createRow(diets.id, { name: 'Bezlepková', surcharge: 'ano' }, 'Test', { formId: formA });
    createRow(diets.id, { name: 'Bez omezení', surcharge: false }, 'Test', { formId: formA });
    invalidateCatalogState(formA);

    const a = getFormPricing(formA);
    assert.equal(a.priceList.fees[0].amount, 700);
    assert.equal(a.priceList.fees[0].until, '2027-01-31');
    assert.deepEqual(a.specialDiets, ['Bezlepková']);
    const price = computePrice({ meals: PLAN_2027, diet: 'Bezlepková' }, { priceList: a.priceList, today: '2027-01-15', specialDiets: a.specialDiets });
    assert.equal(price.total, 700 + 1220 + 300);

    formB = createForm({ slug: `cenik-verify-b-${stamp}`, title: `Ceník verify B ${stamp}`, cloneCatalogsFrom: formA, actor: 'Test' });
    invalidateCatalogState(formB);
    const b = getFormPricing(formB);
    assert.deepEqual(b.priceList, a.priceList, 'klon ročníku přebírá vyplněný ceník');
    assert.equal(listRows(findCatalog('pricing', { formId: formB }).id).length, PRICE_LIST_ROWS.length, 'klon bez duplicitních řádků');
  } finally {
    if (formB) deleteForm(formB);
    if (formA) deleteForm(formA);
  }
});
