// Issue #385: a typed date is either what gets sent or a visible error, a field locked by a rule cannot be changed,
// and selects work by keyboard and with a screen reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../src/db.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { closeAllLiquidPopovers, parseFlexibleDateToIso } from '../public/js/participant/liquid-controls.js';
import { participantAccState } from '../public/js/participant/accommodation-picker.js';
import { getWizardState, isStepComplete, jumpToWizardStep, onSubmitParticipantForm, resetForAnotherRegistration } from '../public/js/participant.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const LAYOUTS = ['steps', 'single'];
const BIRTH = 'birth_date';
const FORMAT_ERROR = 'Zadejte platné datum ve formátu DD. MM. RRRR.';
const when = (field, value, op = 'eq') => ({ field, op, value });
const rule = (cond, ...then) => ({ when: cond, then });
const set = (field, value, lock = true) => ({ action: 'set', field, value, lock });
const lockForMen = (field, value) => rule(when('gender', 'Muž'), set(field, value));
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const send = () => onSubmitParticipantForm({ preventDefault() {} });

/** Edition with the date of birth on; `page` gets helpers for the visible controls. */
async function withForm({ layoutMode = 'steps', fieldsConfig = {}, ...edition }, fn, opts) {
  await withEdition({ fieldsConfig: { [BIRTH]: { enabled: true }, ...fieldsConfig }, ...edition }, async (ctx) => {
    db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, ctx.formId);
    await withPage(ctx, async (page) => {
      const { document } = page;
      page.dateText = (key = BIRTH) => page.item(key).querySelector('.lg-date-input');
      page.calendarBtn = (key = BIRTH) => page.item(key).querySelector('.lg-date-trigger-btn');
      page.trigger = (key) => page.item(key).querySelector('.lg-select-trigger');
      page.popover = () => document.querySelector('.lg-popover');
      page.type = (text, key = BIRTH) => {
        page.dateText(key).focus();
        page.dateText(key).value = text;
        page.dateText(key).dispatchEvent({ type: 'input', bubbles: true });
      };
      page.leave = async () => { page.el('email').focus(); await tick(); };
      page.error = (key = BIRTH) => {
        const el = document.getElementById(`err-${key}`);
        return el.classList.contains('visible') ? el.textContent : '';
      };
      page.press = (key, name) => page.trigger(name).dispatchEvent({ type: 'keydown', key, bubbles: true });
      page.highlighted = () => document.querySelector('.is-highlighted')?.textContent;
      try {
        await fn(page, ctx);
      } finally {
        closeAllLiquidPopovers();
      }
    }, opts);
  });
}

test('#385 přijímané a odmítané zápisy data', () => {
  const accepted = {
    '1.1.2005': '2005-01-01', '1. 1. 2005': '2005-01-01', '01. 01. 2005': '2005-01-01', '01.01.2005': '2005-01-01', ' 9 . 4 . 2004 ': '2004-04-09',
    '9.\u00a04.\u00a02004': '2004-04-09', '2005-01-01': '2005-01-01', '2005-1-1': '2005-01-01', '29. 2. 2004': '2004-02-29', '01012005': '2005-01-01',
  };
  for (const [text, iso] of Object.entries(accepted)) assert.equal(parseFlexibleDateToIso(text), iso, text);
  const refused = ['31. 2. 2005', '29. 2. 2005', '1. 13. 2005', '0. 1. 2005', '15/03/2005', '1. 1. 05', '1. 1.', '1. 1. 200', '1. 1. 20055',
    '20050101', '1012005', 'leden 2005', '1. ledna 2005', '1. 1. 1899', '1. 1. 2101', '2005-02-31', '1. 1. 2005 10:00', '-1. 1. 2005'];
  for (const text of refused) assert.equal(parseFlexibleDateToIso(text), '', text);
});

