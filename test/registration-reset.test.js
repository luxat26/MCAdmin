// Issue #383: "Nová přihláška" returns the public form to the state of a freshly loaded page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { SHARED_ROOM_COLUMN } from '../src/domain/catalog-seed.js';
import { listRows, requireCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { loadAccommodationData, participantAccState } from '../public/js/participant/accommodation-picker.js';
import { changeWizardStep, getWizardState, initParticipantForm, isStepComplete, resetForAnotherRegistration } from '../public/js/participant.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const HOTEL = 'Hotel Reset';
const DORM = 'Tělocvična';
const PRICES = {
  fee_standard: 900, fee_saturday: 300, discount_student: 200, discount_sibling: 200, discount_first_time: 100,
  meal_breakfast: 80, meal_lunch: 150, meal_dinner: 150, special_diet: 300, tshirt: 150,
};
const on = { enabled: true };
const off = { enabled: false };
const always = { field: 'first_name', op: 'neq', value: 'nikdo takový' };
const RULES = [
  { when: always, then: [{ action: 'set', field: 'allergies', value: 'Žádné', lock: false }, { action: 'set', field: 'translation_needed', value: 'Ne díky', lock: true }] },
  { when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [{ action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true }, { action: 'discount', amount: 50, label: 'Sleva Reset' }, { action: 'hide', fields: ['city'] }] },
];

/** Edition on live catalogs with a hotel, a shared room, one workshop place and a custom question. */
async function withFullEdition({ layoutMode = 'steps', ...edition }, fn) {
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  const fieldsConfig = Object.fromEntries(['is_student', 'first_time', 'sibling_discount', 'sibling_first_name', 'sibling_last_name', 'meals', 'birth_date', 'photo_consent'].map((k) => [k, on]));
  try {
    await withEdition({ rules: RULES, prices: PRICES, fieldsConfig, ...edition }, async (ctx) => {
      const { formId } = ctx;
      db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, formId);
      const add = (slug, data) => createRow(slug, data, 'Test', { formId }).id;
      const base = { short_name: '', price_czk: 0, price_eur: 0, unlimited: false };
      const hotel = add('houses', { ...base, name: HOTEL, price_czk: 500 });
      add('rooms_accommodation', { house: hotel, name: 'Pokoj 1', beds: 2, audience: 'Kdokoli' });
      const school = add('houses', { ...base, name: 'Škola Reset', price_czk: 100 });
      add('rooms_accommodation', { house: school, name: DORM, beds: 3, audience: 'Kdokoli', [SHARED_ROOM_COLUMN.key]: true });
      const block = listRows(requireCatalog('blocks', { formId }).id).find((r) => r.data.code === 'BLOK1').id;
      for (const [name, capacity] of [['Dílna A', 1], ['Dílna B', 9]]) {
        add('workshop_terms', { block, capacity, workshop: add('workshops', { name, brief_description: `Popis ${name}` }) });
      }
      assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
      const created = await admin('POST', `/api/admin/custom-fields?formId=${formId}`, { label: `Reset otazka ${ctx.slug.slice(-5)}`, type: 'date', group: 'personal' });
      const { key: custom } = await created.json();
      assert.equal(created.status, 200);
      try {
        await fn({ ...ctx, custom });
      } finally {
        await (await admin('DELETE', `/api/admin/custom-fields/${custom}?formId=${formId}`)).text();
      }
    });
  } finally {
    await (await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive })).text();
  }
}

/** Everything the page holds: every element with its state, the module state and the listeners of the form. */
function snapshot({ document, form }) {
  const display = (e) => {
    const shown = e.style.display ?? e.attrs.style?.match(/display:\s*(\w+)/)?.[1] ?? '';
    return shown === 'block' ? '' : shown;
  };
  const elements = document.body.descendants().map((e) => [
    e.tagName, e.id, e.name, e.className, e.type ?? '', e.tagName === 'SELECT' || e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? e.value : '',
    e.checked, e.disabled, !!e.hidden, display(e), JSON.stringify(e.dataset), e.nodes.filter((n) => typeof n === 'string').join(''),
  ].join('|'));
  const { currentStepIndex, stepCount, formMeta } = getWizardState();
  return {
    elements, picker: document.getElementById('accommodationPickerRoot').innerHTML,
    acc: structuredClone(participantAccState), wizard: { currentStepIndex, stepCount, formMeta: structuredClone(formMeta) },
    complete: Array.from({ length: stepCount }, (_, i) => isStepComplete(i)),
    listeners: Object.entries(form.listeners).map(([type, fns]) => `${type} ${fns.length}`).sort(),
  };
}

