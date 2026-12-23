// Issue #375: the public form page and POST /api/register apply the same built-in conditions, hidden answers
// are not stored, and rules that set or lock meals and selects are visible in the controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, getForm, getRegistration } from '../src/db.js';
import { findCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow, updateRow } from '../src/db/repos/catalog-rows.repo.js';
import { appendRowAliases } from '../src/db/repos/catalog-migration.repo.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { evaluateCondition, matchOption, resolveRules, withBuiltInRules, RULE_OPS } from '../src/domain/form-rules.js';
import { normalizeValue } from '../src/validate.js';
import { participantAccState, selectBed } from '../public/js/participant/accommodation-picker.js';
import {
  initParticipantForm, onSubmitParticipantForm, getWizardState, setWizardStateForTest, resetForAnotherRegistration,
} from '../public/js/participant.js';
import { createParticipantDocument } from './helpers/participant-mock-dom.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const realFetch = globalThis.fetch;
const FULL = 'Jsem účastník MC (přijedu na celou dobu)';
const SATURDAY = 'Přijedu jen na sobotu';
const NO_BED = { accommodation: 'Ne', accommodation_house: 'Nepotřebuji ubytování', accommodation_bed: 'Bez ubytování' };
const PRICES = {
  fee_standard: 900, fee_saturday: 300, discount_student: 200, discount_sibling: 200, discount_first_time: 100,
  meal_breakfast: 80, meal_lunch: 150, meal_dinner: 150, special_diet: 300, tshirt: 150,
};
const PLAN = 'Pátek (S, O, V), Sobota (S, O, V), Neděle (S, O, V), Pondělí (S)';
const on = { enabled: true };
const required = { required: true };
const when = (field, value, op = 'eq') => ({ field, op, value });
const rule = (cond, ...then) => ({ when: cond, then });
const hide = (...fields) => ({ action: 'hide', fields });
const set = (field, value, lock = false) => ({ action: 'set', field, value, lock });

let ipCounter = 0;
const nextIp = () => `10.75.${Math.floor((ipCounter += 1) / 250)}.${ipCounter % 250}`;