for (const layoutMode of LAYOUTS) {
  test(`#385 ${layoutMode}: přepsané neplatné datum se neodešle ani v nepovinném poli a chyba po opravě zmizí`, async () => {
    await withForm({ layoutMode }, async (page) => {
      page.type('01. 01. 2005');
      assert.equal(page.el(BIRTH).value, '2005-01-01');
      for (const text of ['31. 02. 2005', '15/03/2005', '1. 1.', 'nevím']) {
        page.type(text);
        assert.equal(page.el(BIRTH).value, '', text);
        assert.equal(page.dateText().value, text, 'rozepsaný text zůstává');
        assert.equal(page.error(), '', 'během psaní se chyba neukazuje');
        assert.equal(isStepComplete(0), false);

        if (layoutMode === 'steps') jumpToWizardStep(getWizardState().stepCount - 1);
        await send();
        assert.equal(page.posts.length, 0, text);
        assert.equal(page.error(), FORMAT_ERROR);
        assert.equal(page.dateText().getAttribute('aria-invalid'), 'true');
        assert.equal(page.document.getElementById('errorBanner').className, 'alert-banner error');
        if (layoutMode === 'steps') assert.equal(getWizardState().currentStepIndex, 0);
      }
      page.type('1.3.2005');
      assert.deepEqual([page.error(), page.dateText().getAttribute('aria-invalid')], ['', 'false']);
      assert.equal(page.dateText().value, '1.3.2005', 'psaní se nepřeformátuje pod rukama');
      await page.leave();
      assert.equal(page.dateText().value, '01. 03. 2005');
      const { status, row } = await page.submit();
      assert.deepEqual([status, row.birth_date], [200, '2005-03-01']);
    });
  });
}

test('#385 chyba se ukáže po opuštění pole, vymazané nepovinné pole je v pořádku, povinné ne', async () => {
  await withForm({}, async (page) => {
    page.type('31. 2. 2005');
    await tick();
    assert.equal(page.error(), '');
    await page.leave();
    assert.equal(page.error(), FORMAT_ERROR);
    assert.ok(page.item(BIRTH).querySelector('.lg-date-wrap').classList.contains('has-error'));
    page.type('');
    await page.leave();
    assert.equal(page.error(), '');
    const { status, row } = await page.submit();
    assert.deepEqual([status, row.birth_date], [200, '']);
  });
  await withForm({ fieldsConfig: { [BIRTH]: { enabled: true, required: true } } }, async (page) => {
    page.type('31. 2. 2005');
    await send();
    assert.equal(page.error(), FORMAT_ERROR);
    page.type('');
    await send();
    assert.equal(page.error(), 'Toto pole je povinné.');
    assert.equal(page.posts.length, 0);
  });
});

test('#385 datum narození v budoucnosti je chyba a v kalendáři nejde vybrat', async () => {
  await withForm({}, async (page) => {
    const { today } = getWizardState().formMeta;
    const [y, m, d] = today.split('-');
    page.type(`${d}. ${m}. ${Number(y) + 1}`);
    assert.equal(page.el(BIRTH).value, '');
    await page.leave();
    assert.equal(page.error(), `Zadejte datum nejpozději ${d}. ${m}. ${y}.`);
    page.type(`${d}. ${m}. ${y}`);
    assert.equal(page.el(BIRTH).value, today);
    page.calendarBtn().click();
    const buttons = page.document.querySelectorAll('.lg-cal-nav-btn');
    buttons[1].click(); // the next month
    const days = page.document.querySelectorAll('.lg-cal-day-btn');
    assert.ok(days.length >= 28 && days.every((b) => b.disabled));
  });
});

test('#385 pravidla a cena se řídí vyprázdněným i opraveným datem hned', async () => {
  const rules = [rule(when(BIRTH, '', 'not_empty'), { action: 'discount', amount: 100 }, { action: 'hide', fields: ['city'] })];
  await withForm({ rules }, async (page) => {
    const state = () => [page.price(), page.hidden('city')];
    const full = Number(page.price());
    page.type('1. 1. 2005');
    assert.deepEqual(state(), [String(full - 100), true]);
    page.type('1. 1. 200');
    assert.deepEqual(state(), [String(full), false]);
    assert.equal(page.dateText().value, '1. 1. 200');
    page.type('1. 1. 2006');
    assert.deepEqual(state(), [String(full - 100), true]);
  });
});

test('#385 vymazání neplatného data přepočítá pravidla jako každá jiná změna', async () => {
  await withForm({ rules: [rule(when('gender', 'Žena'), set(BIRTH, '2000-06-05', false))] }, async (page) => {
    page.type('31. 2. 2005');
    page.answer('gender', 'Žena');
    assert.equal(page.el(BIRTH).value, '');
    page.type('');
    assert.equal(page.el(BIRTH).value, '2000-06-05');
  });
});

