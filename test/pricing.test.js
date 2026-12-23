import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { computePrice, resolveAccommodationPrice } from '../src/domain/pricing.js';
import { ACCOMMODATION_CONFIG } from '../src/fields.js';
import { computeStats } from '../src/stats.js';
import { db, createForm, deleteForm, deleteRegistration, getRegistration } from '../src/db.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { updateLivePriceTally, participantAccState } from '../public/js/participant/accommodation-picker.js';
import { updateConditionalFields } from '../public/js/participant/form-rules-ui.js';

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

let ipCounter = 0;
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.122.0.${ipCounter}` },
    body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Cenik', ...data }),
  });
}

test('computePrice: základní vstupenky a týmové slevy', () => {
  assert.equal(computePrice({ ticket_type: 'Standard' }).total, 1100);
  assert.equal(computePrice({}).total, 1100);
  assert.equal(computePrice({ ticket_type: 'Sobotár' }).total, 350);

  assert.equal(computePrice({ ticket_type: 'Standard', team_role: 'Core team (-100%)' }).total, 0);
  assert.equal(computePrice({ ticket_type: 'Standard', team_role: 'Kapela (-50%)' }).total, 550);
  assert.equal(computePrice({ ticket_type: 'Standard', team_role: 'Misijní tým (-200 Kč)' }).total, 900);

  assert.equal(computePrice({ ticket_type: 'Sobotár', team_role: 'Misijní tým (-200 Kč)' }).total, 150);
  assert.equal(computePrice({ ticket_type: 'Sobotár', team_role: 'Core team (-100%)' }).total, 0);
});

test('computePrice: ubytování (DM Matějčka, Sbory, vlastní, bez ubytování), tričko, dar a discounts', () => {
  const matejcka = computePrice(
    {
      ticket_type: 'Standard',
      accommodation_house: 'Domov mládeže – SŠ prof. Zdeňka Matějčka',
      accommodation_bed: 'Pokoj 01 / Lůžko 2',
    },
    { accommodationHouses: ACCOMMODATION_CONFIG },
  );
  assert.equal(matejcka.items.find((i) => i.kind === 'accommodation')?.amount, 1700);
  assert.equal(matejcka.total, 2800);

  const detmarovice = computePrice(
    {
      ticket_type: 'Standard',
      accommodation_house: 'Sbory',
      accommodation_bed: 'Dětmarovice / Lůžko 1',
    },
    { accommodationHouses: ACCOMMODATION_CONFIG },
  );
  assert.equal(detmarovice.items.find((i) => i.kind === 'accommodation')?.amount, 720);
  assert.equal(detmarovice.total, 1820);

  const svinov = computePrice(
    {
      ticket_type: 'Standard',
      accommodation_house: 'Sbory',
      accommodation_bed: 'Ostrava-Svinov / Lůžko 1',
    },
    { accommodationHouses: ACCOMMODATION_CONFIG },
  );
  assert.equal(svinov.items.find((i) => i.kind === 'accommodation')?.amount, 800);
  assert.equal(svinov.total, 1900);

  assert.equal(
    resolveAccommodationPrice({ accommodation_house: 'Vlastní ubytování', accommodation_bed: 'Vlastní ubytování' }, ACCOMMODATION_CONFIG).amount,
    0,
  );
  assert.equal(
    resolveAccommodationPrice({ accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' }, ACCOMMODATION_CONFIG).amount,
    0,
  );
  assert.equal(
    resolveAccommodationPrice({ accommodation_house: 'Sbory', accommodation_bed: '' }, ACCOMMODATION_CONFIG).amount,
    0,
  );

  // Shoda přes beds[] (živá struktura z /rooms)
  const liveHouses = [
    {
      name: 'Hotel Rada',
      priceCzk: 1700,
      unlimited: false,
      rooms: [{ name: 'Pokoj 05', priceCzk: 1700, beds: [{ bedLabel: 'Pokoj 05 / Lůžko 1' }] }],
    },
  ];
  assert.equal(
    resolveAccommodationPrice({ accommodation_house: 'hotel rada', accommodation_bed: 'Pokoj 05 / Lůžko 1' }, liveHouses).amount,
    1700,
  );

  // Tričko +350 a dar na halu +500
  const extras = computePrice({
    ticket_type: 'Standard',
    tshirt_wanted: 'Ano',
    hall_donation: '500 Kč',
  });
  assert.equal(extras.total, 1950);
  assert.equal(extras.items.find((i) => i.kind === 'tshirt')?.amount, 350);
  assert.equal(extras.items.find((i) => i.kind === 'donation')?.amount, 500);

  // Hook discounts + ochrana proti záporné ceně
  const withDiscounts = computePrice(
    { ticket_type: 'Standard', tshirt_wanted: 'Ano' },
    {
      discounts: [
        { label: 'Pravidlo -200', amount: 200 },
        { label: 'Pravidlo -10%', percent: 10 },
      ],
    },
  );
  // (1100 + 350) = 1450 -> -200 = 1250 -> -10% (125) = 1125
  assert.equal(withDiscounts.total, 1125);
  assert.equal(withDiscounts.items.filter((i) => i.kind === 'rule_discount').length, 2);

  const neverNegative = computePrice(
    { ticket_type: 'Sobotár' },
    { discounts: [{ label: 'Moc velká sleva', amount: 9999 }] },
  );
  assert.equal(neverNegative.total, 0);

  // Formátování popisků pravidlových slev (bez redundantního "Sleva (Sleva)")
  const emptyLabel = computePrice({ ticket_type: 'Standard' }, { discounts: [{ label: '', amount: 100 }] });
  const emptyItem = emptyLabel.items.find((i) => i.kind === 'rule_discount');
  assert.equal(emptyItem?.label, 'Sleva');
  assert.equal(emptyItem?.discountLabel, 'Sleva');

  const literalLabel = computePrice({ ticket_type: 'Standard' }, { discounts: [{ label: ' sleva ', amount: 100 }] });
  const literalItem = literalLabel.items.find((i) => i.kind === 'rule_discount');
  assert.equal(literalItem?.label, 'Sleva');
  assert.equal(literalItem?.discountLabel, 'sleva');

  const namedItem = withDiscounts.items.find((i) => i.kind === 'rule_discount');
  assert.equal(namedItem?.label, 'Sleva (Pravidlo -200)');
  assert.equal(namedItem?.discountLabel, 'Pravidlo -200');
});

test('computeStats: sečte čistá čísla "1700" i starý formát "1700 Kč"', () => {
  const stats = computeStats({
    allowedColumns: ['total_price', 'payment_status'],
    records: [
      { total_price: '1700', payment_status: 'Zaplaceno' },
      { total_price: '1700 Kč', payment_status: 'Čeká na platbu' },
      { total_price: '0', payment_status: 'Zaplaceno' },
      { total_price: '', payment_status: 'Čeká na platbu' },
    ],
  });
  assert.equal(stats.mc_finance.totalExpected, 3400);
  assert.equal(stats.mc_finance.totalPaid, 1700);
  assert.equal(stats.mc_finance.totalPending, 1700);
});

test('#122 API: GET /js/shared/pricing.js, POST /api/register přepočítá cenu a admin PATCH zachová ruční cenu', async (t) => {
  const stamp = Date.now();
  const slug = `pricing-${stamp}`;
  const formId = createForm({ slug, title: `Ceník ${stamp}` });
  const admin = await devLogin('superadmin@test.local');
  const createdIds = [];

  try {
    await t.test('GET /js/shared/pricing.js vrátí totožný modul bez import příkazů', async () => {
      const res = await fetch(`${BASE}/js/shared/pricing.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /javascript/);
      const served = await res.text();
      const disk = fs.readFileSync(path.join(process.cwd(), 'src', 'domain', 'pricing.js'), 'utf8');
      assert.equal(served, disk);
      assert.equal(/^\s*import\b/m.test(served), false, 'L0 browser modul nesmí obsahovat import');
    });

    await t.test('POST /api/register ignoruje podvrženou total_price a uloží čisté číslo v Kč', async () => {
      const res1 = await register(slug, {
        email: `pricing.1.${stamp}@test.local`,
        ticket_type: 'Standard',
        accommodation_house: 'Sbory',
        accommodation_bed: 'Dětmarovice / Lůžko 1',
        tshirt_wanted: 'Ano',
        hall_donation: '100 Kč',
        total_price: '1',
      });
      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      createdIds.push(body1.internalId);
      // 1100 + 720 + 350 + 100 = 2270
      assert.equal(body1.totalPrice, 2270);
      assert.equal(getRegistration(body1.internalId)?.total_price, '2270');

      const res2 = await register(slug, {
        email: `pricing.2.${stamp}@test.local`,
        ticket_type: 'Standard',
        gender: 'Muž',
        accommodation_house: 'Sbory',
        accommodation_bed: 'Ostrava-Svinov / Lůžko 1',
        total_price: '0 Kč',
      });
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      createdIds.push(body2.internalId);
      // 1100 + 800 = 1900
      assert.equal(body2.totalPrice, 1900);
      assert.equal(getRegistration(body2.internalId)?.total_price, '1900');

      const res3 = await register(slug, {
        email: `pricing.3.${stamp}@test.local`,
        ticket_type: 'Standard',
        team_role: 'Core team (-100%)',
        accommodation_house: 'Nepotřebuji ubytování',
        accommodation_bed: 'Bez ubytování',
        total_price: '-9999',
      });
      assert.equal(res3.status, 200);
      const body3 = await res3.json();
      createdIds.push(body3.internalId);
      assert.equal(body3.totalPrice, 0);
      assert.equal(getRegistration(body3.internalId)?.total_price, '0');
    });

    await t.test('Admin PATCH /api/admin/registrations/:id zachová ručně upravenou total_price', async () => {
      const targetId = createdIds[0];
      const patchRes = await fetch(`${BASE}/api/admin/registrations/${targetId}`, {
        method: 'PATCH',
        headers: {
          Cookie: admin,
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ field: 'total_price', value: '999' }),
      });
      assert.equal(patchRes.status, 200);
      const patchBody = await patchRes.json();
      assert.equal(patchBody.registration.total_price, '999');
      assert.equal(getRegistration(targetId)?.total_price, '999');
    });
  } finally {
    for (const id of createdIds) {
      deleteRegistration(id);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
    }
    deleteForm(formId);
  }
});

