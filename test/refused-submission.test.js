// Issues #384 and #484: what the public form shows after the server refuses a submission.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db.js';
import { SHARED_ROOM_COLUMN } from '../src/domain/catalog-seed.js';
import { listRows, requireCatalog } from '../src/db/repos/catalogs.repo.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { participantAccState } from '../public/js/participant/accommodation-picker.js';
import { changeWizardStep, getWizardState, jumpToWizardStep, onSubmitParticipantForm } from '../public/js/participant.js';
import { admin, withEdition, withPage } from './helpers/participant-page.js';

const HOTEL = 'Hotel Odmítnutí';
const SCHOOL = 'Škola Odmítnutí';
const DORM = 'Tělocvična';
const LAYOUTS = ['steps', 'single'];
const off = { enabled: false };

/** Edition on live catalogs: a hotel with two beds, a shared room for one, two workshops and a price list. */
async function withOffer({ layoutMode = 'steps', ...edition }, fn) {
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    await withEdition({ prices: { fee_standard: 900 }, ...edition }, async (ctx) => {
      const { formId } = ctx;
      db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, formId);
      const add = (slug, data) => createRow(slug, data, 'Test', { formId }).id;
      const base = { short_name: '', price_czk: 0, price_eur: 0, unlimited: false };
      const hotel = add('houses', { ...base, name: HOTEL, price_czk: 500 });
      const room = add('rooms_accommodation', { house: hotel, name: 'Pokoj 1', beds: 2, audience: 'Kdokoli' });
      const school = add('houses', { ...base, name: SCHOOL, price_czk: 100 });
      add('rooms_accommodation', { house: school, name: DORM, beds: 1, audience: 'Kdokoli', [SHARED_ROOM_COLUMN.key]: true });
      const block = listRows(requireCatalog('blocks', { formId }).id).find((r) => r.data.code === 'BLOK1').id;
      for (const [name, capacity] of [['Dílna A', 1], ['Dílna B', 9]]) {
        add('workshop_terms', { block, capacity, workshop: add('workshops', { name, brief_description: `Popis ${name}` }) });
      }
      // Through the API: the server keeps the catalogs in its memory.
      const call = async (method, url, body) => {
        const res = await admin(method, `/api/admin/catalogs/${url}?formId=${formId}`, body);
        const text = await res.text();
        assert.equal(res.status, 200, text);
      };
      const change = (slug, id, data) => call('PATCH', `${slug}/rows/${id}`, data);
      const archive = (slug, id) => call('POST', `${slug}/rows/${id}/archive`, { archived: true });
      assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
      await fn({ ...ctx, hotel, room, change, archive });
    });
  } finally {
    await (await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive })).text();
  }
}

/** The page with recorded scrolling, clickable picker and a hook into its requests. */
const open = (ctx, fn, opts = {}) => withPage(ctx, async (page) => {
  page.scrolls = [];
  globalThis.window.scrollTo = (to) => page.scrolls.push(to);
  page.banner = page.document.getElementById('errorBanner');
  page.error = (key) => {
    const el = page.document.getElementById(`err-${key}`);
    return el.classList.contains('visible') ? el.textContent : '';
  };
  page.picker = () => page.document.getElementById('accommodationPickerRoot').textContent;
  page.click = (key) => page.document.querySelector(`[data-acc="${key}"]`).dispatchEvent({ type: 'click', bubbles: true });
  page.pick = (houseName, own = false) => {
    const i = participantAccState.houses.findIndex((h) => h.name === houseName);
    page.click(`house:${i}`);
    page.click(own ? `own:${i}` : `bed:${i}:0:0`);
  };
  page.choice = () => ['accommodation_house', 'accommodation_bed'].map((k) => page.el(k).value);
  page.workshop = (name) => page.el('ws_block1').options.find((o) => o.textContent.includes(name));
  page.buttons = () => ['submitBtnSingle', 'submitBtnSteps'].map((id) => page.document.getElementById(id)).map((b) => `${b.textContent} ${b.disabled}`);
  page.intercept = (answer) => {
    const passThrough = globalThis.fetch;
    const urls = [];
    globalThis.fetch = (url, o) => {
      urls.push(String(url));
      return answer(String(url)) ?? passThrough(url, o);
    };
    return urls;
  };
  await fn(page);
}, { parsePicker: true, ...opts });