test('#385 chyba data posune otevřenou nabídku sousedního pole spolu s ním', async () => {
  await withForm({}, async (page) => {
    page.type('31. 2. 2005');
    page.trigger('gender').click();
    page.trigger('gender').getBoundingClientRect = () => ({ top: 124, bottom: 164, left: 0, width: 200 });
    await page.leave();
    assert.notEqual(page.error(), '');
    assert.equal(page.popover().style.top, '172px');
    page.trigger('gender').getBoundingClientRect = () => ({ top: 100, bottom: 140, left: 0, width: 200 });
    page.dateText().value = '';
    page.dateText().dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(page.popover().style.top, '148px');
  });
});

test('#385 předvyplnění z pravidla nepřepíše rozepsané datum a rozumí českému zápisu', async () => {
  const rules = [rule(when('gender', 'Muž'), set(BIRTH, '5. 6. 2000', false))];
  await withForm({ rules }, async (page) => {
    page.type('31. 2. 2005');
    page.answer('gender', 'Muž');
    assert.deepEqual([page.dateText().value, page.el(BIRTH).value], ['31. 2. 2005', '']);
  });
  await withForm({ rules }, async (page) => {
    page.answer('gender', 'Muž');
    assert.deepEqual([page.dateText().value, page.el(BIRTH).value], ['05. 06. 2000', '2000-06-05']);
  });
});

test('#385 neplatné datum přežije odmítnutí i novou nabídku, po „Nová přihláška“ zmizí', async () => {
  await withForm({}, async (page, ctx) => {
    assert.equal((await ctx.post({ email: page.el('email').value })).status, 200);
    const refused = page.submit();
    page.type('31. 2. 2005'); // typed while the request is on its way
    assert.equal((await refused).status, 400);
    assert.deepEqual([page.dateText().value, page.el(BIRTH).value], ['31. 2. 2005', '']);
    page.answer('email', ctx.email());
    await send();
    assert.equal(page.posts.length, 1);
    assert.equal(page.error(), FORMAT_ERROR);

    await resetForAnotherRegistration();
    assert.deepEqual([page.dateText().value, page.el(BIRTH).value, page.error()], ['', '', '']);
  });
});

test('#385 skryté pole s neplatným datem odeslání neblokuje a nic neuloží', async () => {
  const rules = [rule(when('gender', 'Muž'), { action: 'hide', fields: [BIRTH] })];
  await withForm({ rules }, async (page) => {
    page.type('31. 2. 2005');
    page.answer('gender', 'Muž');
    const { status, row } = await page.submit();
    assert.deepEqual([status, row.birth_date], [200, '']);
    page.answer('gender', 'Žena');
    assert.equal(page.dateText().value, '31. 2. 2005');
  });
});

test('#385 kalendář: volba, vymazání a Escape vrátí fokus', async () => {
  await withForm({}, async (page) => {
    const { document } = page;
    page.type('31. 2. 2005');
    page.calendarBtn().focus();
    page.calendarBtn().click();
    await tick();
    assert.equal(page.calendarBtn().getAttribute('aria-expanded'), 'true');
    assert.equal(page.error(), '', 'při výběru z kalendáře se chyba neukazuje');
    page.calendarBtn().dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    await tick();
    assert.ok(!page.popover());
    assert.ok(document.activeElement === page.calendarBtn());
    assert.equal(page.calendarBtn().getAttribute('aria-expanded'), 'false');
    assert.equal(page.error(), FORMAT_ERROR);

    page.calendarBtn().click();
    document.querySelectorAll('.lg-cal-day-btn')[0].click();
    assert.match(page.el(BIRTH).value, /^2006-\d\d-01$/);
    assert.equal(page.error(), '');
    page.calendarBtn().click();
    document.querySelector('.lg-cal-foot-btn').click();
    assert.deepEqual([page.el(BIRTH).value, page.dateText().value], ['', '']);
  });
});

test('#385 zamčené datum: nejde psát ani otevřít kalendář, hodnota se odešle a odemčení vrátí i rozepsaný text', async () => {
  await withForm({ rules: [lockForMen(BIRTH, '2000-06-05')] }, async (page, ctx) => {
    for (const [text, value] of [['1. 1. 2005', '2005-01-01'], ['31. 2. 2005', '']]) {
      page.type(text);
      await page.leave();
      page.calendarBtn().click();
      page.answer('gender', 'Muž');
      assert.ok(!page.popover(), 'otevřený kalendář se zavře');
      assert.deepEqual([page.dateText().disabled, page.calendarBtn().disabled], [true, true]);
      assert.deepEqual([page.dateText().value, page.el(BIRTH).value, page.error()], ['05. 06. 2000', '2000-06-05', '']);
      page.calendarBtn().click();
      assert.ok(!page.popover());
      page.item(BIRTH).querySelector('.field-label').click();
      assert.ok(page.document.activeElement !== page.dateText());

      page.answer('email', ctx.email());
      const { status, row } = await page.submit();
      assert.deepEqual([status, row.birth_date], [200, '2000-06-05']);
      page.answer('gender', 'Žena');
      assert.deepEqual([page.dateText().disabled, page.calendarBtn().disabled, page.el(BIRTH).value], [false, false, value]);
      assert.equal(parseFlexibleDateToIso(page.dateText().value), value);
      if (!value) assert.deepEqual([page.dateText().value, page.error()], [text, FORMAT_ERROR]);
    }
  });
});