function buildParityDom(fields, initial) {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => { const on = force === undefined ? !set.has(c) : force; if (on) set.add(c); else set.delete(c); return on; },
    };
  };
  const items = {};
  const elements = {};
  for (const key of [...fields.map((f) => f.key), 'total_price']) {
    const item = { dataset: { fieldKey: key }, classList: makeClassList() };
    items[key] = item;
    elements[key] = {
      value: initial[key] ?? '',
      checked: false,
      disabled: false,
      dataset: {},
      closest(sel) {
        const classes = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        return classes.some((c) => item.classList.contains(c)) ? item : null;
      },
    };
  }
  const accWrapper = { classList: makeClassList() };
  const accRoot = { closest: (sel) => (sel === '.field-item' ? accWrapper : null) };
  const priceRoot = { innerHTML: '' };
  const form = {
    elements,
    querySelector: (sel) => { const m = sel.match(/data-field-key="([^"]+)"/); return m ? items[m[1]] || null : null; },
    querySelectorAll: (sel) => (sel === '[data-field-key]' ? Object.values(items) : []),
  };
  return {
    form,
    priceRoot,
    getElementById(id) {
      if (id === 'participantForm') return form;
      if (id === 'livePriceBreakdownRoot') return priceRoot;
      if (id === 'accommodationPickerRoot') return accRoot;
      if (id === 'f_accommodation_house') return elements.accommodation_house;
      if (id === 'f_accommodation_bed') return elements.accommodation_bed;
      return null;
    },
  };
}