const isRegister = (url) => url === '/api/register';
const isRooms = (url) => url.includes('/rooms?');
const json = (data, status) => new Response(JSON.stringify(data), { status });
const stepIds = ['sec-personal', 'sec-accommodation', 'sec-catering', 'sec-workshops', 'sec-finance', 'consent'];
const send = () => onSubmitParticipantForm({ preventDefault() {} });

/** Common to every refusal: the banner is in view and focused, the right sections are visible, the page can be sent again. */
function assertRefused(page, layoutMode, stepId) {
  const { document } = page;
  assert.equal(page.banner.className, 'alert-banner error');
  assert.ok(page.scrolls.length > 0, 'okno odscrolluje k chybě');
  assert.ok(document.activeElement === page.banner, 'fokus je na chybě');
  assert.equal(page.banner.getAttribute('tabindex'), '-1');
  assert.deepEqual(page.buttons(), ['Odeslat přihlášku false', 'Odeslat přihlášku false']);
  const visible = document.querySelectorAll('section[data-step-section]').filter((s) => s.style.display !== 'none').map((s) => s.dataset.stepSection);
  if (layoutMode === 'steps') assert.deepEqual(visible, [stepId]);
  else assert.deepEqual(visible.sort(), [...stepIds].filter((id) => visible.includes(id)).sort());
  if (layoutMode === 'single') assert.ok(visible.length > 3, `skryté sekce: ${visible}`);
  assert.equal(document.getElementById('activeFormView').style.display, 'block');
}