test('#385 zamčený výběr: tlačítko, klávesy, popisek ani otevřená nabídka hodnotu nezmění', async () => {
  await withForm({ rules: [lockForMen('ticket_type', 'Sobotár')] }, async (page, ctx) => {
    page.answer('ticket_type', 'VIP');
    page.trigger('ticket_type').click();
    assert.ok(page.popover());
    page.answer('gender', 'Muž');
    assert.ok(!page.popover(), 'otevřená nabídka se zavře');
    assert.equal(page.trigger('ticket_type').disabled, true);
    page.trigger('ticket_type').click();
    page.item('ticket_type').querySelector('.field-label').click();
    for (const key of ['Enter', ' ', 'ArrowDown']) page.press(key, 'ticket_type');
    assert.ok(!page.popover());
    const { row } = await page.submit();
    assert.equal(row.ticket_type, 'Sobotár');

    page.answer('email', ctx.email());
    page.answer('gender', 'Žena');
    assert.deepEqual([page.trigger('ticket_type').disabled, page.el('ticket_type').value], [false, 'VIP']);
    page.trigger('ticket_type').click();
    assert.ok(page.popover());
  });
});

test('#385 ostatní zamčená pole: text, zaškrtávátko, jídla', async () => {
  const rules = [lockForMen('city', 'Testov'), lockForMen('first_time', 'Ano'), lockForMen('meals', 'Pátek (O)')];
  await withForm({ rules, fieldsConfig: { first_time: { enabled: true } }, prices: { fee_standard: 900 } }, async (page) => {
    const controls = () => [page.el('city'), page.el('first_time'), page.el('meals'), ...page.meals()];
    assert.ok(controls().every((el) => !el.disabled));
    page.answer('gender', 'Muž');
    assert.ok(controls().every((el) => el.disabled));
    page.answer('gender', 'Žena');
    assert.ok(controls().every((el) => !el.disabled));
  });
});

test('#385 ubytování zamčené pravidlem: jiný objekt ani lůžko nejde zvolit, po odemčení se volba vrátí', async (t) => {
  const HOTEL = 'Hotel Zámek';
  const FARA = 'Fara Zámek';
  const cases = {
    'jen objekt': { rules: [lockForMen('accommodation_house', FARA)], free: [true, true] },
    'objekt i lůžko': { rules: [lockForMen('accommodation_house', FARA), lockForMen('accommodation_bed', 'Pokoj 1 / Lůžko 2')], free: [false, true] },
    'volba rozhoduje jen o slevě': {
      rules: [lockForMen('accommodation_house', FARA), rule(when('accommodation_house', FARA), { action: 'discount', amount: 50 })], free: [true, true],
    },
  };
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    for (const [label, { rules, free }] of Object.entries(cases)) {
      await t.test(label, async () => {
        await withEdition({ rules }, async (ctx) => {
          for (const name of [HOTEL, FARA]) {
            const { id } = createRow('houses', { name, short_name: '', price_czk: 100, price_eur: 4, unlimited: false }, 'Test', { formId: ctx.formId });
            createRow('rooms_accommodation', { house: id, name: 'Pokoj 1', beds: 2, audience: 'Kdokoli' }, 'Test', { formId: ctx.formId });
          }
          assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
          await withPage(ctx, async (page) => {
            const control = (key) => page.document.querySelector(`[data-acc="${key}"]`);
            const index = (name) => participantAccState.houses.findIndex((h) => h.name === name);
            const [hotel, fara] = [index(HOTEL), index(FARA)];
            const banner = () => page.document.querySelector('.acc-selection-info').textContent;
            control(`house:${hotel}`).click();
            control(`bed:${hotel}:0:0`).click();
            assert.match(banner(), /Hotel Zámek/);

            page.answer('gender', 'Muž');
            const isDictated = !free[0];
            assert.match(banner(), isDictated ? /Vybráno.*Fara Zámek.*Lůžko 2/s : /^(?!.*Vybráno)/s);
            assert.equal(control(`house:${hotel}`).disabled, true);
            assert.deepEqual([0, 1].map((i) => !control(`bed:${fara}:0:${i}`).disabled), free);
            control(`house:${hotel}`).click();
            assert.equal(control(`bed:${hotel}:0:1`), null);
            if (!isDictated) {
              await send();
              assert.equal(page.posts.length, 0);
              assert.ok(page.document.getElementById('err-accommodation_bed').classList.contains('visible'));
            }

            page.answer('gender', 'Žena');
            assert.match(banner(), /Hotel Zámek/, 'odemčením se volba vrátí');
            page.answer('gender', 'Muž');
            if (!isDictated) control(`bed:${fara}:0:1`).click();
            const { status, row } = await page.submit();
            assert.deepEqual([status, row.accommodation, row.accommodation_house, row.accommodation_bed], [200, 'Ano', FARA, 'Pokoj 1 / Lůžko 2']);
          }, { parsePicker: true });
        });
      });
    }
  } finally {
    await (await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive })).text();
  }
});