let adminCookie = '';
async function admin(method, url, body) {
  if (!adminCookie) {
    const res = await realFetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    assert.equal(res.status, 200);
    adminCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  }
  return realFetch(`${BASE}${url}`, {
    method, headers: { Cookie: adminCookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body && JSON.stringify(body),
  });
}

/** Runs `fn` with a temporary edition (optionally with a price list) and removes it with its registrations. */
async function withEdition({ fieldsConfig = {}, rules = [], prices = null }, fn) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const formId = createForm({ slug: `cond-375-${stamp}`, title: `Podmínky ${stamp}`, fieldsConfig });
  const { slug } = getForm(formId);
  let counter = 0;
  try {
    if (rules.length) tx(() => saveFormRules(formId, rules));
    if (prices) {
      const pricing = findCatalog('pricing', { formId });
      for (const row of db.prepare('SELECT id, data FROM catalog_rows WHERE catalog_id = ?').all(pricing.id)) {
        const amount = prices[JSON.parse(row.data).code];
        if (amount !== undefined) updateRow(pricing.id, row.id, { amount_czk: String(amount) }, 'Test', { formId });
      }
    }
    const email = () => `cond375.${(counter += 1)}.${stamp}@test.local`;
    const post = async (data) => {
      const res = await realFetch(`${BASE}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() },
        body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Podmínka', email: email(), ...data }),
      });
      const body = await res.json();
      return { status: res.status, body, row: res.ok ? getRegistration(body.internalId) : null };
    };
    await fn({ formId, slug, email, post });
  } finally {
    deleteForm(formId);
  }
}

/** Opens the real page modules over the real participant.html; requests go to the test server. */
async function withPage({ slug, email }, fn) {
  const original = { document: globalThis.document, window: globalThis.window, raf: globalThis.requestAnimationFrame, acc: { ...participantAccState } };
  const document = createParticipantDocument();
  const page = { document, posts: [], responses: [], form: document.getElementById('participantForm') };
  globalThis.document = document;
  globalThis.window = { location: { pathname: `/f/${slug}`, search: '' }, scrollTo() {}, addEventListener() {} };
  globalThis.requestAnimationFrame = () => {};
  globalThis.fetch = async (url, opts = {}) => {
    const res = await realFetch(`${BASE}${url}`, { ...opts, headers: { ...opts.headers, 'X-Forwarded-For': nextIp() } });
    const text = await res.text();
    if (opts.method === 'POST') {
      page.posts.push(JSON.parse(opts.body));
      page.responses.push({ status: res.status, body: JSON.parse(text) });
    }
    return new Response(text, { status: res.status });
  };
  page.el = (key) => page.form.elements[key];
  page.item = (key) => document.querySelector(`[data-field-key="${key}"]`);
  page.hidden = (key) => page.item(key).classList.contains('lg-rule-hidden');
  page.price = () => page.el('total_price').value;
  page.answer = (key, value) => {
    const el = page.el(key);
    if (el.type === 'checkbox') el.checked = value === 'Ano';
    else el.value = value;
    el.dispatchEvent({ type: 'input', bubbles: true });
    el.dispatchEvent({ type: 'change', bubbles: true });
  };
  page.meals = () => document.querySelectorAll('input[data-meal-day]');
  page.checkedMeals = () => page.meals().filter((b) => b.checked).map((b) => `${b.dataset.mealDay} ${b.dataset.mealType}`);
  page.clickMeal = (day, type) => {
    const box = page.meals().find((b) => b.dataset.mealDay === day && b.dataset.mealType === type);
    assert.equal(box.disabled, false);
    box.checked = !box.checked;
    box.dispatchEvent({ type: 'change', bubbles: true });
  };
  page.fillBasics = () => {
    page.answer('first_name', 'Test');
    page.answer('last_name', 'Podmínka');
    page.answer('email', email());
    page.el('gdpr_consent').checked = true;
  };
  page.submit = async () => {
    const before = page.responses.length;
    await onSubmitParticipantForm({ preventDefault() {} });
    assert.equal(page.responses.length, before + 1, `not sent: ${document.querySelectorAll('.visible').map((e) => `${e.id} ${e.textContent}`)}`);
    const res = page.responses.at(-1);
    return { ...res, row: res.status === 200 ? getRegistration(res.body.internalId) : null, sent: page.posts.at(-1) };
  };
  try {
    Object.assign(participantAccState, { houses: [], selectedHouseId: null, selectedBed: null, status: 'loading', pricing: null });
    await initParticipantForm();
    page.fillBasics();
    selectBed(NO_BED.accommodation_house, NO_BED.accommodation_bed, 0, 0, '');
    await fn(page);
  } finally {
    setWizardStateForTest({ steps: [], stepIndex: 0, meta: null });
    Object.assign(participantAccState, original.acc);
    globalThis.fetch = realFetch;
    for (const [key, value] of [['document', original.document], ['window', original.window], ['requestAnimationFrame', original.raf]]) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}

test('#375 L0: vestavěné podmínky se skládají s pravidly a bez spouštěcí otázky závislá pole skryjí', () => {
  const none = { tshirt_wanted: '', participant_group: '', sibling_discount: 'Ne', gender: '' };
  const hidden = (values, rules = [], base = none) => {
    const input = { ...base, ...values };
    return [...resolveRules(withBuiltInRules(rules, input), input).hiddenFields].sort();
  };
  const all = ['sibling_first_name', 'sibling_last_name', 'sobotar_meals', 'stay_afternoon_saturday', 'tshirt_color', 'tshirt_size'];
  assert.deepEqual(hidden({}), all, 'prázdná odpověď skrývá stejně jako „Ne“');
  assert.deepEqual(hidden({ tshirt_wanted: 'Ano', participant_group: SATURDAY.toUpperCase(), sibling_discount: 'Ano' }), []);
  assert.deepEqual(hidden({}, [], {}), all, 'chybějící otázka');
  assert.deepEqual(hidden({ tshirt_wanted: 'Mám zájem', participant_group: FULL }), all, 'žádná možnost pole neukáže');
  assert.ok(hidden({}, [rule(when('gender', '', 'empty'), set('tshirt_wanted', 'Ano', true))], {}).includes('tshirt_size'), 'chybějící otázku nenahradí ani pravidlo');
  assert.ok(hidden({ tshirt_wanted: 'Ano' }, [rule(when('gender', '', 'empty'), hide('tshirt_wanted'))]).includes('tshirt_size'), 'skrytá otázka na tričko skryje i velikost');
  assert.ok(!hidden({ gender: 'Muž' }, [rule(when('gender', 'Muž'), set('tshirt_wanted', 'Ano', true))]).includes('tshirt_size'), 'zamčené „Ano“ velikost ukáže');
  assert.equal(evaluateCondition({ field: 'x', op: 'not_contains', value: 'sobot' }, {}), true);
  assert.equal(RULE_OPS.includes('not_contains'), false, 'organizátorům se nové porovnání nenabízí');
});

test('#375 L0: výběr možnosti – přesná shoda, velikost písmen, starý název, jinak nic', () => {
  assert.equal(matchOption(['a', 'A'], 'A'), 'A');
  assert.equal(matchOption(['Sobotár'], ' SOBOTÁR '), 'Sobotár');
  assert.equal(matchOption(['Nový', 'Jiný'], 'Starý', { 'starý': 'nový' }), 'Nový');
  assert.equal(matchOption(['Nový'], 'Neznámý', { 'starý': 'Nový' }), undefined);
  assert.equal(matchOption(['Nový'], 'constructor', {}), undefined);
  const col = { type: 'select', options: ['a', 'A', 'Nový'], optionAliases: { 'starý': 'Nový' } };
  assert.deepEqual(['A', 'nový', 'STARÝ'].map((v) => normalizeValue(col, v).value), ['A', 'Nový', 'Nový']);
  assert.equal(normalizeValue(col, 'x').ok, false);
});

test('#375 server: povinné závislé pole se nevyžaduje, když je podmínka skryla, a zbytek po něm se neuloží', async () => {
  const fieldsConfig = { tshirt_size: required, tshirt_color: required, sobotar_meals: required, stay_afternoon_saturday: required };
  await withEdition({ fieldsConfig }, async ({ post }) => {
    const leftovers = { tshirt_size: 'L', tshirt_color: 'Bílé', sobotar_meals: 'Ano, oběd', stay_afternoon_saturday: 'Ano' };
    const keys = Object.keys(leftovers);
    for (const answers of [{ tshirt_wanted: 'Ne', participant_group: FULL }, { tshirt_wanted: '', participant_group: '' }, {}]) {
      for (const extra of [{}, leftovers]) {
        const res = await post({ ...answers, ...extra });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.deepEqual(keys.map((k) => res.row[k]), ['', '', '', '']);
      }
    }
    const missing = await post({ tshirt_wanted: 'ano', participant_group: SATURDAY });
    assert.equal(missing.status, 400);
    assert.deepEqual(Object.keys(missing.body.errors).sort(), [...keys].sort());
    const kept = await post({ tshirt_wanted: 'Ano', participant_group: SATURDAY, ...leftovers });
    assert.deepEqual(keys.map((k) => kept.row[k]), Object.values(leftovers));
  });
});

test('#375 ročník bez spouštěcí otázky nebo bez její možnosti: závislá pole jsou skrytá, nepovinná a neuloží se', async (t) => {
  const answers = { tshirt_size: 'L', tshirt_color: 'Bílé', sobotar_meals: 'Ano, oběd', stay_afternoon_saturday: 'Ano' };
  const keys = Object.keys(answers);
  const editions = {
    'vypnutá otázka': { tshirt_wanted: { enabled: false }, participant_group: { enabled: false } },
    'smazaná otázka': { tshirt_wanted: { deleted: true }, participant_group: { deleted: true } },
    'jiné možnosti': { tshirt_wanted: { options: ['Mám zájem', 'Nemám'] }, participant_group: { options: ['Celá akce', 'Jeden den'] } },
  };
  for (const [label, triggers] of Object.entries(editions)) {
    await t.test(label, async () => {
      const fieldsConfig = { ...triggers, ...Object.fromEntries(keys.map((k) => [k, required])) };
      await withEdition({ fieldsConfig }, async (edition) => {
        const { status, row } = await edition.post(answers);
        assert.equal(status, 200);
        assert.deepEqual(keys.map((k) => row[k]), ['', '', '', '']);
        await withPage(edition, async (page) => {
          assert.ok(keys.every((k) => page.hidden(k)));
          const sent = await page.submit();
          assert.equal(sent.status, 200, JSON.stringify(sent.body));
          assert.deepEqual(keys.map((k) => sent.row[k]), ['', '', '', '']);
        });
      });
    });
  }
});

test('#375 admin: podmínky formuláře se na ruční zápis a úpravu nevztahují', async () => {
  await withEdition({}, async ({ formId, email }) => {
    const created = await admin('POST', '/api/admin/registrations', {
      formId, data: { first_name: 'Ruční', last_name: 'Zápis', email: email(), tshirt_wanted: 'Ne', tshirt_size: 'L', sobotar_meals: 'Ano, oběd' },
    });
    assert.equal(created.status, 200);
    const { id } = db.prepare('SELECT id FROM registrations WHERE form_id = ?').get(formId);
    assert.equal(getRegistration(id).tshirt_size, 'L');
    assert.equal((await admin('PATCH', `/api/admin/registrations/${id}`, { data: { city: 'Ostrava' } })).status, 200);
    assert.deepEqual([getRegistration(id).tshirt_size, getRegistration(id).sobotar_meals], ['L', 'Ano, oběd']);
  });
});

test('#375 stránka: rozmyšlené tričko se neodešle, přepínání tam a zpět rozepsané odpovědi nesmaže', async () => {
  const rules = [rule(when('gender', 'Žena'), hide('promoter_name'))];
  await withEdition({ fieldsConfig: { tshirt_size: required, promoter_name: {} }, rules }, async (edition) => {
    await withPage(edition, async (page) => {
      page.answer('tshirt_wanted', 'Ano');
      page.answer('tshirt_size', 'L');
      page.answer('promoter_name', 'Někdo');
      page.answer('tshirt_wanted', 'Ne');
      page.answer('gender', 'Žena');
      assert.deepEqual([page.hidden('tshirt_size'), page.hidden('promoter_name')], [true, true]);
      assert.equal(page.el('tshirt_size').value, 'L', 'do odeslání zůstává ve formuláři');
      page.answer('gender', 'Muž');
      assert.equal(page.el('promoter_name').value, 'Někdo');
      page.answer('gender', 'Žena');

      const { status, sent, row, body } = await page.submit();
      assert.equal(status, 200);
      assert.deepEqual([sent.tshirt_wanted, sent.tshirt_size, sent.promoter_name], ['Ne', '', '']);
      assert.deepEqual([row.tshirt_size, row.promoter_name], ['', '']);
      assert.equal(String(body.totalPrice), page.price());
      // Pole z jiných kroků a skrytá pole výběru lůžka se posílají dál.
      assert.deepEqual([sent.first_name, sent.accommodation_house, sent.accommodation_bed], ['Test', NO_BED.accommodation_house, NO_BED.accommodation_bed]);
    });
  });
});

test('#375 stránka: pravidlo na výběr lůžka skryje objekt i lůžko a nic po něm nezůstane', async () => {
  const rules = [rule(when('gender', 'Muž'), hide('accommodation_bed')), rule(when('accommodation_house', 'Vlastní ubytování'), { action: 'discount', amount: 100 })];
  await withEdition({ rules }, async (edition) => {
    await withPage(edition, async (page) => {
      selectBed('Vlastní ubytování', 'Vlastní ubytování', 0, 0, '');
      assert.equal(page.price(), '1000');
      page.answer('gender', 'Muž');
      assert.equal(page.price(), '1100');
      const { row, sent, body } = await page.submit();
      assert.deepEqual([sent.accommodation, sent.accommodation_house, sent.accommodation_bed], ['Ne', '', '']);
      assert.deepEqual([row.accommodation, row.accommodation_house, row.accommodation_bed], ['Ne', '', '']);
      assert.equal(body.totalPrice, 1100);
    });
    const stale = await edition.post({ gender: 'Muž', accommodation: 'Ano', accommodation_house: 'Vlastní ubytování', accommodation_bed: 'Vlastní ubytování' });
    assert.deepEqual([stale.row.accommodation, stale.row.accommodation_house, stale.body.totalPrice], ['Ne', '', 1100], 'stejně i ze starší stránky');
  });
});

test('#375 stránka: pravidlo na jídla zaškrtne a zamkne mřížku, po odemčení se vrátí původní výběr', async () => {
  const rules = [
    rule(when('gender', 'Muž'), set('meals', 'pátek (v,o), SOBOTA (s)', true)),
    rule(when('gender', 'Žena'), set('meals', 'Pondělí (S)')),
  ];
  await withEdition({ rules, prices: PRICES }, async (edition) => {
    await withPage(edition, async (page) => {
      const all = page.document.querySelector('.meal-picker-all');
      assert.equal(page.meals().length, 10);
      page.clickMeal('Neděle', 'O');
      assert.equal(page.el('meals').value, 'Neděle (O)');
      assert.equal(page.price(), '1050');

      page.answer('gender', 'Muž');
      assert.deepEqual(page.checkedMeals(), ['Pátek O', 'Pátek V', 'Sobota S']);
      assert.ok(page.meals().every((b) => b.disabled) && all.disabled);
      assert.equal(page.price(), String(900 + 150 + 150 + 80));
      const locked = await page.submit();
      assert.equal(locked.row.meals, 'Pátek (O, V), Sobota (S)');
      assert.equal(String(locked.body.totalPrice), page.price());

      page.answer('gender', 'Žena');
      assert.deepEqual(page.checkedMeals(), ['Neděle O'], 'vlastní výběr účastníka má přednost před předvyplněním');
      assert.ok(page.meals().every((b) => !b.disabled) && !all.disabled);
      page.clickMeal('Neděle', 'O');
      page.answer('gender', 'Muž');
      page.answer('gender', 'Žena');
      assert.deepEqual(page.checkedMeals(), ['Pondělí S'], 'prázdný výběr se předvyplní');
      page.clickMeal('Pondělí', 'S');
      page.answer('city', 'Ostrava');
      assert.deepEqual(page.checkedMeals(), [], 'odškrtnuté předvyplnění se nevrací');
    });
  });
});

test('#375 stránka: klik na jídlo přepočítá i pravidla bez slevy a nezacyklí se', async () => {
  const rules = [
    rule(when('meals', 'Pátek', 'contains'), hide('lunch_friday'), set('allergies', 'Doplňte prosím')),
    rule(when('meals', '', 'empty'), hide('diet')),
  ];
  await withEdition({ rules, prices: PRICES, fieldsConfig: { lunch_friday: required } }, async (edition) => {
    await withPage(edition, async (page) => {
      let changes = 0;
      page.form.addEventListener('change', () => { changes += 1; });
      assert.deepEqual([page.hidden('lunch_friday'), page.hidden('diet')], [false, true]);
      page.clickMeal('Pátek', 'O');
      assert.deepEqual([page.hidden('lunch_friday'), page.hidden('diet')], [true, false]);
      assert.equal(page.el('allergies').value, 'Doplňte prosím');
      assert.equal(changes, 2, 'jedna událost od zaškrtávátka, jedna od pole meals');
      page.document.querySelector('.meal-picker-all').dispatchEvent({ type: 'click' });
      assert.equal(page.el('meals').value, PLAN);
      assert.equal(page.checkedMeals().length, 10);
      page.document.querySelector('.meal-picker-all').dispatchEvent({ type: 'click' });
      assert.deepEqual([page.el('meals').value, page.hidden('lunch_friday')], ['', false]);
    });
  });
});

test('#375 stránka: pravidlo vybere možnost bez ohledu na velikost písmen, neznámou nevymyslí', async () => {
  const rules = [
    rule(when('participant_group', SATURDAY), set('ticket_type', 'sobotár', true), set('hall_donation', '200 KČ'), set('translation_needed', 'Neexistuje', true)),
  ];
  await withEdition({ rules }, async (edition) => {
    await withPage(edition, async (page) => {
      const shown = (key) => page.item(key).querySelector('.lg-select-value').textContent;
      page.answer('ticket_type', 'VIP');
      page.answer('translation_needed', 'Ne díky');
      page.answer('participant_group', SATURDAY);
      assert.deepEqual([page.el('ticket_type').value, shown('ticket_type'), page.el('ticket_type').disabled], ['Sobotár', 'Sobotár', true]);
      assert.equal(page.el('hall_donation').value, '200 Kč');
      assert.deepEqual([page.el('translation_needed').value, shown('translation_needed')], ['', 'Vyberte možnost…']);
      assert.equal(page.price(), '550');
      page.answer('participant_group', FULL);
      assert.deepEqual([page.el('ticket_type').value, page.el('translation_needed').value], ['VIP', 'Ne díky'], 'odemčením se vrátí vlastní odpověď');

      page.answer('participant_group', SATURDAY);
      page.answer('gender', 'Muž');
      resetForAnotherRegistration();
      page.answer('participant_group', SATURDAY);
      page.answer('participant_group', FULL);
      assert.equal(page.el('ticket_type').value, '', 'nová přihláška nedostane odpověď té předchozí');
    });
  });
});

/** What the visitor sees must be what is stored, including the price. */
async function submitAsShown(page, key) {
  const shown = [page.el(key).value, page.price()];
  const { status, row, body } = await page.submit();
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([row[key], String(body.totalPrice)], shown);
}

test('#375 stránka: pravidlo závislé na poli, které samo zamyká, ho po další odpovědi zase uvolní', async (t) => {
  const lockType = (value) => set('ticket_type', value, true);
  const sale = { action: 'discount', amount: 100 };
  const cases = {
    'prázdné → Standard': { rules: [rule(when('ticket_type', '', 'empty'), lockType('Standard'))], first: '' },
    'VIP → Standard': { rules: [rule(when('ticket_type', 'VIP'), lockType('Standard'))], first: 'VIP' },
    'VIP → Standard se slevou': { rules: [rule(when('ticket_type', 'VIP'), lockType('Standard'), sale)], first: 'VIP' },
    'přes druhé pravidlo': { rules: [rule(when('hall_donation', '200 Kč'), lockType('Standard')), rule(when('ticket_type', '', 'empty'), set('hall_donation', '200 Kč', true))], first: '' },
    'přes skrytí sekce': { rules: [rule(when('ticket_type', 'VIP'), { action: 'hide_section', section: 'sec-catering' }), rule(when('diet', '', 'empty'), lockType('Standard'))], first: 'VIP', diet: 'Bezlepková' },
  };
  for (const [label, { rules, first, diet }] of Object.entries(cases)) {
    await t.test(label, async () => {
      await withEdition({ rules }, async (edition) => {
        await withPage(edition, async (page) => {
          if (diet) page.answer('diet', diet);
          if (first) page.answer('ticket_type', first);
          await submitAsShown(page, 'ticket_type');
          page.answer('email', edition.email());
          page.answer('city', 'Ostrava');
          page.answer('hall_donation', '0 Kč');
          page.answer('city', 'Brno');
          assert.equal(page.el('ticket_type').disabled, false);
          page.answer('ticket_type', 'Sobotár');
          page.answer('city', 'Ostrava');
          assert.deepEqual([page.el('ticket_type').value, page.el('ticket_type').disabled, page.price()], ['Sobotár', false, '350']);
          await submitAsShown(page, 'ticket_type');
        });
      });
    });
  }
});

test('#375 ubytování zamčené pravidlem zůstane, i když jiná akce skryje lůžko', async () => {
  const rules = [
    rule(when('participant_group', SATURDAY), set('accommodation_house', NO_BED.accommodation_house, true), hide('accommodation_bed')),
    rule(when('gender', 'Muž'), set('accommodation', 'Ano', true), hide('accommodation_house')),
    rule(when('gender', 'Žena'), set('accommodation_house', 'Vlastní ubytování', true), hide('accommodation_bed')),
  ];
  const stored = (row) => [row.accommodation, row.accommodation_house, row.accommodation_bed];
  await withEdition({ rules }, async (edition) => {
    db.prepare("UPDATE catalog_rows SET data = json_set(data, '$.price_czk', 70) WHERE json_extract(data, '$.name') = 'Vlastní ubytování' AND catalog_id IN (SELECT id FROM catalogs WHERE form_id = ?)").run(edition.formId);
    await withPage(edition, async (page) => {
      const house = participantAccState.houses.find((h) => h.rooms.length >= 30);
      selectBed(house.name, house.rooms[0].beds[0].bedLabel, 0, 0, '');
      for (const [key, value, expected] of [
        ['participant_group', SATURDAY, ['Ne', NO_BED.accommodation_house, '']],
        ['gender', 'Muž', ['Ano', '', '']],
        ['gender', 'Žena', ['Ne', 'Vlastní ubytování', '']],
      ]) {
        page.answer('participant_group', FULL);
        page.answer('email', edition.email());
        page.answer(key, value);
        assert.ok(page.document.getElementById('accommodationPickerRoot').closest('.lg-rule-hidden'));
        const { status, row, body } = await page.submit();
        assert.equal(status, 200, JSON.stringify(body));
        assert.deepEqual(stored(row), expected);
        assert.equal(page.price(), String(body.totalPrice));
      }
    });
  });
});

test('#375 stránka: pravidlo se starým názvem položky číselníku vybere novou', async () => {
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    await withEdition({}, async (edition) => {
      const { formId } = edition;
      const diets = findCatalog('diets', { formId });
      const { id } = createRow(diets.id, { name: 'Bezlepková strava' }, 'Test', { formId });
      const milkFree = createRow(diets.id, { name: 'Bez mléka' }, 'Test', { formId });
      tx(() => appendRowAliases(milkFree.id, 'name', ['Bez laktózy']));
      tx(() => appendRowAliases(id, 'name', ['Bez lepku']));
      tx(() => saveFormRules(formId, [
        rule(when('gender', 'Muž'), set('diet', 'BEZ LEPKU', true)),
        { ...rule(when('gender', 'Muž'), set('diet', 'Bez laktózy', true)), enabled: false },
      ]));
      assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
      await withPage(edition, async (page) => {
        const fields = getWizardState().formMeta.fields.filter((f) => f.optionAliases);
        assert.deepEqual(fields.map((f) => [f.key, f.optionAliases]), [['diet', { 'bez lepku': 'Bezlepková strava' }]], 'jen názvy ze zapnutých pravidel');
        page.answer('gender', 'Muž');
        assert.equal(page.el('diet').value, 'Bezlepková strava');
        assert.equal((await edition.post({ gender: 'Muž' })).row.diet, 'Bezlepková strava');
      });
    });
  } finally {
    await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive });
  }
});

/** Deterministic pseudo-random generator, so that a failure can be repeated. */
function randomizer(seed) {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  return { chance: (p) => next() < p, pick: (list) => list[Math.floor(next() * list.length)] };
}

test('#375 parita ceny a skrytých polí: náhodné odpovědi, stránka == server', async (t) => {
  const fieldsConfig = { is_student: on, first_time: on, sibling_discount: on, sibling_first_name: on, sibling_last_name: on, tshirt_size: required };
  const rules = [
    rule(when('participant_group', SATURDAY), { action: 'hide_section', section: 'sec-accommodation' }, set('ticket_type', 'SOBOTÁR', true), set('meals', 'sobota (o)', true)),
    rule(when('gender', 'Žena'), hide('tshirt_wanted'), set('diet', 'bezlepková')),
    rule(when('tshirt_size', 'XL'), { action: 'discount', amount: 90 }),
    rule(when('sobotar_meals', '', 'not_empty'), { action: 'discount', percent: 10 }),
    rule(when('country', 'SK'), set('accommodation_house', 'Vlastní ubytování', true), set('accommodation_bed', 'Vlastní ubytování', true), set('is_student', 'Ano', true)),
    rule(when('transport', 'Vlak'), hide('accommodation_house', 'meals')),
  ];
  // Pravidla závislá na poli, které sama mění (přímo i přes jiné pravidlo), vč. těch, která se nikdy neustálí.
  const looping = [
    rule(when('ticket_type', 'VIP'), set('ticket_type', 'Standard', true), { action: 'discount', amount: 60 }),
    rule(when('diet', '', 'empty'), set('hall_donation', '200 Kč', true)),
    rule(when('hall_donation', '200 Kč'), set('diet', 'Bezlepková', true), { action: 'discount', amount: 70 }),
    rule(when('team_role', 'Kapela (-50%)'), hide('team_role'), set('accommodation_house', 'Vlastní ubytování', true), hide('accommodation_bed')),
    rule(when('first_time', 'Ano'), set('first_time', 'Ne', true), set('gender', 'Žena')),
  ];
  const choices = {
    participant_group: ['', FULL, SATURDAY], gender: ['', 'Muž', 'Žena'], ticket_type: ['', 'Standard', 'Student', 'Sobotár', 'VIP'],
    tshirt_wanted: ['', 'Ano', 'Ne'], tshirt_size: ['', 'L', 'XL'], sobotar_meals: ['', 'Ano, oběd'], country: ['', 'SK'], transport: ['', 'Vlak'],
    team_role: ['', 'Kapela (-50%)', 'Misijní tým (-200 Kč)'], hall_donation: ['', '200 Kč'], diet: ['', 'Bezlepková', 'Bez omezení'],
    is_student: ['Ano', 'Ne'], first_time: ['Ano', 'Ne'], sibling_discount: ['Ano', 'Ne', 'Ne'],
  };
  const conditional = ['tshirt_size', 'tshirt_color', 'sobotar_meals', 'stay_afternoon_saturday', 'sibling_first_name', 'tshirt_wanted', 'meals'];

  for (const [label, prices, editionRules] of [['bez ceníku', null, rules], ['s ceníkem', PRICES, rules], ['pravidla závislá na vlastním poli', PRICES, looping]]) {
    await t.test(label, async () => {
      await withEdition({ fieldsConfig, rules: editionRules, prices }, async (edition) => {
        assert.equal((await edition.post({ first_name: 'Anna', last_name: 'Vzorová', tshirt_wanted: 'Ne' })).status, 200);
        await withPage(edition, async (page) => {
          const random = randomizer(375);
          const hotel = participantAccState.houses.find((h) => h.rooms.length >= 30);
          for (let i = 0; i < 12; i += 1) {
            page.answer('email', edition.email());
            page.answer('sibling_first_name', 'Anna');
            page.answer('sibling_last_name', 'Vzorová');
            // Odpovědi se mění postupně, takže za skrytými a zamčenými poli zůstávají starší.
            for (const [key, list] of Object.entries(choices)) if (!page.el(key).disabled && random.chance(0.5)) page.answer(key, random.pick(list));
            if (!page.hidden('tshirt_size') && !page.el('tshirt_size').value) page.answer('tshirt_size', 'L');
            for (const box of page.meals()) if (!box.disabled && random.chance(0.2)) page.clickMeal(box.dataset.mealDay, box.dataset.mealType);
            const inHotel = random.chance(0.5);
            selectBed(inHotel ? hotel.name : NO_BED.accommodation_house, inHotel ? hotel.rooms[i].beds[0].bedLabel : NO_BED.accommodation_bed, 0, 0, '');
            const context = `kolo ${i}`;
            const shown = [...Object.keys(choices), 'meals'].filter((key) => page.el(key).type !== 'checkbox' && !page.hidden(key)).map((key) => [key, page.el(key).value]);
            const { status, body, row, sent } = await page.submit();
            assert.equal(status, 200, `${context}: ${JSON.stringify(body)} ${JSON.stringify(sent)}`);
            assert.equal(page.price(), String(body.totalPrice), `${context}: ${JSON.stringify(sent)}`);
            assert.deepEqual(shown.map(([key]) => [key, row[key]]), shown, context);
            for (const key of conditional) if (page.hidden(key)) assert.deepEqual([editionRules === looping ? '' : sent[key], row[key]], ['', ''], `${context}: ${key}`); // neustálená pravidla vyprázdní až server
          }
        });
      });
    });
  }
});