for (const layoutMode of LAYOUTS) {
  test(`#384 ${layoutMode}: lůžko mezitím obsazené, výběr zmizí a jiné lůžko jde hned odeslat`, async () => {
    await withOffer({ layoutMode }, async (ctx) => {
      await open(ctx, async (page) => {
        page.answer('city', 'Testov');
        page.pick(HOTEL);
        const [house, bed] = page.choice();
        assert.equal(page.price(), '1400');
        assert.equal((await ctx.post({ accommodation: 'Ano', accommodation_house: house, accommodation_bed: bed })).status, 200);
        if (layoutMode === 'steps') jumpToWizardStep(getWizardState().stepCount - 1);

        page.scrolls = [];
        assert.equal((await page.submit()).status, 409);
        assertRefused(page, layoutMode, 'sec-accommodation');
        assert.deepEqual([participantAccState.selectedBed, ...page.choice(), page.el('accommodation').checked], [null, '', '', false]);
        assert.doesNotMatch(page.picker(), /Vybráno/);
        assert.equal(page.price(), '900');
        assert.match(page.error('accommodation_bed'), /obsazeno/);
        assert.match(page.banner.textContent, /obsazeno/);
        assert.equal(page.el('city').value, 'Testov');

        const i = participantAccState.houses.findIndex((h) => h.name === HOTEL);
        assert.equal(page.document.querySelector(`[data-acc="bed:${i}:0:0"]`), null);
        page.click(`bed:${i}:0:1`);
        assert.equal(page.error('accommodation_bed'), '', 'nový výběr chybu smaže');
        assert.equal(page.banner.className, 'alert-banner');
        const { status, row } = await page.submit();
        assert.deepEqual([status, row.accommodation_house, row.city], [200, HOTEL, 'Testov']);
      });
    });
  });

  test(`#484 ${layoutMode}: archivovaný objekt, nová nabídka bez obnovení stránky`, async () => {
    await withOffer({ layoutMode }, async (ctx) => {
      await open(ctx, async (page) => {
        page.answer('city', 'Testov');
        page.pick(HOTEL);
        await ctx.archive('houses', ctx.hotel);
        const { status, body } = await page.submit();
        assert.ok(status === 400 || status === 409, JSON.stringify(body));
        assertRefused(page, layoutMode, 'sec-accommodation');
        assert.notEqual(page.error('accommodation_bed'), '');
        assert.deepEqual(page.choice(), ['', '']);
        assert.equal(participantAccState.houses.some((h) => h.name === HOTEL), false);
        assert.equal(page.document.getElementById('accommodationPickerRoot').innerHTML.includes(HOTEL), false);
        assert.equal(page.el('city').value, 'Testov');
        page.pick(SCHOOL);
        assert.deepEqual([(await page.submit()).status, page.banner.className], [200, 'alert-banner']);
      });
    });
  });

  test(`#384 ${layoutMode}: workshop mezitím plný, volba zmizí a lůžko zůstane`, async () => {
    await withOffer({ layoutMode }, async (ctx) => {
      await open(ctx, async (page) => {
        page.pick(HOTEL);
        const bed = page.choice();
        page.answer('ws_block1', page.workshop('Dílna A').value);
        assert.equal((await ctx.post({ ws_block1: page.workshop('Dílna A').value })).status, 200);
        assert.equal((await page.submit()).status, 409);
        assertRefused(page, layoutMode, 'sec-workshops');
        assert.match(page.error('ws_block1'), /plně obsazený/);
        assert.match(page.banner.textContent, /plně obsazený/);
        assert.equal(page.el('ws_block1').value, '');
        assert.match(page.workshop('Dílna A').textContent, /PLNO/);
        assert.equal('disabled' in page.workshop('Dílna A').attrs, true);
        assert.match(page.item('ws_block1').querySelector('.lg-select-value').textContent, /Vyberte/);
        assert.deepEqual([page.choice(), page.price()], [bed, '1400']);
        page.answer('ws_block1', page.workshop('Dílna B').value);
        const { status, row } = await page.submit();
        assert.deepEqual([status, row.ws_block1, row.accommodation_house], [200, 'Dílna B', HOTEL]);
      });
    });
  });

  test(`#384 ${layoutMode}: chyby na více krocích, výpadek sítě a ostatní odmítnutí`, async () => {
    await withOffer({ layoutMode }, async (ctx) => {
      await open(ctx, async (page) => {
        page.pick(HOTEL);
        const bed = page.choice();
        let answer;
        page.intercept((url) => (isRegister(url) ? answer() : undefined));
        const refuse = async (fn) => {
          if (layoutMode === 'steps') { jumpToWizardStep(getWizardState().stepCount - 1); }
          page.scrolls = [];
          page.document.getElementById('gdpr_consent').focus();
          answer = fn;
          await send();
        };
        // The order of keys follows the field list, not the steps.
        await refuse(() => json({ error: 'Formulář obsahuje chyby.', errors: { emergency_phone: 'Neplatný telefon.', allergies: 'Příliš dlouhé.' } }, 400));
        assertRefused(page, layoutMode, 'sec-catering');
        assert.deepEqual([page.error('emergency_phone'), page.error('allergies')], ['Neplatný telefon.', 'Příliš dlouhé.']);

        const plain = [
          [() => Promise.reject(new TypeError('offline')), /připojení k internetu/],
          [() => json({ error: 'Registrace na tuto akci jsou v tuto chvíli uzavřeny.' }, 403), /uzavřeny/],
          [() => json({ error: 'Cílový formulář neexistuje.' }, 404), /neexistuje/],
          [() => json({ error: 'Příliš mnoho registrací z této adresy. Zkuste to později.' }, 429), /Příliš mnoho/],
          [() => json({ error: 'Interní chyba serveru.' }, 500), /nezdařilo.*znovu/],
          [() => new Response('<h1>Bad gateway</h1>', { status: 502 }), /nezdařilo.*znovu/],
          [() => new Response('', { status: 413 }), /nezdařilo.*znovu/],
          [() => json({ errors: {} }, 400), /nezdařilo.*znovu/],
        ];
        for (const [fn, text] of plain) {
          await refuse(fn);
          assertRefused(page, layoutMode, 'consent');
          assert.match(page.banner.textContent, text);
          assert.deepEqual([page.error('emergency_phone'), page.error('allergies')], ['', ''], 'staré chyby zmizí');
          assert.deepEqual(page.choice(), bed);
        }
        answer = () => undefined;
        assert.equal((await page.submit()).status, 200);
      });
    });
  });
}