test('#122 parita: DOM updateLivePriceTally() == POST /api/register == DB (vč. skrytých polí pravidlem i různých cen pokojů)', async () => {
  const stamp = Date.now();
  const slug = `pricing-parity-${stamp}`;
  const formId = createForm({ slug, title: `Parita ${stamp}` });
  const rules = [{
    id: 'hide-acc-shirt',
    enabled: true,
    when: { field: 'participant_group', op: 'eq', value: 'Přijedu jen na sobotu' },
    then: [
      { action: 'hide', fields: ['accommodation_house', 'accommodation_bed', 'tshirt_wanted'] },
      { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true },
    ],
  }];
  saveFormRules(formId, rules);

  const fields = [
    { key: 'participant_group', type: 'select', group: 'event' },
    { key: 'ticket_type', type: 'select', group: 'finance' },
    { key: 'tshirt_wanted', type: 'select', group: 'finance' },
    { key: 'team_role', type: 'select', group: 'finance' },
    { key: 'hall_donation', type: 'select', group: 'finance' },
    { key: 'accommodation_house', type: 'text', group: 'accommodation' },
    { key: 'accommodation_bed', type: 'text', group: 'accommodation' },
  ];

  const createdIds = [];
  const origDocument = globalThis.document;
  try {
    const roomsRes = await fetch(`${BASE}/api/forms/${slug}/rooms`);
    assert.equal(roomsRes.status, 200);
    const roomsData = await roomsRes.json();
    participantAccState.houses = roomsData.houses;

    // Scénář A: pokoj s rozdílnou cenou (Sbory -> Dětmarovice = 720 Kč) + tričko + dar
    const scenarioA = {
      participant_group: 'Jsem účastník MC (přijedu na celou dobu)',
      ticket_type: 'Standard',
      tshirt_wanted: 'Ano',
      team_role: 'Žádný',
      hall_donation: '200 Kč',
      accommodation_house: 'Sbory',
      accommodation_bed: 'Dětmarovice / Lůžko 1',
    };
    const domA = buildParityDom(fields, scenarioA);
    globalThis.document = domA;
    updateConditionalFields({ fields, rules });
    updateLivePriceTally();

    const apiResA = await register(slug, { email: `parity.a.${stamp}@test.local`, ...scenarioA });
    assert.equal(apiResA.status, 200);
    const bodyA = await apiResA.json();
    createdIds.push(bodyA.internalId);
    const dbA = getRegistration(bodyA.internalId);
    // 1100 (Standard) + 720 (Dětmarovice) + 350 (tričko) + 200 (dar) = 2370
    assert.equal(domA.form.elements.total_price.value, '2370');
    assert.equal(domA.form.elements.total_price.value, String(bodyA.totalPrice));
    assert.equal(String(bodyA.totalPrice), dbA?.total_price);

    // Scénář B: pravidlo skryje ubytování i tričko a zamkne vstupné na Sobotár (350 Kč)
    const scenarioB = {
      participant_group: 'Přijedu jen na sobotu',
      ticket_type: 'Standard',
      tshirt_wanted: 'Ano',
      team_role: 'Misijní tým (-200 Kč)',
      hall_donation: '0 Kč',
      accommodation_house: 'Sbory',
      accommodation_bed: 'Ostrava-Svinov / Lůžko 1',
    };
    const domB = buildParityDom(fields, scenarioB);
    globalThis.document = domB;
    updateConditionalFields({ fields, rules });
    updateLivePriceTally();

    const apiResB = await register(slug, { email: `parity.b.${stamp}@test.local`, ...scenarioB });
    assert.equal(apiResB.status, 200);
    const bodyB = await apiResB.json();
    createdIds.push(bodyB.internalId);
    const dbB = getRegistration(bodyB.internalId);
    // 350 (Sobotár) - 200 (Misijní tým) = 150; skryté tričko (350) i ubytování (800) se nepočítají
    assert.equal(domB.form.elements.total_price.value, '150');
    assert.equal(domB.form.elements.total_price.value, String(bodyB.totalPrice));
    assert.equal(String(bodyB.totalPrice), dbB?.total_price);
  } finally {
    participantAccState.houses = [];
    participantAccState.selectedHouseId = null;
    participantAccState.selectedBed = null;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
    for (const id of createdIds) {
      deleteRegistration(id);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
    }
    deleteForm(formId);
  }
});