/** The page after "Nová přihláška" must equal the same page opened anew. */
async function assertLikeFresh(ctx, page, opts = {}) {
  const afterReset = snapshot(page);
  const fresh = {};
  await withPage(ctx, async (other) => Object.assign(fresh, snapshot(other)), { parsePicker: true, fill: false, ...opts });
  // The fresh page replaced the shared module state, compare only plain copies.
  assert.deepEqual(afterReset.elements.filter((e, i) => e !== fresh.elements[i]), [], 'rozdílné prvky');
  assert.deepEqual(afterReset, fresh);
}

const click = (page, key) => page.document.querySelector(`[data-acc="${key}"]`).dispatchEvent({ type: 'click', bubbles: true });
const houseIndex = (name) => participantAccState.houses.findIndex((h) => h.name === name);

function fillEverything(page, custom) {
  page.answer('gender', 'Žena');
  page.answer('birth_date', '2001-02-03');
  page.answer(custom, '2027-01-02');
  page.answer('allergies', 'Ořechy první osoby');
  page.answer('is_student', 'Ano');
  page.answer('tshirt_wanted', 'Ano');
  page.answer('photo_consent', 'Ano');
  page.answer('ws_block1', page.el('ws_block1').options.find((o) => o.textContent.includes('Dílna A')).value);
  page.item('ws_block1').querySelector('.ws-cards-toggle-btn').dispatchEvent({ type: 'click' });
  page.clickMeal('Neděle', 'O');
  const hotel = houseIndex(HOTEL);
  click(page, `house:${hotel}`);
  click(page, `bed:${hotel}:0:0`);
}

for (const layoutMode of ['steps', 'single']) {
  test(`#383 ${layoutMode}: po odeslané přihlášce je formulář stejný jako nově otevřený`, async () => {
    await withFullEdition({ layoutMode }, async (ctx) => {
      await withPage(ctx, async (page) => {
        fillEverything(page, ctx.custom);
        // A refused attempt first: errors, red borders and the wizard position must not survive either.
        page.answer('email', '');
        page.el('gdpr_consent').checked = false;
        await assert.rejects(page.submit(), /not sent/);
        page.fillBasics();
        if (layoutMode === 'steps') changeWizardStep(1);
        const { status, body } = await page.submit();
        assert.equal(status, 200, JSON.stringify(body));
        assert.match(page.summary(), /Podmínka/);

        await resetForAnotherRegistration();
        assert.equal(page.el('meals').value, '');
        assert.deepEqual(page.checkedMeals(), []);
        assert.equal(page.summary(), '', 'souhrn první osoby zmizí');
        assert.equal(page.el('allergies').value, 'Žádné', 'odemčené pravidlo se znovu předvyplní');
        assert.deepEqual([page.el('translation_needed').value, page.el('translation_needed').disabled], ['Ne díky', true]);
        assert.deepEqual([page.el('ticket_type').value, page.el('ticket_type').disabled, page.hidden('city')], ['', false, false]);
        assert.equal(page.price(), '900');
        const hotel = participantAccState.houses.find((h) => h.name === HOTEL);
        assert.deepEqual(hotel.rooms[0].beds.map((b) => !!b.isOccupied), [true, false]);
        click(page, `house:${houseIndex(HOTEL)}`);
        assert.equal(page.document.querySelector(`[data-acc="bed:${houseIndex(HOTEL)}:0:0"]`), null, 'obsazené lůžko nejde vybrat');
        const full = page.el('ws_block1').options.find((o) => o.textContent.includes('Dílna A'));
        assert.match(full.textContent, /PLNO/);
        assert.equal('disabled' in full.attrs, true);
        participantAccState.selectedHouseId = participantAccState.houses[0].id;
        await resetForAnotherRegistration();
        await assertLikeFresh(ctx, page);
      }, { parsePicker: true });
    });
  });
}