test('#384 místo ve společné místnosti a pokoj určený jinému pohlaví', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(SCHOOL);
      assert.equal((await ctx.post({ accommodation: 'Ano', accommodation_house: SCHOOL, accommodation_bed: DORM })).status, 200);
      assert.equal((await page.submit()).status, 409);
      assert.deepEqual(page.choice(), ['', '']);
      assert.match(page.picker(), /Obsazeno/);

      page.answer('gender', 'Muž');
      page.pick(HOTEL);
      await ctx.change('rooms_accommodation', ctx.room, { audience: 'Jen ženy' });
      assert.equal((await page.submit()).status, 400);
      assertRefused(page, 'steps', 'sec-accommodation');
      assert.deepEqual(page.choice(), ['', '']);
      assert.notEqual(page.error('accommodation_bed'), '');
      assert.match(page.picker(), /Jen pro ženy/);
    });
  });
});

test('#384 platný výběr zůstane, neplatný zmizí i při odmítnutí z jiného důvodu', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      const email = page.el('email').value;
      assert.equal((await ctx.post({ email })).status, 200);
      page.pick(HOTEL);
      const bed = page.choice();
      page.answer('ws_block1', page.workshop('Dílna A').value);
      assert.equal((await page.submit()).status, 400);
      assertRefused(page, 'steps', 'sec-personal');
      assert.match(page.error('email'), /už je zaregistrovaný/);
      assert.match(page.banner.textContent, /už je zaregistrovaný/);
      assert.deepEqual([page.choice(), page.el('ws_block1').value], [bed, 'Dílna A']);
      assert.match(page.picker(), /Vybráno/);

      assert.equal((await ctx.post({ accommodation: 'Ano', accommodation_house: bed[0], accommodation_bed: bed[1], ws_block1: 'Dílna A' })).status, 200);
      assert.equal((await page.submit()).status, 400);
      assertRefused(page, 'steps', 'sec-personal');
      assert.deepEqual([page.choice(), page.el('ws_block1').value], [['', ''], '']);
      assert.notEqual(page.error('accommodation_bed'), '');
      assert.notEqual(page.error('ws_block1'), '');
    });
  });
});

test('#384 nová nabídka se nenačte: starý výběr zmizí a přehled jde načíst znovu', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      const [house, bed] = page.choice();
      await ctx.post({ accommodation: 'Ano', accommodation_house: house, accommodation_bed: bed });
      let broken = true;
      page.intercept((url) => (broken && !isRegister(url) ? Promise.reject(new Error('offline')) : undefined));
      assert.equal((await page.submit()).status, 409);
      assertRefused(page, 'steps', 'sec-accommodation');
      assert.deepEqual([participantAccState.status, participantAccState.houses.length, ...page.choice()], ['error', 0, '', '']);
      assert.match(page.picker(), /nepodařilo načíst/);
      assert.equal(page.price(), '900');

      broken = false;
      page.click('reload');
      while (participantAccState.status === 'loading') await new Promise((r) => { setTimeout(r, 5); });
      page.pick(SCHOOL);
      assert.equal((await page.submit()).status, 200);
    });
  });
});

