// Issue #375: the public form page and POST /api/register apply the same built-in conditions, hidden answers
// are not stored, and rules that set or lock meals and selects are visible in the controls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, getForm, getRegistration } from '../src/db.js';
import { findCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { appendRowAliases } from '../src/db/repos/catalog-migration.repo.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { evaluateCondition, matchOption, resolveRules, withBuiltInRules, INTERNAL_FIELD_KEYS, RULE_OPS } from '../src/domain/form-rules.js';
import { getCatalogState } from '../src/services/catalog-options.service.js';
import { normalizeFormInput, normalizeValue } from '../src/validate.js';
import { readFormValues } from '../public/js/participant/form-rules-ui.js';
import { participantAccState, selectBed } from '../public/js/participant/accommodation-picker.js';
import { getWizardState, resetForAnotherRegistration } from '../public/js/participant.js';
import { NO_BED, admin, withEdition, withPage } from './helpers/participant-page.js';

const FULL = 'Jsem účastník MC (přijedu na celou dobu)';
const SATURDAY = 'Přijedu jen na sobotu';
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

test('#375 L0: vestavěné podmínky se skládají s pravidly a bez spouštěcí otázky závislá pole skryjí', () => {
  const bed = { accommodation_house: '', accommodation_bed: '' };
  const none = { tshirt_wanted: '', participant_group: '', sibling_discount: 'Ne', gender: '', ...bed };
  const hidden = (values, rules = [], base = none) => {
    const input = { ...base, ...values };
    return [...resolveRules(withBuiltInRules(rules, input), input).hiddenFields].sort();
  };
  const all = ['sibling_first_name', 'sibling_last_name', 'sobotar_meals', 'stay_afternoon_saturday', 'tshirt_color', 'tshirt_size'];
  assert.deepEqual(hidden({}), all, 'prázdná odpověď skrývá stejně jako „Ne“');
  assert.deepEqual(hidden({ tshirt_wanted: 'Ano', participant_group: SATURDAY.toUpperCase(), sibling_discount: 'Ano' }), []);
  assert.deepEqual(hidden({}, [], bed), all, 'chybějící otázka');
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

test('#375 stránka: rozmyšlené tričko se neuloží, přepínání tam a zpět rozepsané odpovědi nesmaže', async () => {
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
      assert.deepEqual([sent.tshirt_wanted, sent.tshirt_size, sent.promoter_name], ['Ne', 'L', 'Někdo'], 'server dostane tytéž odpovědi, jaké vyhodnotila stránka');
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
      selectBed('Vlastní ubytování', 'Vlastní ubytování');
      assert.equal(page.price(), '1000');
      page.answer('gender', 'Muž');
      assert.equal(page.price(), '1100');
      const { row, body } = await page.submit();
      assert.doesNotMatch(page.summary(), /Ubytování/, 'shrnutí neukáže, co se neuložilo');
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
      await resetForAnotherRegistration();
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

test('#375 skryté zaškrtávátko: server dojde ke stejnému výsledku jako stránka', async (t) => {
  const isNot = (field) => when(field, 'Ne', 'neq');
  const cases = {
    'zámek vstupenky se nevrátí': {
      rules: [rule(when('first_time', 'Ne'), set('ticket_type', 'Standard', true)), rule(when('ticket_type', 'Sobotár'), hide('first_time'))],
      answers: [['first_time', 'Ano'], ['ticket_type', 'Sobotár']], price: '300', stored: { ticket_type: 'Sobotár', first_time: 'Ne' },
    },
    'sleva se neztratí': {
      rules: [rule(isNot('is_student'), hide('is_student'), { action: 'discount', amount: 200 })],
      answers: [['is_student', 'Ano'], ['ticket_type', 'Standard']], price: '700', stored: { is_student: 'Ne' },
    },
    'povinné pole ve skryté sekci přihlášku neodmítne': {
      rules: [rule(isNot('first_time'), hide('first_time'), { action: 'hide_section', section: 'sec-finance' })],
      answers: [['first_time', 'Ano']], price: '900', stored: { first_time: 'Ne', emergency_name: '' },
    },
  };
  for (const [label, { rules, answers, price, stored }] of Object.entries(cases)) {
    await t.test(label, async () => {
      const fieldsConfig = { first_time: { enabled: true, group: 'event' }, is_student: on, ...(stored.emergency_name === '' ? { emergency_name: { enabled: true, required: true } } : {}) };
      await withEdition({ fieldsConfig, rules, prices: PRICES }, async (edition) => {
        await withPage(edition, async (page) => {
          for (const [key, value] of answers) page.answer(key, value);
          assert.equal(page.price(), price);
          const { status, body, row } = await page.submit();
          assert.equal(status, 200, JSON.stringify(body));
          assert.equal(String(body.totalPrice), price);
          for (const [key, value] of Object.entries(stored)) assert.equal(row[key], value, key);
        });
      });
    });
  }
});

test('#375 vstup pravidel je na stránce a na serveru stejný pro každý typ pole', async () => {
  const typed = (type, extra = {}) => ({ enabled: true, type, ...extra });
  const fieldsConfig = {
    city: typed('text'), feedback_note: typed('textarea'), street_number: typed('number'), birth_date: typed('date'), phone: typed('tel'), zip: typed('zip'),
    diet: typed('select', { optionsSource: 'manual', options: ['a', 'A', 'Bez  mezer'] }), hall_donation: typed('select', { options: ['X'] }),
    is_student: on, first_time: on, transport: typed('bool'), meals: on,
    accommodation_house: { enabled: false }, referral: typed('bool'), total_price: on, payment_status: on,
  };
  // Zámek v jiném tvaru, než v jakém odpověděl účastník: posílá se jeho vlastní odpověď.
  const rules = [
    rule(when('gender', 'Muž'), set('ticket_type', 'STANDARD', true), set('meals', 'pátek (o)', true), set('first_time', 'Ne', true)),
    rule(when('total_price', '', 'not_empty'), { action: 'discount', amount: 50 }),
    rule(when('accommodation_house', '', 'not_empty'), { action: 'discount', amount: 60 }),
    rule(when('referral', 'Ne'), { action: 'discount', amount: 1 }),
  ];
  await withEdition({ fieldsConfig, rules, prices: PRICES }, async (edition) => {
    await withPage(edition, async (page) => {
      const compare = async (label) => {
        const { formMeta } = getWizardState();
        const shown = page.price();
        const seen = readFormValues(page.form, formMeta.fields);
        page.answer('email', edition.email());
        seen.email = page.el('email').value;
        const { status, body, sent } = await page.submit();
        const cfg = getForm(edition.formId).fieldsConfig;
        const received = normalizeFormInput(sent, cfg, {
          catalogState: getCatalogState(edition.formId, cfg), excludeKeys: INTERNAL_FIELD_KEYS,
        });
        assert.deepEqual(received, seen, label);
        assert.equal(status, 200, `${label}: ${JSON.stringify(body)}`);
        assert.equal(String(body.totalPrice), shown, label);
        return sent;
      };
      await compare('nevyplněno');
      const answers = {
        city: '  Nové   Město ', feedback_note: ' první\n druhý ', street_number: ' 1,5 ', birth_date: '2000-02-03', phone: ' 777 123 456 ', zip: '11000',
        diet: 'A', is_student: 'Ano', first_time: 'Ano', transport: 'Ano', ticket_type: 'VIP',
      };
      for (const [key, value] of Object.entries(answers)) page.answer(key, value);
      page.clickMeal('Neděle', 'O');
      await compare('vyplněno');
      page.answer('gender', 'Muž');
      const sent = await compare('zamčeno pravidlem');
      assert.deepEqual([sent.ticket_type, sent.meals, sent.first_time], ['VIP', 'Neděle (O)', 'Ano']);
      assert.equal(page.el('ticket_type').value, 'Standard');
    });
  });
});

test('#486 pravidlo nedostupné otázky neovlivní stránku ani server (vč. obnovení)', async () => {
  const rules = [rule(when('first_time', 'Ano', 'neq'), { action: 'discount', label: 'Nováček bonus', amount: 150 })];
  await withEdition({ fieldsConfig: { first_time: { enabled: false, deleted: true } }, rules, prices: PRICES }, async (edition) => {
    await withPage(edition, async (page) => {
      const shownOff = page.price();
      const offRes = await page.submit();
      assert.equal(offRes.status, 200, JSON.stringify(offRes.body));
      assert.equal(offRes.body.totalPrice, PRICES.fee_standard, 'vypnutá/smazaná otázka nesmí spustit slevu „není Ano“');
      assert.equal(String(offRes.body.totalPrice), shownOff);
    });
    tx(() => db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify({ first_time: on }), edition.formId));
    await withPage(edition, async (page) => {
      const shownOn = page.price();
      const onRes = await page.submit();
      assert.equal(onRes.status, 200, JSON.stringify(onRes.body));
      assert.equal(onRes.body.totalPrice, PRICES.fee_standard - 150, 'obnovená otázka pravidlo zase zapne');
      assert.equal(String(onRes.body.totalPrice), shownOn);
    });
  });
});

test('#486 interní pole referral nemůže spustit pravidlo ani přes přímý POST', async () => {
  const rules = [
    rule(when('referral', 'Ne', 'neq'), { action: 'discount', label: 'Ref neq', amount: 100 }),
    rule(when('referral', 'Web', 'eq'), { action: 'discount', label: 'Ref eq', amount: 200 }),
  ];
  await withEdition({ fieldsConfig: { referral: on }, rules, prices: PRICES }, async (edition) => {
    await withPage(edition, async (page) => {
      const shown = page.price();
      const pageRes = await page.submit();
      assert.equal(pageRes.status, 200, JSON.stringify(pageRes.body));
      assert.equal(pageRes.body.totalPrice, PRICES.fee_standard);
      assert.equal(String(pageRes.body.totalPrice), shown);
    });
    const directRes = await edition.post({ ...NO_BED, referral: 'Web' });
    assert.equal(directRes.status, 200, JSON.stringify(directRes.body));
    assert.equal(directRes.body.totalPrice, PRICES.fee_standard, 'přímý POST s referral=Web nesmí spustit slevu');
    assert.equal(directRes.row.referral, '');
  });
});

test('#486 pravidlo nemůže zamknout sourozeneckou slevu na Ano, ale zámek na Ne dál platí', async () => {
  const lockYes = [rule(when('gender', 'Žena'), set('sibling_discount', 'Ano', true))];
  const resolvedYes = resolveRules(withBuiltInRules(lockYes, { gender: 'Žena', sibling_discount: 'Ne' }), {
    gender: 'Žena', sibling_discount: 'Ne',
  });
  assert.equal(resolvedYes.sets.sibling_discount.lock, false);
  assert.equal(resolvedYes.values.sibling_discount, 'Ne');

  await withEdition({ fieldsConfig: { gender: on, sibling_discount: on, sibling_first_name: on, sibling_last_name: on }, rules: lockYes, prices: PRICES }, async (edition) => {
    const res = await edition.post({ ...NO_BED, gender: 'Žena', sibling_discount: 'Ne' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.row.sibling_discount, 'Ne');
  });

  const lockNo = [rule(when('gender', 'Muž'), set('sibling_discount', 'Ne', true))];
  const resolvedNo = resolveRules(withBuiltInRules(lockNo, { gender: 'Muž', sibling_discount: 'Ano' }), {
    gender: 'Muž', sibling_discount: 'Ano',
  });
  assert.equal(resolvedNo.sets.sibling_discount.lock, true);
  assert.equal(resolvedNo.values.sibling_discount, 'Ne');
  await withEdition({ fieldsConfig: { gender: on, sibling_discount: on }, rules: lockNo, prices: PRICES }, async (edition) => {
    const res = await edition.post({ ...NO_BED, gender: 'Muž', sibling_discount: 'Ano' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.row.sibling_discount, 'Ne');
  });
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
      selectBed(house.name, house.rooms[0].beds[0].bedLabel);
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
        assert.equal(page.summary().includes(`Ubytování${expected[1]}Předběžná`), !!expected[1], page.summary());
        assert.doesNotMatch(page.summary(), new RegExp(house.name));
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
  // Zaškrtávátka a výběry, které skrývá pravidlo závislé na jejich vlastní hodnotě, spolu s cenou.
  const selfHiding = [
    rule(when('first_time', 'Ne'), set('ticket_type', 'Standard', true)),
    rule(when('ticket_type', 'Sobotár'), hide('first_time')),
    rule(when('is_student', 'Ne', 'neq'), hide('is_student'), { action: 'discount', amount: 110 }),
    rule(when('sibling_discount', 'Ne', 'neq'), hide('team_role', 'sibling_discount'), { action: 'discount', percent: 5 }),
    rule(when('hall_donation', '200 Kč'), hide('hall_donation'), set('diet', 'bezlepková')),
    rule(when('tshirt_wanted', 'Ano'), hide('tshirt_wanted'), { action: 'discount', amount: 30 }),
    rule(when('hall_donation', '', 'empty'), { action: 'discount', amount: 40 }),
  ];
  const choices = {
    participant_group: ['', FULL, SATURDAY], gender: ['', 'Muž', 'Žena'], ticket_type: ['', 'Standard', 'Student', 'Sobotár', 'VIP'],
    tshirt_wanted: ['', 'Ano', 'Ne'], tshirt_size: ['', 'L', 'XL'], sobotar_meals: ['', 'Ano, oběd'], country: ['', 'SK'], transport: ['', 'Vlak'],
    team_role: ['', 'Kapela (-50%)', 'Misijní tým (-200 Kč)'], hall_donation: ['', '200 Kč'], diet: ['', 'Bezlepková', 'Bez omezení'],
    is_student: ['Ano', 'Ne'], first_time: ['Ano', 'Ne'], sibling_discount: ['Ano', 'Ne', 'Ne'],
  };
  const conditional = ['tshirt_size', 'tshirt_color', 'sobotar_meals', 'stay_afternoon_saturday', 'sibling_first_name', 'tshirt_wanted', 'meals'];

  for (const [label, prices, editionRules] of [['bez ceníku', null, rules], ['s ceníkem', PRICES, rules], ['pravidla závislá na vlastním poli', PRICES, looping], ['pole skrytá podle vlastní hodnoty', PRICES, selfHiding]]) {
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
            selectBed(inHotel ? hotel.name : NO_BED.accommodation_house, inHotel ? hotel.rooms[i].beds[0].bedLabel : NO_BED.accommodation_bed);
            const context = `kolo ${i}`;
            const shown = [...Object.keys(choices), 'meals'].filter((key) => page.el(key).type !== 'checkbox' && !page.hidden(key)).map((key) => [key, page.el(key).value]);
            const { status, body, row, sent } = await page.submit();
            assert.equal(status, 200, `${context}: ${JSON.stringify(body)} ${JSON.stringify(sent)}`);
            assert.equal(page.price(), String(body.totalPrice), `${context}: ${JSON.stringify(sent)}`);
            assert.deepEqual(shown.map(([key]) => [key, row[key]]), shown, context);
            for (const key of [...conditional, ...Object.keys(choices)]) {
              if (page.hidden(key)) assert.equal(row[key], page.el(key).type === 'checkbox' ? 'Ne' : '', `${context}: ${key}`);
            }
          }
        });
      });
    });
  }
});