test('#383 místo ve společné místnosti a druhá přihláška: uloží se jen odpovědi druhé osoby', async () => {
  await withFullEdition({ rules: [] }, async (ctx) => {
    await withPage(ctx, async (page) => {
      fillEverything(page, ctx.custom);
      const school = houseIndex('Škola Reset');
      click(page, `house:${school}`);
      click(page, `bed:${school}:0:0`);
      assert.equal(page.el('accommodation_bed').value, DORM);
      assert.equal((await page.submit()).status, 200);
      await resetForAnotherRegistration();
      assert.equal(participantAccState.houses[houseIndex('Škola Reset')].rooms[0].freeCount, 2);
      assert.equal(page.el('accommodation_house').value, '');

      page.fillBasics();
      click(page, `house:${houseIndex(HOTEL)}`);
      click(page, `bed:${houseIndex(HOTEL)}:0:0`);
      const price = page.price();
      const { status, row, body } = await page.submit();
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(
        [row.meals, row.gender, row.birth_date, row.ws_block1, row.allergies, row.is_student, row.tshirt_wanted, row.accommodation_house, row[ctx.custom]].map((v) => v || ''),
        ['', '', '', '', '', 'Ne', '', HOTEL, ''],
      );
      assert.equal(String(body.totalPrice), price);
    }, { parsePicker: true });
  });
});

test('#383 ročník bez jídel, ubytování a pravidel', async (t) => {
  for (const layoutMode of ['steps', 'single']) {
    await t.test(layoutMode, async () => {
      const fieldsConfig = Object.fromEntries(['meals', 'accommodation', 'accommodation_house', 'accommodation_bed'].map((k) => [k, off]));
      await withEdition({ fieldsConfig }, async (ctx) => {
        db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, ctx.formId);
        await withPage(ctx, async (page) => {
          page.answer('city', 'Testov');
          assert.equal((await page.submit()).status, 200);
          await resetForAnotherRegistration();
          await assertLikeFresh(ctx, page);
        }, { parsePicker: true });
      });
    });
  }
});

/** Replaces the answers of the page's requests; `answer(url)` returns a response, a promise, or nothing to pass through. */
function interceptFetch(answer) {
  const passThrough = globalThis.fetch;
  const urls = [];
  globalThis.fetch = (url, opts) => {
    urls.push(String(url));
    return answer(String(url)) ?? passThrough(url, opts);
  };
  return urls;
}
const isRooms = (url) => url.includes('/rooms?');
const isForm = (url) => /^\/api\/forms\/[^/]+\?/.test(url);
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

test('#383 během načítání není vidět nic z první přihlášky a dvojklik spustí jediné obnovení', async () => {
  await withFullEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      fillEverything(page, ctx.custom);
      assert.equal((await page.submit()).status, 200);
      const urls = interceptFetch(() => undefined);
      const running = [resetForAnotherRegistration(), resetForAnotherRegistration()];
      const { document } = page;
      assert.deepEqual(['successCard', 'activeFormView', 'loadingCard'].map((id) => document.getElementById(id).style.display), ['none', 'none', 'block']);
      assert.deepEqual(participantAccState.houses, []);
      const left = document.body.descendants().map((e) => `${e.value ?? ''} ${e.nodes.filter((n) => typeof n === 'string').join('')}`).join('\n');
      assert.doesNotMatch(left, /Podmínka|Ořechy|test\.local|2001-02-03/);
      await Promise.all(running);
      assert.deepEqual([urls.filter(isForm).length, urls.filter(isRooms).length], [1, 1]);
      assert.equal(document.getElementById('loadingCard').style.display, 'none');
    }, { parsePicker: true });
  });
});

test('#383 obsazenost vyžádaná před resetem ho po něm nepřepíše', async () => {
  await withFullEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      const old = { houses: structuredClone(participantAccState.houses) };
      fillEverything(page, ctx.custom);
      assert.equal((await page.submit()).status, 200);
      let release;
      let held = true;
      interceptFetch((url) => {
        if (!isRooms(url) || !held) return undefined;
        held = false;
        return new Promise((resolve) => { release = () => resolve(json(old)); });
      });
      const late = loadAccommodationData(ctx.slug);
      const reset = resetForAnotherRegistration();
      release(); // arrives while the form is still loading
      await late;
      assert.deepEqual(participantAccState.houses, []);
      await reset;
      assert.equal(participantAccState.houses.find((h) => h.name === HOTEL).rooms[0].beds[0].isOccupied, true);
      await assertLikeFresh(ctx, page);
    }, { parsePicker: true });
  });
});