test('#384 výpadek nabídky po chybě, která se ubytování netýká, výběr nezruší', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      const bed = page.choice();
      page.intercept((url) => (isRegister(url) ? json({ errors: { email: 'Neplatný e-mail.' } }, 400) : Promise.reject(new Error('offline'))));
      await send();
      assert.deepEqual([page.choice(), page.price(), page.error('email')], [bed, '1400', 'Neplatný e-mail.']);
    });
  });
});

test('#384 opožděná odpověď staršího dotazu nevrátí starou nabídku', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      const old = structuredClone(participantAccState.houses);
      page.pick(HOTEL);
      const { loadAccommodationData } = await import('../public/js/participant/accommodation-picker.js');
      let release;
      let held = true;
      page.intercept((url) => {
        if (!isRooms(url) || !held) return undefined;
        held = false;
        return new Promise((resolve) => { release = () => resolve(json({ houses: old }, 200)); });
      });
      const late = loadAccommodationData(ctx.slug);
      await ctx.archive('houses', ctx.hotel);
      await page.submit();
      release();
      await late;
      assert.equal(participantAccState.houses.some((h) => h.name === HOTEL), false);
      assert.deepEqual(page.choice(), ['', '']);
    });
  });
});

test('#384 ročník bez výběru lůžek a ročník bez ubytování', async (t) => {
  await t.test('jen objekty', async () => {
    await withOffer({ fieldsConfig: { accommodation_bed: off } }, async (ctx) => {
      await open(ctx, async (page) => {
        page.fillBasics();
        page.pick(HOTEL, true);
        assert.deepEqual(page.choice(), [HOTEL, '']);
        await ctx.archive('houses', ctx.hotel);
        const { status } = await page.submit();
        assert.ok(status === 400 || status === 409);
        assertRefused(page, 'steps', 'sec-accommodation');
        assert.deepEqual(page.choice(), ['', '']);
        assert.notEqual(page.error('accommodation_house'), '');
        page.pick(SCHOOL, true);
        assert.equal(page.error('accommodation_house'), '');
        assert.equal((await page.submit()).status, 200);
      }, { fill: false });
    });
  });
  await t.test('bez ubytování', async () => {
    const fieldsConfig = Object.fromEntries(['accommodation', 'accommodation_house', 'accommodation_bed'].map((k) => [k, off]));
    await withEdition({ fieldsConfig }, async (ctx) => {
      await open(ctx, async (page) => {
        await ctx.post({ email: page.el('email').value });
        assert.equal((await page.submit()).status, 400);
        assertRefused(page, 'steps', 'sec-personal');
        page.answer('email', ctx.email());
        assert.deepEqual([page.error('email'), page.banner.className], ['', 'alert-banner']);
        assert.equal((await page.submit()).status, 200);
      });
    });
  });
});

test('#384 volba zamčená pravidlem a chyba u skrytého nebo neznámého pole je čitelná v banneru', async () => {
  const always = { field: 'first_name', op: 'neq', value: 'nikdo takový' };
  const rules = [{ when: always, then: [{ action: 'set', field: 'ws_block1', value: 'Dílna A', lock: true }, { action: 'hide', fields: ['allergies', 'accommodation_bed'] }] }];
  await withOffer({ rules }, async (ctx) => {
    await open(ctx, async (page) => {
      assert.equal((await ctx.post({})).status, 200);
      assert.equal((await page.submit()).status, 409);
      assertRefused(page, 'steps', 'sec-workshops');
      assert.deepEqual([page.el('ws_block1').value, page.el('ws_block1').disabled], ['Dílna A', true]);
      assert.match(page.error('ws_block1'), /plně obsazený/);

      for (const [errors, text] of [
        [{ allergies: 'Příliš dlouhé.' }, /Alergie.*Příliš dlouhé\./i],
        [{ accommodation_house: 'Vybraný ubytovací objekt už není v nabídce.' }, /objekt už není v nabídce/],
        [{ nova_otazka: 'Povinné pole.' }, /Povinné pole\..*obnovte/],
      ]) {
        page.intercept((url) => (isRegister(url) ? json({ errors }, 400) : undefined));
        await send();
        assertRefused(page, 'steps', 'sec-workshops');
        assert.match(page.banner.textContent, text);
      }
    });
  });
});

