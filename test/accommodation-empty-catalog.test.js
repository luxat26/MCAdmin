// Issue #457: public registration of an edition without any active accommodation house.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, getForm, getRegistration } from '../src/db.js';
import { FIELDS } from '../src/fields.js';
import { createRow } from '../src/db/repos/catalog-rows.repo.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { updateConditionalFields } from '../public/js/participant/form-rules-ui.js';
import { participantAccState, selectBed } from '../public/js/participant/accommodation-picker.js';
import {
  initParticipantForm, onSubmitParticipantForm, isStepComplete, changeWizardStep, getWizardState,
  resetForAnotherRegistration, setWizardStateForTest,
} from '../public/js/participant.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const realFetch = globalThis.fetch;
const PICKER_FIELDS = ['accommodation', 'accommodation_house', 'accommodation_bed'];
const REQUIRED_PICKER = Object.fromEntries(PICKER_FIELDS.map((k) => [k, { required: true }]));
const BED_ERROR = /Vyberte si prosím konkrétní lůžko/;

const HOTEL = { name: 'Hotel Test', price_czk: 500, rooms: [{ name: 'Pokoj 1', beds: 2 }] };
const NO_ROOMS = { name: 'Dům bez pokojů', price_czk: 500, rooms: [] };
const NO_LODGING = { name: 'Nepotřebuji ubytování', price_czk: 0, unlimited: true, rooms: [] };

let adminCookie = '';
async function admin(method, url, body) {
  if (!adminCookie) {
    const res = await realFetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'superadmin@test.local' }),
    });
    assert.equal(res.status, 200);
    adminCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  }
  return realFetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: adminCookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body && JSON.stringify(body),
  });
}

let ipCounter = 0;
const nextIp = () => `10.57.1.${(ipCounter += 1)}`;