test('#383 když se obsazenost nebo formulář nenačte, stránka se chová jako při prvním otevření', async () => {
  await withFullEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      const { document } = page;
      fillEverything(page, ctx.custom);
      assert.equal((await page.submit()).status, 200);
      let broken = isRooms;
      interceptFetch((url) => (broken(url) ? Promise.reject(new Error('offline')) : undefined));
      await resetForAnotherRegistration();
      assert.deepEqual([participantAccState.status, participantAccState.houses.length], ['error', 0]);
      assert.match(document.getElementById('accommodationPickerRoot').textContent, /nepodařilo načíst/);
      assert.equal(document.getElementById('activeFormView').style.display, 'block');
      assert.equal(page.price(), '900');

      broken = isForm;
      await resetForAnotherRegistration();
      assert.match(document.getElementById('closedTitle').textContent, /Chyba načítání/);
      assert.deepEqual(['closedCard', 'activeFormView', 'loadingCard'].map((id) => document.getElementById(id).style.display), ['block', 'none', 'none']);
    }, { parsePicker: true });
  });
});

test('#383 přihlášky mezitím uzavřené organizátorem', async () => {
  await withEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      assert.equal((await page.submit()).status, 200);
      db.prepare('UPDATE forms SET is_active = 0 WHERE id = ?').run(ctx.formId);
      await resetForAnotherRegistration();
      assert.match(page.document.getElementById('closedTitle').textContent, /Uzavřeno/);
      assert.equal(page.document.getElementById('activeFormView').style.display, 'none');
    });
  });
});

test('#387 chyba serveru není „nenalezeno“, načtení jde zopakovat a předchozí přihláška je hlášená jako uložená', async () => {
  await withFullEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      const { document } = page;
      const text = (id) => document.getElementById(id).textContent;
      const shown = () => ['closedCard', 'activeFormView', 'loadingCard'].filter((id) => document.getElementById(id).style.display === 'block');
      const pickHotel = () => {
        const hotel = houseIndex(HOTEL);
        click(page, `house:${hotel}`);
        page.document.querySelectorAll('[data-acc]').find((e) => e.dataset.acc.startsWith(`bed:${hotel}:`)).dispatchEvent({ type: 'click', bubbles: true });
      };
      pickHotel();
      assert.equal((await page.submit()).status, 200);
      let status = 503;
      interceptFetch((url) => (status && isForm(url) ? json({ error: 'x' }, status) : undefined));
      await resetForAnotherRegistration();
      assert.match(text('closedTitle'), /Chyba načítání/);
      assert.match(text('closedText'), /Předchozí přihláška je uložená/);
      assert.equal(document.getElementById('closedRetryBtn').style.display, '');
      assert.ok(document.activeElement === document.getElementById('closedTitle'));

      status = 404;
      await initParticipantForm();
      assert.match(text('closedTitle'), /nenalezen/);
      assert.equal(document.getElementById('closedRetryBtn').style.display, 'none');

      status = 0;
      await initParticipantForm();
      assert.deepEqual(shown(), ['activeFormView']);
      page.fillBasics();
      pickHotel();
      assert.equal((await page.submit()).status, 200);
      await resetForAnotherRegistration();
      assert.ok(document.activeElement === document.getElementById('eventTitle'), 'fokus je na začátku formuláře');
    }, { parsePicker: true });
  });
});

test('#387 během načítání obsazenosti je místo výběru lůžka text a opožděná chyba starého dotazu nic nezmění', async () => {
  await withFullEdition({}, async (ctx) => {
    await withPage(ctx, async (page) => {
      fillEverything(page, ctx.custom);
      assert.equal((await page.submit()).status, 200);
      let failOld;
      let releaseNew;
      let count = 0;
      const passThrough = globalThis.fetch;
      interceptFetch((url) => {
        if (!isRooms(url)) return undefined;
        count += 1;
        return count === 1
          ? new Promise((_, reject) => { failOld = () => reject(new Error('offline')); })
          : new Promise((resolve) => { releaseNew = () => resolve(passThrough(url)); });
      });
      const late = loadAccommodationData(ctx.slug);
      const reset = resetForAnotherRegistration();
      while (!releaseNew) await new Promise((r) => setImmediate(r));
      assert.match(page.document.getElementById('accommodationPickerRoot').textContent, /Načítám přehled/);
      assert.deepEqual(['first_name', 'email', 'allergies'].map((k) => page.el(k).value), ['', '', 'Žádné']);
      failOld();
      await late;
      assert.equal(participantAccState.status, 'loading');
      releaseNew();
      await reset;
      assert.equal(participantAccState.status, 'ready');
      await assertLikeFresh(ctx, page);
    }, { parsePicker: true });
  });
});