test('#384 dvojklik pošle jediný požadavek a oprava pole smaže jen jeho chybu', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      let answer = () => json({ errors: { email: 'Neplatný e-mail.', city: '<b>Město</b>' } }, 400);
      const urls = page.intercept((url) => (isRegister(url) ? answer() : undefined));
      await Promise.all([send(), send()]);
      assert.equal(urls.filter(isRegister).length, 1);
      page.answer('email', ctx.email());
      assert.deepEqual([page.error('email'), page.error('city'), page.banner.className], ['', '<b>Město</b>', 'alert-banner error']);
      assert.doesNotMatch(page.banner.innerHTML, /<b>/);
      changeWizardStep(1);
      answer = () => undefined;
      assert.equal((await page.submit()).status, 200);
    });
  });
});

test('#384 chyba při kontrole v prohlížeči vede fokus na stejné místo', async () => {
  await withOffer({ layoutMode: 'single' }, async (ctx) => {
    await open(ctx, async (page) => {
      page.answer('email', '');
      await send();
      assert.equal(page.posts.length, 0);
      assertRefused(page, 'single');
    });
  });
});

test('#387 přejmenovaný objekt i workshop zůstanou po odmítnutí vybrané pod novým názvem', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      page.answer('ws_block1', page.workshop('Dílna B').value);
      const workshopId = listRows(requireCatalog('workshops', { formId: ctx.formId }).id).find((r) => r.data.name === 'Dílna B').id;
      await ctx.change('houses', ctx.hotel, { name: 'Hotel Nový' });
      await ctx.change('workshops', workshopId, { name: 'Dílna B2' });
      page.answer('email', 'neplatny');
      assert.equal((await page.submit()).status, 400);
      assert.equal(page.choice()[0], 'Hotel Nový');
      assert.equal(page.el('ws_block1').value, 'Dílna B2');
      assert.deepEqual([page.error('accommodation_bed'), page.error('ws_block1')], ['', '']);
      page.answer('email', ctx.email());
      const { status, row } = await page.submit();
      assert.equal(status, 200);
      assert.deepEqual([row.accommodation_house, row.ws_block1], ['Hotel Nový', 'Dílna B2']);
    });
  });
});

test('#387 pole opravené během načítání nabídky starou chybu nedostane a rozepsané datum zůstane', async () => {
  await withOffer({ fieldsConfig: { birth_date: { enabled: true } } }, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      await ctx.post({ accommodation: 'Ano', accommodation_house: HOTEL, accommodation_bed: page.choice()[1] });
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const passThrough = globalThis.fetch;
      page.intercept((url) => {
        if (isRegister(url)) return json({ errors: { email: 'Neplatný e-mail.' } }, 400);
        return isRooms(url) ? gate.then(() => passThrough(url)) : undefined;
      });
      const sending = send();
      while (!page.error('email')) await new Promise((r) => setImmediate(r));
      page.answer('email', ctx.email());
      const typed = page.item('birth_date').querySelector('.lg-date-input');
      typed.value = '12. 6.';
      typed.dispatchEvent({ type: 'input', bubbles: true });
      release();
      await sending;
      assert.equal(page.error('email'), '');
      assert.match(page.error('accommodation_bed'), /už není v nabídce/);
      assert.equal(typed.value, '12. 6.');
    });
  });
});