test('#385 výběr klávesnicí: plné možnosti se přeskakují, Home, End, Escape a návrat fokusu', async () => {
  await withForm({}, async (page) => {
    const key = 'ticket_type';
    const all = page.el(key).options.filter((o) => o.value);
    const names = all.map((o) => o.textContent);
    assert.ok(names.length >= 3);
    const trigger = page.trigger(key);
    const last = names.length - 1;
    all[0].disabled = true;
    all[last].disabled = true;
    trigger.focus();
    page.press('ArrowDown', key);
    assert.equal(page.highlighted(), names[1], 'první volná');
    page.press('ArrowUp', key);
    assert.equal(page.highlighted(), names[last - 1]);
    page.press('ArrowDown', key);
    assert.equal(page.highlighted(), names[1]);
    page.press('End', key);
    assert.equal(page.highlighted(), names[last - 1]);
    page.press('Home', key);
    assert.equal(page.highlighted(), names[1]);
    page.press('Escape', key);
    assert.deepEqual([!!page.popover(), page.el(key).value], [false, '']);
    assert.ok(page.document.activeElement === trigger);

    page.press('Enter', key);
    page.press('Enter', key);
    assert.deepEqual([!!page.popover(), page.el(key).value], [false, all[1].value]);
    assert.ok(page.document.activeElement === trigger);

    for (const o of all) o.disabled = true;
    page.press('ArrowDown', key);
    for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter']) page.press(k, key);
    assert.equal(page.highlighted(), undefined);
    assert.equal(page.el(key).value, all[1].value);
    page.press('Escape', key);
  });
});

test('#385 názvy a stav pro čtečku: výběr, datum i tlačítko kalendáře', async () => {
  await withForm({}, async (page) => {
    const { document } = page;
    const nameOf = (el) => el.getAttribute('aria-labelledby').split(' ')
      .map((id) => document.getElementById(id)).map((e) => e.getAttribute('aria-label') || e.textContent).join(' ');
    const trigger = page.trigger('gender');
    assert.match(nameOf(trigger), /Pohlaví/);
    assert.match(nameOf(page.dateText()), /Datum narození/);
    assert.match(nameOf(page.calendarBtn()), /Otevřít kalendář Datum narození/);
    assert.deepEqual([trigger, page.dateText()].map((el) => el.getAttribute('aria-describedby')), ['err-gender', 'err-birth_date']);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    page.answer('gender', 'Žena');
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const selected = document.querySelectorAll('[role="option"]').filter((o) => o.getAttribute('aria-selected') === 'true');
    assert.deepEqual(selected.map((o) => o.textContent), ['Žena']);
    assert.equal(trigger.getAttribute('aria-activedescendant'), selected[0].id);
    assert.equal(document.getElementById(trigger.getAttribute('aria-controls')).getAttribute('role'), 'listbox');
    trigger.click();
    assert.equal(trigger.getAttribute('aria-activedescendant'), null);
  });
});

test('#385 zamčené datum je i vzhledem nedostupné', () => {
  const css = fs.readFileSync(new URL('../public/css/participant.css', import.meta.url), 'utf8');
  assert.match(css, /\.lg-rule-locked \.lg-date-wrap,[^}]*pointer-events: none/);
});