test('#121 PR4 parita: slevová pravidla, all/any, řetězení set→discount, XSS, min 0 Kč a vypnuté pole', async () => {
  const stamp = Date.now();
  const slug = `discount-parity-${stamp}`;
  const formId = createForm({ slug, title: `Slevy parita ${stamp}`, fieldsConfig: { volunteer_areas: { enabled: false } } });
  saveFormRules(formId, [
    {
      id: 'r-fixed-all-any',
      enabled: true,
      when: {
        all: [
          { field: 'participant_group', op: 'eq', value: 'Jsem účastník MC (přijedu na celou dobu)' },
          { any: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'tshirt_wanted', op: 'eq', value: 'Ano' }] },
        ],
      },
      then: [{ action: 'discount', label: 'Včasná <script>alert(1)</script>', amount: 200 }],
    },
    { id: 'r-percent', enabled: true, when: { field: 'tshirt_wanted', op: 'eq', value: 'Ano' }, then: [{ action: 'discount', label: 'Tričko akce', percent: 10 }] },
    { id: 'r-chain-set', enabled: true, when: { field: 'referral_source', op: 'eq', value: 'Jiné' }, then: [{ action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true }] },
    { id: 'r-chain-discount', enabled: true, when: { field: 'ticket_type', op: 'eq', value: 'Sobotár' }, then: [{ action: 'discount', label: 'Sobotní bonus', amount: 150 }] },
    { id: 'r-disabled-field', enabled: true, when: { field: 'volunteer_areas', op: 'eq', value: 'VIP_HACK' }, then: [{ action: 'discount', label: 'Podvrh', amount: 500 }] },
    { id: 'r-huge', enabled: true, when: { field: 'feedback_note', op: 'eq', value: 'MAX_SLEVA' }, then: [{ action: 'discount', label: 'Plná sleva', amount: 10000 }] },
  ]);

  const createdIds = [];
  const origDocument = globalThis.document;
  try {
    const [formRes, roomsRes] = await Promise.all([fetch(`${BASE}/api/forms/${slug}`), fetch(`${BASE}/api/forms/${slug}/rooms`)]);
    assert.equal(formRes.status, 200);
    assert.equal(roomsRes.status, 200);
    const formMeta = await formRes.json();
    participantAccState.houses = (await roomsRes.json()).houses;
    assert.equal(formMeta.fields.some((f) => f.key === 'volunteer_areas'), false, 'vypnuté pole nesmí být ve veřejném formMeta.fields');

    const base = { participant_group: 'Jsem účastník MC (přijedu na celou dobu)', gender: 'Muž', ticket_type: 'Standard', tshirt_wanted: 'Ne', team_role: 'Žádný', hall_donation: '0 Kč', accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' };
    const verifyParity = async (tag, data, expectedPrice) => {
      const dom = buildParityDom(formMeta.fields, data);
      globalThis.document = dom;
      updateConditionalFields(formMeta);
      updateLivePriceTally();
      const res = await register(slug, { email: `disc.${tag}.${stamp}@test.local`, ...data });
      assert.equal(res.status, 200);
      const body = await res.json();
      createdIds.push(body.internalId);
      assert.equal(dom.form.elements.total_price.value, expectedPrice);
      assert.equal(String(body.totalPrice), expectedPrice);
      assert.equal(getRegistration(body.internalId)?.total_price, expectedPrice);
      return dom;
    };

    // 1. Pevná sleva v Kč + procentní sleva v pořadí (all/any + XSS-escapovaný popisek): (1100+350-200)*0.9 = 1125
    const dom1 = await verifyParity('1', { ...base, gender: 'Žena', tshirt_wanted: 'Ano' }, '1125');
    assert.match(dom1.priceRoot.innerHTML, /Sleva \(Včasná &lt;script&gt;alert\(1\)&lt;\/script&gt;\)/);
    assert.doesNotMatch(dom1.priceRoot.innerHTML, /<script>/);

    // 2. Řetězení set (lock: true) -> discount: referral_source='Jiné' -> Sobotár (350) -> -150 = 200
    await verifyParity('2', { ...base, referral_source: 'Jiné' }, '200');

    // 3. Ochrana proti záporné ceně (total_price === '0')
    await verifyParity('3', { ...base, referral_source: 'Jiné', feedback_note: 'MAX_SLEVA' }, '0');

    // 4. Ochrana proti podvržení vypnutého pole v fieldsConfig
    await verifyParity('4', { ...base, volunteer_areas: 'VIP_HACK' }, '1100');
  } finally {
    participantAccState.houses = [];
    participantAccState.selectedHouseId = null;
    participantAccState.selectedBed = null;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
    for (const id of createdIds) {
      deleteRegistration(id);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
    }
    deleteForm(formId);
  }
});