test('#387 po opravě pole zůstane v banneru chyba, která u žádného pole vidět není', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      page.intercept((url) => (isRegister(url) ? json({ errors: { email: 'Neplatný e-mail.', nova_otazka: 'Povinné pole.' } }, 400) : undefined));
      await send();
      assert.match(page.banner.textContent, /zvýrazněná pole.*Povinné pole\./);
      page.answer('email', ctx.email());
      assert.equal(page.banner.className, 'alert-banner error');
      assert.match(page.banner.textContent, /^Povinné pole\./);
    });
  });
});

test('#387 načtení nové nabídky má časový limit a po odmítnutí se přepočítá cena i vizitky', async () => {
  await withOffer({}, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      page.answer('ws_block1', page.workshop('Dílna A').value);
      const root = page.item('ws_block1').querySelector('.ws-cards-root');
      page.item('ws_block1').querySelector('.ws-cards-toggle-btn').dispatchEvent({ type: 'click' });
      assert.equal(page.price(), '1400');
      await ctx.change('houses', ctx.hotel, { price_czk: 700 });
      assert.equal((await ctx.post({ ws_block1: 'Dílna A' })).status, 200);
      const signals = [];
      const passThrough = globalThis.fetch;
      globalThis.fetch = (url, o) => { if (!isRegister(String(url))) signals.push(o?.signal instanceof AbortSignal); return passThrough(url, o); };
      assert.equal((await page.submit()).status, 409);
      assert.deepEqual(signals, [true, true]);
      assert.equal(page.price(), '1600');
      assert.match(root.textContent, /Dílna A.*PLNO/s);
    });
  });
});

test('#387 volbu, kterou drží zámek pravidla, stránka nehlásí jako ztracenou', async () => {
  const always = { field: 'first_name', op: 'neq', value: 'nikdo takový' };
  const rules = [{ when: always, then: [{ action: 'set', field: 'ws_block1', value: 'Dílna A', lock: true }] }];
  await withOffer({ rules }, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      assert.equal((await ctx.post({})).status, 200);
      page.intercept((url) => (isRegister(url) ? json({ errors: { email: 'Neplatný e-mail.' } }, 400) : undefined));
      await send();
      assert.equal(page.error('ws_block1'), '');
      assert.equal(page.error('email'), 'Neplatný e-mail.');
    });
  });
});

test('#387 pravidlo zamkne jen objekt po výběru lůžka jinde: odešle se zamčený objekt bez cizího lůžka', async () => {
  const rules = [{ when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [{ action: 'set', field: 'accommodation_house', value: SCHOOL, lock: true }] }];
  await withOffer({ rules }, async (ctx) => {
    await open(ctx, async (page) => {
      page.pick(HOTEL);
      page.answer('gender', 'Žena');
      assert.equal(page.el('accommodation_bed').value, '');
      page.pick(SCHOOL);
      const { status, row, body } = await page.submit();
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual([row.accommodation_house, row.accommodation_bed.startsWith(DORM)], [SCHOOL, true]);
    });
  });
});

test('#387 povinný zájem o ubytování splní i „Nepotřebuji ubytování“, na stránce i na serveru', async () => {
  await withOffer({ fieldsConfig: { accommodation: { required: true } } }, async (ctx) => {
    const house = { name: 'Nepotřebuji ubytování', short_name: '', price_czk: 0, price_eur: 0, unlimited: true };
    const added = await admin('POST', `/api/admin/catalogs/houses/rows?formId=${ctx.formId}`, house);
    assert.equal(added.status, 200, await added.text());
    await open(ctx, async (page) => {
      const { status, row, body } = await page.submit();
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual([row.accommodation, row.accommodation_house], ['Ne', 'Nepotřebuji ubytování']);
      const refused = await ctx.post({ accommodation: 'Ne', accommodation_house: '', accommodation_bed: '' });
      assert.deepEqual([refused.status, !!refused.body.errors.accommodation], [400, true]);
    });
  });
});