/** Runs `fn` with a temporary edition on live catalogs; the switch and all data are restored afterwards. */
async function withEdition({ catalog = [], fieldsConfig = {}, rules = [], layoutMode = 'steps' }, fn) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const formId = createForm({ slug: `acc-457-${stamp}`, title: `Bez ubytování ${stamp}`, fieldsConfig });
  const { slug } = getForm(formId);
  const wasLive = (await (await admin('GET', '/api/admin/catalogs/live')).json()).enabled;
  try {
    db.prepare('UPDATE forms SET layout_mode = ? WHERE id = ?').run(layoutMode, formId);
    const houseIds = catalog.map(({ rooms, ...house }) => {
      const { id } = createRow('houses', { short_name: '', price_eur: 0, unlimited: false, ...house }, 'Test', { formId });
      for (const room of rooms) createRow('rooms_accommodation', { house: id, audience: 'Kdokoli', ...room }, 'Test', { formId });
      return id;
    });
    if (rules.length) tx(() => saveFormRules(formId, rules));
    assert.equal((await admin('PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);
    const archiveHouses = async () => {
      for (const id of houseIds) {
        assert.equal((await admin('POST', `/api/admin/catalogs/houses/rows/${id}/archive?formId=${formId}`, { archived: true })).status, 200);
      }
    };
    const rows = () => db.prepare('SELECT id FROM registrations WHERE form_id = ? ORDER BY id').all(formId).map((r) => getRegistration(r.id));
    const post = async (data) => {
      const res = await realFetch(`${BASE}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() },
        body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Účastník', email: `acc457.${nextIp()}.${stamp}@test.local`, ...data }),
      });
      return { status: res.status, body: await res.json() };
    };
    await fn({ slug, stamp, archiveHouses, rows, post });
  } finally {
    await admin('PUT', '/api/admin/catalogs/live', { enabled: wasLive });
    deleteForm(formId);
  }
}

function makeElement(id) {
  const classes = new Set();
  return {
    id, value: '', checked: false, disabled: false, textContent: '', innerHTML: '', className: '', dataset: {}, style: {}, children: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c)),
    },
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null, addEventListener() {}, dispatchEvent() {},
    querySelector: () => null, appendChild() {}, closest: () => null,
  };
}

/** Opens the real public page modules over a minimal DOM; requests go to the test server. */
async function withPage(slug, fn, { rooms = null } = {}) {
  const original = { document: globalThis.document, window: globalThis.window, acc: { ...participantAccState } };
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, makeElement(id));
    return els.get(id);
  };
  for (const f of FIELDS) el(`f_${f.key}`);
  const form = el('participantForm');
  form.elements = new Proxy({}, { get: (_, key) => els.get(`f_${String(key)}`) });
  form.reset = () => { for (const [id, e] of els) if (id.startsWith('f_') || id === 'gdpr_consent') Object.assign(e, { value: '', checked: false }); };

  const page = { el, form, rooms, posts: [], responses: [], meta: null };
  globalThis.document = {
    documentElement: makeElement('html'), getElementById: el, createElement: () => makeElement(''),
    querySelectorAll: (sel) => (sel === '.field-error-msg' ? [...els.values()].filter((e) => e.id.startsWith('err-')) : []),
  };
  globalThis.window = { location: { pathname: `/f/${slug}`, search: '' }, scrollTo() {} };
  globalThis.fetch = async (url, opts = {}) => {
    if (page.rooms && String(url).includes('/rooms')) return page.rooms();
    const res = await realFetch(`${BASE}${url}`, { ...opts, headers: { ...opts.headers, 'X-Forwarded-For': nextIp() } });
    if (opts.method === 'POST') {
      page.posts.push(JSON.parse(opts.body));
      page.responses.push({ status: res.status, body: await res.clone().json() });
    }
    return res;
  };
  page.fill = (email) => {
    for (const f of getWizardState().formMeta.fields) {
      if (!f.required || PICKER_FIELDS.includes(f.key)) continue;
      const input = el(`f_${f.key}`);
      if (f.type === 'bool') input.checked = true;
      else input.value = { select: f.options?.[0], date: '2000-01-01', tel: '777123456', zip: '11000', number: '1' }[f.type] || 'Test';
    }
    el('f_email').value = email;
    el('gdpr_consent').checked = true;
  };
  page.submit = () => onSubmitParticipantForm({ preventDefault() {} });
  page.accIndex = 1;
  try {
    Object.assign(participantAccState, { houses: [], selectedHouseId: null, selectedBed: null, status: 'loading', pricing: null });
    await initParticipantForm();
    await fn(page);
  } finally {
    setWizardStateForTest({ steps: [], stepIndex: 0, meta: null });
    Object.assign(participantAccState, original.acc);
    Object.assign(globalThis, { document: original.document, window: original.window, fetch: realFetch });
    if (!original.document) delete globalThis.document;
    if (!original.window) delete globalThis.window;
  }
}

function assertBedRequired(page) {
  assert.match(page.el('err-accommodation_bed').textContent, BED_ERROR);
  assert.equal(page.posts.length, 0, 'the registration must not be sent');
  assert.equal(isStepComplete(page.accIndex), false);
}

function assertStoredWithoutAccommodation(row) {
  assert.equal(row.accommodation, 'Ne');
  assert.equal(row.accommodation_house, '');
  assert.equal(row.accommodation_bed, '');
}

for (const layoutMode of ['steps', 'single']) {
  for (const [label, fieldsConfig] of [['výchozí pole', {}], ['pole ubytování povinná ve Studiu', REQUIRED_PICKER]]) {
    test(`#457 ročník bez objektů: přihláška projde a uloží se (${layoutMode}, ${label})`, async () => {
      await withEdition({ layoutMode, fieldsConfig }, async ({ slug, stamp, rows }) => {
        await withPage(slug, async (page) => {
          assert.equal(getWizardState().formMeta.layout_mode, layoutMode);
          assert.match(page.el('accommodationPickerRoot').innerHTML, /není k dispozici/);
          page.fill(`acc457.${stamp}@test.local`);
          if (layoutMode === 'steps') {
            for (let i = 1; i < getWizardState().stepCount; i++) changeWizardStep(1);
            assert.match(page.el('stepsProgressBar').innerHTML, /step-indicator completed"[^>]*><span class="step-num">✓<\/span><span>Ubytování/);
          }
          assert.equal(isStepComplete(page.accIndex), true);
          await page.submit();
          assert.equal(page.responses[0]?.status, 200, JSON.stringify([page.responses, page.el('errorBanner').textContent]));
          assert.equal(page.posts[0].accommodation, 'Ne');
          assert.equal(page.posts[0].accommodation_house, '');
          assert.equal(page.posts[0].accommodation_bed, '');
          assert.match(page.el('livePriceBreakdownRoot').innerHTML, /Ubytování[^<]*<\/span>\s*<span class="lg-price-row-val">0 Kč/);
          assert.equal(String(page.responses[0].body.totalPrice), page.el('f_total_price').value);
          assert.doesNotMatch(page.el('regSummaryBox').innerHTML, /Ubytování</);
          assertStoredWithoutAccommodation(rows()[0]);

          // "Nová přihláška" loads the empty overview again, so the second one goes through as well.
          await resetForAnotherRegistration();
          page.fill(`acc457.2.${stamp}@test.local`);
          await page.submit();
          assert.equal(page.responses[1]?.status, 200);
          assert.equal(rows().length, 2);
        });
      });
    });
  }
}

test('#457 všechny objekty archivované se chovají jako prázdný číselník', async () => {
  await withEdition({ catalog: [HOTEL, NO_LODGING] }, async ({ slug, stamp, archiveHouses, rows }) => {
    await archiveHouses();
    await withPage(slug, async (page) => {
      page.fill(`acc457.${stamp}@test.local`);
      await page.submit();
      assert.equal(page.responses[0]?.status, 200);
      assertStoredWithoutAccommodation(rows()[0]);
    });
  });
});

test('#483 omezený objekt bez pokojů se nenabízí, pokud existuje jiný objekt s pokoji', async (t) => {
  await t.test('samotný objekt bez pokojů se chová jako prázdný číselník', async () => {
    await withEdition({ catalog: [NO_ROOMS], fieldsConfig: REQUIRED_PICKER }, async ({ slug, stamp, rows }) => {
      await withPage(slug, async (page) => {
        page.fill(`acc483.${stamp}@test.local`);
        await page.submit();
        assert.equal(page.responses[0]?.status, 200);
        assertStoredWithoutAccommodation(rows()[0]);
      });
    });
  });
  await t.test('objekt bez pokojů se vynechá vedle objektu s lůžky', async () => {
    await withEdition({ catalog: [NO_ROOMS, HOTEL], fieldsConfig: REQUIRED_PICKER }, async ({ slug, stamp, rows }) => {
      await withPage(slug, async (page) => {
        assert.deepEqual(participantAccState.houses.map((h) => h.name), [HOTEL.name]);
        page.fill(`acc483.2.${stamp}@test.local`);
        await page.submit();
        assert.equal(page.posts.length, 0);
        assert.equal(isStepComplete(page.accIndex), false);
        assert.equal(rows().length, 0);
      });
    });
  });
});

test('#457 s aspoň jedním objektem je výběr dál povinný', async (t) => {
  for (const [label, catalog] of [['objekt s lůžky', [HOTEL]], ['jen „Nepotřebuji ubytování“', [NO_LODGING]]]) {
    await t.test(label, async () => {
      await withEdition({ catalog }, async ({ slug, stamp, rows }) => {
        await withPage(slug, async (page) => {
          page.fill(`acc457.${stamp}@test.local`);
          await page.submit();
          assertBedRequired(page);
          assert.equal(getWizardState().currentStepIndex, page.accIndex);
          assert.equal(rows().length, 0);
        });
      });
    });
  }
});

test('#457 nenačtený přehled ubytování výběr dál vyžaduje', async (t) => {
  const failures = {
    'chyba serveru': async () => new Response('{}', { status: 500 }),
    'výpadek sítě': async () => { throw new Error('offline'); },
    'odpověď bez seznamu objektů': async () => new Response('{}', { status: 200 }),
  };
  for (const [label, rooms] of Object.entries(failures)) {
    await t.test(label, async () => {
      await withEdition({}, async ({ slug, stamp }) => {
        await withPage(slug, async (page) => {
          page.fill(`acc457.${stamp}@test.local`);
          await page.submit();
          assertBedRequired(page);
        }, { rooms });
      });
    });
  }

  await t.test('načítání: výběr je povinný, po načtení prázdného přehledu chyba zmizí', async () => {
    await withEdition({}, async ({ slug, stamp }) => {
      await withPage(slug, async (page) => {
        let finishLoading;
        page.rooms = () => new Promise((resolve) => { finishLoading = () => resolve(new Response('{"houses":[]}', { status: 200 })); });
        participantAccState.status = 'loading';
        const reopened = initParticipantForm();
        while (!finishLoading) await new Promise((resolve) => { setTimeout(resolve, 5); });
        page.fill(`acc457.${stamp}@test.local`);
        await page.submit();
        assertBedRequired(page);
        finishLoading();
        await reopened;
        assert.equal(page.el('err-accommodation_bed').textContent, '');
        await page.submit();
        assert.equal(page.responses[0]?.status, 200);
      });
    });
  });
});

test('#457 přehled, který se po kolizi lůžka vyprázdní, zahodí dřívější výběr', async () => {
  await withEdition({ catalog: [HOTEL] }, async ({ slug, stamp, post, archiveHouses, rows }) => {
    await withPage(slug, async (page) => {
      selectBed('Hotel Test', 'Pokoj 1 / Lůžko 1', 500, 0, 'Pokoj 1');
      page.fill(`acc457.${stamp}@test.local`);
      const taken = await post({ accommodation: 'Ano', accommodation_house: 'Hotel Test', accommodation_bed: 'Pokoj 1 / Lůžko 1' });
      assert.equal(taken.status, 200, JSON.stringify(taken.body));
      page.rooms = async () => new Response('{"houses":[]}', { status: 200 });
      await page.submit();
      assert.equal(page.responses[0].status, 409);
      assert.equal(participantAccState.selectedBed, null);
      assert.equal(page.el('f_accommodation_house').value, '');
      assert.equal(page.el('f_accommodation_bed').value, '');
      assert.equal(page.el('f_accommodation').checked, false);
      assert.match(page.el('livePriceBreakdownRoot').innerHTML, /Ubytování[^<]*<\/span>\s*<span class="lg-price-row-val">0 Kč/);
      await archiveHouses();
      await page.submit();
      assert.equal(page.responses[1]?.status, 200);
      assertStoredWithoutAccommodation(rows()[1]);
    });
  });
});

test('#457 server: povinná pole ubytování se nevyžadují jen v ročníku bez objektů', async (t) => {
  const empty = { accommodation: 'Ne', accommodation_house: '', accommodation_bed: '' };
  await t.test('bez objektů prázdný výběr projde', async () => {
    await withEdition({ fieldsConfig: REQUIRED_PICKER }, async ({ post, rows }) => {
      const res = await post(empty);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assertStoredWithoutAccommodation(rows()[0]);
    });
  });
  await t.test('bez objektů se dřív vybraný objekt tiše nezahodí', async () => {
    await withEdition({}, async ({ post, rows }) => {
      const res = await post({ accommodation: 'Ano', accommodation_house: 'Hotel Test', accommodation_bed: 'Pokoj 1 / Lůžko 1' });
      assert.equal(res.status, 409);
      assert.match(res.body.errors.accommodation_bed, /už není v nabídce/);
      assert.equal(rows().length, 0);
    });
  });
  await t.test('s objektem jsou povinná dál', async () => {
    await withEdition({ catalog: [HOTEL], fieldsConfig: REQUIRED_PICKER }, async ({ post }) => {
      const res = await post(empty);
      assert.equal(res.status, 400);
      assert.deepEqual(Object.keys(res.body.errors).sort(), [...PICKER_FIELDS].sort());
    });
  });
});

test('#457 vypnutá nebo pravidlem skrytá pole ubytování v ročníku bez objektů neblokují', async (t) => {
  const off = Object.fromEntries(PICKER_FIELDS.map((k) => [k, { enabled: false }]));
  const hideRule = [{ id: 'hide-acc', name: 'Skrýt ubytování', enabled: true, when: { field: 'first_name', op: 'not_empty' }, then: [{ action: 'hide', fields: PICKER_FIELDS }] }];
  for (const [label, edition] of [['vypnutá', { fieldsConfig: off }], ['skrytá pravidlem', { fieldsConfig: REQUIRED_PICKER, rules: hideRule }]]) {
    await t.test(label, async () => {
      await withEdition(edition, async ({ slug, stamp, rows }) => {
        await withPage(slug, async (page) => {
          // The picker's wrapper and an empty field list are all the rules need to hide the section.
          const section = makeElement('accommodationSection');
          page.el('accommodationPickerRoot').closest = (sel) => (sel === '.field-item' || section.classList.contains(sel.split('.').pop()) ? section : null);
          page.form.querySelectorAll = () => [];
          page.form.querySelector = () => null;
          page.fill(`acc457.${stamp}@test.local`);
          updateConditionalFields(getWizardState().formMeta);
          assert.equal(section.classList.contains('lg-rule-hidden'), true, 'the accommodation section is hidden');
          await page.submit();
          assert.equal(page.responses[0]?.status, 200, JSON.stringify(page.responses));
          assertStoredWithoutAccommodation(rows()[0]);
        });
      });
    });
  }
});