test('resolveAccommodationPrice: bez otázky na lůžko platí cena objektu, chybějící lůžko jinak 0 (#376)', () => {
  const houses = [
    { id: 'house_1', name: 'Hotel', priceCzk: 500, rooms: [{ name: 'Pokoj 1', priceCzk: 700, beds: [{ bedLabel: 'Pokoj 1 / Lůžko 1' }] }] },
    { id: 'house_2', name: 'Tělocvična', priceCzk: 150, unlimited: true },
    { id: 'nepotrebuji', name: 'Bydlím doma', priceCzk: 90, unlimited: true },
  ];
  const price = (house, bed, opts) => resolveAccommodationPrice({ accommodation_house: house, accommodation_bed: bed }, houses, opts).amount;
  assert.deepEqual([price('Hotel', ''), price('Hotel', '', { bedOffered: true }), price('Hotel', 'Pokoj 1 / Lůžko 1')], [0, 0, 700]);
  const only = { bedOffered: false };
  assert.deepEqual([price('hotel', '', only), price('Hotel', 'Pokoj 1 / Lůžko 1', only), price('Tělocvična', '', only)], [500, 500, 150]);
  assert.deepEqual([price('Bydlím doma', '', only), price('Neznámý', '', only), price('', '', only)], [0, 0, 0]);
  assert.equal(computePrice({ accommodation_house: 'Hotel' }, { accommodationHouses: houses, bedOffered: false }).total, 1600);
});
