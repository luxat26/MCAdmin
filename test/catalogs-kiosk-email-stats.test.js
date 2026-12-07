import test from 'node:test';
import assert from 'node:assert/strict';
import {
  db,
  kvGet,
  kvSet,
  getCurrentEditionFormId,
  insertRegistration,
  deleteRegistration,
} from '../src/db.js';
import { FIELDS } from '../src/fields.js';
import {
  requiredCatalogSlugs,
  buildFieldOptionSets,
  resolveWorkshopBlockDetails,
  buildCatalogStatsMeta,
} from '../src/domain/catalog-options.js';
import { KIOSK_PUBLIC_FIELDS } from '../src/db/repos/kiosk.repo.js';
import { compileEmail } from '../src/email.js';
import { compileLiveMessage } from '../src/services/live-mail.service.js';
import { refreshCatalogOptions } from '../src/services/catalog-options.service.js';
import { computeStats } from '../src/stats.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

const SENSITIVE_FIELDS = [
  'email', 'phone', 'parent_phone', 'birth_date', 'street', 'street_number',
  'city', 'zip', 'allergies', 'emergency_name', 'emergency_phone',
  'feedback_note', 'total_price', 'variable_symbol', 'nfc_uid',
];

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
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

// ------------------------------------------------------------ L0 doménové testy ----

test('PR6 domain: termItems s místností/časem, resolveWorkshopBlockDetails (ADR-003) a buildCatalogStatsMeta', async (t) => {
  const wsFields = FIELDS.filter((f) => f.catalogSource);
  assert.ok(requiredCatalogSlugs(wsFields).includes('rooms'), 'requiredCatalogSlugs musí zahrnout rooms');

  const catalogs = {
    blocks: {
      rows: [
        { id: 1, archived: false, data: { code: 'BLOK1', day: 'Pátek', part: 'dopoledne 1. část', time: '09:30–10:30' } },
        { id: 2, archived: false, data: { code: 'BLOK2', day: 'Pátek', part: 'dopoledne 2. část', time: '11:00–12:00' } },
      ],
    },
    lecturers: {
      rows: [
        { id: 10, archived: false, data: { name: 'Jana Polehna' } },
        { id: 11, archived: false, data: { name: 'Petr Novák' } },
      ],
    },
    rooms: {
      rows: [
        { id: 20, archived: false, data: { code: 'S1', name: 'Velký sál', location: '1. patro vlevo' } },
      ],
    },
    workshops: {
      rows: [
        { id: 30, archived: false, aliases: { name: ['Starý příběh'] }, data: { name: 'Síla biblického příběhu', lecturers: [10] } },
        { id: 31, archived: false, aliases: {}, data: { name: 'Tajný workshop', lecturers: [11] } },
      ],
    },
    workshop_terms: {
      rows: [
        { id: 40, archived: false, data: { block: 1, workshop: 30, room: 20, capacity: 40 } },
        { id: 41, archived: false, data: { block: 2, workshop: 31, room: null, capacity: null } },
      ],
    },
    houses: {
      rows: [
        { id: 50, archived: false, data: { name: 'Hotel Alfa' } },
        { id: 51, archived: true, data: { name: 'Archivní chata' } },
        { id: 52, archived: false, data: { name: 'Hotel Alfa' } },
      ],
    },
    diets: {
      rows: [
        { id: 60, archived: false, data: { name: 'Keto' } },
        { id: 61, archived: false, data: { name: 'Bez omezení' } },
      ],
    },
    tshirts: {
      rows: [
        { id: 70, archived: false, data: { size: 'S', color: 'Modré' } },
        { id: 71, archived: false, data: { size: 'M', color: 'Zelené' } },
      ],
    },
  };

  const optionSets = buildFieldOptionSets(FIELDS, catalogs);

  await t.test('termItems obsahuje lecturers, lecturersLabel, room, roomCode, roomLocation, time, block*', () => {
    const item = optionSets.ws_block1[0];
    assert.deepEqual(item.lecturers, ['Jana Polehna']);
    assert.equal(item.lecturersLabel, 'Jana Polehna');
    assert.equal(item.room, 'Velký sál');
    assert.equal(item.roomCode, 'S1');
    assert.equal(item.roomLocation, '1. patro vlevo');
    assert.equal(item.time, '09:30–10:30');
    assert.equal(item.blockCode, 'BLOK1');
    assert.equal(item.blockDay, 'Pátek');
    assert.equal(item.blockPart, 'dopoledne 1. část');
  });

  await t.test('resolveWorkshopBlockDetails při live=true rozpozná hodnotu, alias i legacy tvar a respektuje allowedColumns (ADR-003)', () => {
    const reg = {
      ws_block1: 'Starý příběh',
      ws_block2: 'Tajný workshop - Petr Novák',
      ws_block3: '',
    };
    const res = resolveWorkshopBlockDetails(reg, optionSets, {
      live: true,
      allowedColumns: ['ws_block1', 'ws_block3'],
    });

    assert.equal(res.templateVars.ws_block1_lektor, 'Jana Polehna');
    assert.equal(res.templateVars.ws_block1_lecturer, 'Jana Polehna');
    assert.equal(res.templateVars.ws_block1_mistnost, 'Velký sál');
    assert.equal(res.templateVars.ws_block1_room, 'Velký sál');
    assert.equal(res.templateVars.ws_block1_kde, '1. patro vlevo');
    assert.equal(res.templateVars.ws_block1_location, '1. patro vlevo');
    assert.equal(res.templateVars.ws_block1_cas, '09:30–10:30');
    assert.equal(res.templateVars.ws_block1_time, '09:30–10:30');
    assert.equal(res.templateVars.ws_block1_popisek, 'Síla biblického příběhu – Jana Polehna');
    assert.equal(res.templateVars.ws_block1_label, 'Síla biblického příběhu – Jana Polehna');

    assert.deepEqual(res.kioskBlocks.ws_block1, {
      title: 'Síla biblického příběhu',
      label: 'Síla biblického příběhu – Jana Polehna',
      lecturer: 'Jana Polehna',
      room: 'Velký sál',
      location: '1. patro vlevo',
      time: '09:30–10:30',
      whatToBring: '',
      day: 'Pátek',
      part: 'dopoledne 1. část',
    });

    // Prázdný povolený blok nastaví prázdné templateVars a nepřidá kioskBlocks
    assert.equal(res.templateVars.ws_block3_lektor, '');
    assert.equal(res.templateVars.ws_block3_mistnost, '');
    assert.equal(Object.hasOwn(res.kioskBlocks, 'ws_block3'), false);

    // Nepovolený blok ws_block2 musí být zcela vynechán (ADR-003)
    assert.equal(Object.hasOwn(res.templateVars, 'ws_block2_lektor'), false);
    assert.equal(Object.hasOwn(res.templateVars, 'ws_block2_popisek'), false);
    assert.equal(Object.hasOwn(res.kioskBlocks, 'ws_block2'), false);

    // Fallback přes splitWorkshopLabel při live=true na legacy zápis „Název - Lektor“
    const legacyLive = resolveWorkshopBlockDetails(
      { ws_block1: 'Síla biblického příběhu - Jana Polehna' },
      optionSets,
      { live: true },
    );
    assert.equal(legacyLive.kioskBlocks.ws_block1.room, 'Velký sál');
    assert.equal(legacyLive.kioskBlocks.ws_block1.time, '09:30–10:30');
  });

  await t.test('resolveWorkshopBlockDetails při live=false parsuje přes splitWorkshopLabel bez místnosti a času', () => {
    const res = resolveWorkshopBlockDetails(
      { ws_block1: 'Síla biblického příběhu - Jana Polehna' },
      optionSets,
      { live: false },
    );
    assert.equal(res.templateVars.ws_block1_lektor, 'Jana Polehna');
    assert.equal(res.templateVars.ws_block1_mistnost, '');
    assert.equal(res.templateVars.ws_block1_cas, '');
    assert.equal(res.templateVars.ws_block1_popisek, 'Síla biblického příběhu – Jana Polehna');
    assert.deepEqual(res.kioskBlocks.ws_block1, {
      title: 'Síla biblického příběhu',
      label: 'Síla biblického příběhu – Jana Polehna',
      lecturer: 'Jana Polehna',
      room: '',
      location: '',
      time: '',
      whatToBring: '',
      day: '',
      part: '',
    });
  });

  await t.test('buildCatalogStatsMeta a computeStats s catalogMeta (domy, strava, trička byColor, workshopy a custom)', () => {
    const statsMeta = buildCatalogStatsMeta(optionSets, { houses: catalogs.houses, tshirts: catalogs.tshirts });
    assert.deepEqual(statsMeta.housesOrder, ['Hotel Alfa', 'Archivní chata']);
    assert.deepEqual(statsMeta.dietsOrder, ['Keto', 'Bez omezení']);
    assert.deepEqual(statsMeta.tshirtSizesOrder, ['S', 'M']);
    assert.deepEqual(statsMeta.tshirtColorsOrder, ['Modré', 'Zelené']);

    const ws1 = statsMeta.workshops.ws_block1;
    assert.equal(ws1.aliasToLabel['starý příběh'], 'Síla biblického příběhu – Jana Polehna');
    assert.equal(ws1.aliasToLabel['síla biblického příběhu - jana polehna'], 'Síla biblického příběhu – Jana Polehna');
    assert.equal(ws1.metaByLabel['Síla biblického příběhu – Jana Polehna'].room, 'Velký sál');

    const records = [
      {
        accommodation_house: 'Hotel Alfa',
        diet: 'Keto',
        tshirt_wanted: 'Ano',
        tshirt_size: 'S',
        tshirt_color: 'Modré',
        ws_block1: 'Starý příběh',
        ws_block2: 'Tajný workshop',
      },
      {
        accommodation_house: 'Archivní chata',
        diet: 'Bez omezení',
        tshirt_wanted: 'Ano',
        tshirt_size: 'S',
        tshirt_color: 'Zelené',
        ws_block1: 'Síla biblického příběhu - Jana Polehna',
        ws_block2: '',
      },
    ];

    const allowed = [
      'accommodation_house', 'diet', 'tshirt_wanted', 'tshirt_size', 'tshirt_color',
      'ws_block1', 'ws_block2',
    ];
    const stats = computeStats({
      records,
      allowedColumns: allowed,
      customQuery: { groupBy: 'ws_block1' },
      catalogMeta: statsMeta,
    });

    assert.deepEqual(stats.mc_accommodation.houses.map((h) => h.label), ['Hotel Alfa', 'Archivní chata']);
    assert.deepEqual(stats.mc_catering.diet.map((d) => d.label), ['Keto', 'Bez omezení']);
    assert.deepEqual(stats.mc_merch.colors.map((c) => c.label), ['Modré', 'Zelené']);
    assert.equal(stats.mc_merch.matrix[0].size, 'S');
    assert.equal(stats.mc_merch.matrix[0].green, 1);
    assert.equal(stats.mc_merch.matrix[0].white, 0);
    assert.equal(stats.mc_merch.matrix[0].total, 1 + 1);
    assert.deepEqual(stats.mc_merch.matrix[0].byColor, { Modré: 1, Zelené: 1 });

    assert.equal(stats.mc_workshops.blocks.blok1.length, 1);
    assert.deepEqual(stats.mc_workshops.blocks.blok1[0], {
      label: 'Síla biblického příběhu – Jana Polehna',
      count: 2,
      pct: 100,
      capacity: 40,
      room: 'Velký sál',
      lecturers: ['Jana Polehna'],
      time: '09:30–10:30',
    });

    assert.equal(stats.custom.items.length, 1);
    assert.equal(stats.custom.items[0].label, 'Síla biblického příběhu – Jana Polehna');
    assert.equal(stats.custom.items[0].count, 2);

    // ADR-003: s catalogMeta ale bez oprávnění ke sloupcům nesmí metadata uniknout
    const restrictedStats = computeStats({
      records,
      allowedColumns: ['first_name'],
      customQuery: { groupBy: 'ws_block1' },
      catalogMeta: statsMeta,
    });
    assert.equal(restrictedStats.mc_accommodation, null);
    assert.equal(restrictedStats.mc_workshops, null);
    assert.equal(restrictedStats.mc_merch, null);
    assert.equal(restrictedStats.custom, null);
  });
});

// ------------------------------------------------------------ Service test (compileLiveMessage + ADR-003) ----

test('PR6 service: compileLiveMessage rozbalí ws_block1_* a zablokuje nepovolený ws_block2_* (ADR-003)', () => {
  const prevLive = kvGet('catalogs_live', false);
  try {
    kvSet('catalogs_live', false);
    refreshCatalogOptions();

    const reg = {
      id: 9001,
      seq_id: 9001,
      first_name: 'Eva',
      ws_block1: 'Síla biblického příběhu - Jana Polehna',
      ws_block2: 'Tajný workshop - Tajný Lektor',
    };

    const compiled = compileLiveMessage({
      template: {
        subject: 'Ahoj {{first_name}}: {{ws_block1_popisek}}',
        body: 'Lektor: {{ws_block1_lektor}}, Místnost: {{ws_block1_mistnost}}, Čas: {{ws_block1_cas}} | Tajné: {{ws_block2_lektor}} / {{ws_block2}}',
      },
      registration: reg,
      allowedColumns: ['first_name', 'ws_block1'],
    });

    assert.equal(compiled.subject, 'Ahoj Eva: Síla biblického příběhu – Jana Polehna');
    assert.ok(compiled.body.includes('Lektor: Jana Polehna'));
    assert.equal(compiled.body.includes('Tajný Lektor'), false);
    assert.equal(compiled.body.includes('Tajný workshop'), false);
  } finally {
    kvSet('catalogs_live', prevLive);
    refreshCatalogOptions();
  }
});

// ------------------------------------------------------------ API testy (Kiosk, Stats, 401/403) ----

test('PR6 API: /api/kiosk/lookup a /api/admin/stats s číselníky (catalogs_live true i false)', async (t) => {
  const stamp = Date.now();
  const formId = getCurrentEditionFormId();
  const admin = await devLogin('superadmin@test.local');
  const limited = await devLogin('pepik@test.local');

  let prevLive = false;
  let regId = null;
  let createdRoomId = null;
  let createdHouseId = null;
  let createdDietId = null;
  let createdShirtId = null;
  let origBlockData = null;
  let origTermData = null;
  let editedBlockId = null;
  let editedTermId = null;
  let colorColId = null;
  let origColorOptions = null;

  try {
    prevLive = (await (await api(admin, 'GET', '/api/admin/catalogs/live')).json()).enabled;
    assert.equal(prevLive, false);

    // 401 & 403 pro /api/admin/stats
    await t.test('GET /api/admin/stats vrací 401 bez přihlášení a 403 bez oprávnění canStats', async () => {
      assert.equal((await fetch(`${BASE}/api/admin/stats`)).status, 401);
      assert.equal((await api(limited, 'GET', '/api/admin/stats')).status, 403);
    });

    // Příprava číselníků přes admin API (aby se aktualizovala paměť běžícího serveru)
    const blocksCat = await (await api(admin, 'GET', '/api/admin/catalogs/blocks')).json();
    const workshopsCat = await (await api(admin, 'GET', '/api/admin/catalogs/workshops')).json();
    const termsCat = await (await api(admin, 'GET', '/api/admin/catalogs/workshop_terms')).json();

    const block1 = blocksCat.rows.find((r) => r.data.code === 'BLOK1');
    const term1 = termsCat.rows.find((r) => r.data.block === block1.id);
    const workshop1 = workshopsCat.rows.find((r) => r.id === term1.data.workshop);
    assert.ok(block1 && term1 && workshop1);

    origBlockData = { ...block1.data };
    origTermData = { ...term1.data };
    editedBlockId = block1.id;
    editedTermId = term1.id;

    // Vytvoříme místnost, dům, stravu a nové tričko (nová barva)
    const roomRes = await api(admin, 'POST', '/api/admin/catalogs/rooms/rows', {
      data: { code: `R-${stamp}`, name: `Sál PR6 ${stamp}`, location: 'Přízemí vpravo' },
    });
    assert.equal(roomRes.status, 200);
    createdRoomId = (await roomRes.json()).id;

    assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/blocks/rows/${block1.id}`, {
      data: { time: '10:00–11:15' },
    })).status, 200);

    assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${term1.id}`, {
      data: { room: createdRoomId, capacity: 25 },
    })).status, 200);

    const houseRes = await api(admin, 'POST', '/api/admin/catalogs/houses/rows', {
      data: { name: `Penzion PR6 ${stamp}`, short_name: 'Penzion PR6', price_czk: 1200, price_eur: 48, unlimited: false },
    });
    assert.equal(houseRes.status, 200);
    createdHouseId = (await houseRes.json()).id;

    const dietRes = await api(admin, 'POST', '/api/admin/catalogs/diets/rows', {
      data: { name: `Raw PR6 ${stamp}`, kitchen_note: '' },
    });
    assert.equal(dietRes.status, 200);
    createdDietId = (await dietRes.json()).id;

    const tshirtsCat = await (await api(admin, 'GET', '/api/admin/catalogs/tshirts')).json();
    const colorCol = tshirtsCat.columns.find((c) => c.key === 'color');
    assert.ok(colorCol);
    colorColId = colorCol.id;
    origColorOptions = [...colorCol.options];
    assert.equal((await api(admin, 'PATCH', `/api/admin/catalogs/tshirts/columns/${colorCol.id}`, {
      options: [...origColorOptions, `Modré ${stamp}`],
    })).status, 200);

    const shirtRes = await api(admin, 'POST', '/api/admin/catalogs/tshirts/rows', {
      data: { size: 'L', color: `Modré ${stamp}`, stock: 10 },
    });
    assert.equal(shirtRes.status, 200);
    createdShirtId = (await shirtRes.json()).id;

    // Vložíme registraci se spárovanou NFC visačkou
    const nfcUid = `MC-PR6${String(stamp).slice(-5).toUpperCase()}`;
    regId = insertRegistration({
      first_name: 'Lukáš',
      last_name: 'Kiosk',
      email: `pr6.${stamp}@test.local`,
      phone: '+420 777 888 999',
      allergies: 'Tajná alergie',
      accommodation_house: `Penzion PR6 ${stamp}`,
      diet: `Raw PR6 ${stamp}`,
      tshirt_wanted: 'Ano',
      tshirt_size: 'L',
      tshirt_color: `Modré ${stamp}`,
      ws_block1: workshop1.data.name,
    }, { formId });
    db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(nfcUid, regId);

    await t.test('GET /api/kiosk/lookup při catalogs_live=false NEVRACÍ workshop_details a chrání PII', async () => {
      const res = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(nfcUid)}`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(Object.hasOwn(data.card, 'workshop_details'), false);
      for (const pubKey of KIOSK_PUBLIC_FIELDS) assert.ok(Object.hasOwn(data.card, pubKey));
      for (const sKey of SENSITIVE_FIELDS) assert.equal(Object.hasOwn(data.card, sKey), false);
    });

    await t.test('GET /api/kiosk/lookup při catalogs_live=true VRACÍ workshop_details bez úniku PII', async () => {
      assert.equal((await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: true })).status, 200);

      const res = await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(nfcUid)}`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.ok(data.card.workshop_details?.ws_block1);
      assert.equal(data.card.workshop_details.ws_block1.title, workshop1.data.name);
      assert.equal(data.card.workshop_details.ws_block1.room, `Sál PR6 ${stamp}`);
      assert.equal(data.card.workshop_details.ws_block1.location, 'Přízemí vpravo');
      assert.equal(data.card.workshop_details.ws_block1.time, '10:00–11:15');
      assert.equal(data.card.workshop_details.ws_block1.day, block1.data.day);
      assert.ok(Array.isArray(data.card.event_days));
      assert.equal(typeof data.card.tshirt_picked_up, 'boolean');
      for (const sKey of SENSITIVE_FIELDS) assert.equal(Object.hasOwn(data.card, sKey), false);
    });

    await t.test('GET /api/admin/stats při catalogs_live=true využije číselníky domů, stravy, triček (byColor) i workshopů', async () => {
      const res = await api(admin, 'GET', `/api/admin/stats?formId=${formId}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      const { stats } = body;

      assert.ok(stats.mc_accommodation.houses.some((h) => h.label === `Penzion PR6 ${stamp}` && h.count === 1));
      assert.ok(stats.mc_catering.diet.some((d) => d.label === `Raw PR6 ${stamp}` && d.count === 1));
      assert.ok(stats.mc_merch.colors.some((c) => c.label === `Modré ${stamp}` && c.count === 1));

      const rowL = stats.mc_merch.matrix.find((m) => m.size === 'L');
      assert.ok(rowL?.byColor);
      assert.equal(rowL.byColor[`Modré ${stamp}`], 1);

      const wsRow = stats.mc_workshops.blocks.blok1.find((w) => w.label.startsWith(workshop1.data.name));
      assert.ok(wsRow);
      assert.equal(wsRow.count, 1);
      assert.equal(wsRow.room, `Sál PR6 ${stamp}`);
      assert.equal(wsRow.time, '10:00–11:15');
      assert.equal(wsRow.capacity, 25);
    });

    await t.test('POST /api/admin/email/preview a compileEmail() dosadí ws_block1_* (live, ADR-003 i fallback)', async () => {
      const lecturersCat = await (await api(admin, 'GET', '/api/admin/catalogs/lecturers')).json();
      const lektor = (workshop1.data.lecturers || [])
        .map((id) => lecturersCat.rows.find((r) => r.id === id)?.data?.name)
        .filter(Boolean)
        .join(', ');
      assert.ok(lektor);

      const tpl = {
        subject: '{{ws_block1_popisek}}',
        body: 'L={{ws_block1_lektor}}|M={{ws_block1_mistnost}}|K={{ws_block1_kde}}|C={{ws_block1_cas}}|P={{ws_block1_popisek}}|W={{ws_block1}}',
      };
      const prevRes = await api(admin, 'POST', '/api/admin/email/preview', {
        registrationId: regId,
        customSubject: tpl.subject,
        customBody: tpl.body,
      });
      assert.equal(prevRes.status, 200);
      const { preview } = await prevRes.json();
      assert.equal(preview.subject, `${workshop1.data.name} – ${lektor}`);
      assert.ok(preview.text.includes(`L=${lektor}|M=Sál PR6 ${stamp}|K=Přízemí vpravo|C=10:00–11:15|P=${workshop1.data.name} – ${lektor}`));

      const prevInProc = kvGet('catalogs_live', false);
      try {
        kvSet('catalogs_live', true);
        refreshCatalogOptions();
        const reg = { id: regId, seq_id: regId, first_name: 'Lukáš', ws_block1: workshop1.data.name };
        const liveMail = await compileEmail({ template: tpl, registration: reg, allowedColumns: ['first_name', 'ws_block1'] });
        assert.equal(liveMail.subject, `${workshop1.data.name} – ${lektor}`);
        assert.ok(liveMail.text.includes(`L=${lektor}|M=Sál PR6 ${stamp}|K=Přízemí vpravo|C=10:00–11:15`));

        const hiddenMail = await compileEmail({ template: tpl, registration: reg, allowedColumns: ['first_name'] });
        assert.equal(hiddenMail.subject, '{{ws_block1_popisek}}');
        for (const secret of [lektor, `Sál PR6 ${stamp}`, 'Přízemí vpravo', '10:00–11:15', workshop1.data.name]) {
          assert.equal(hiddenMail.text.includes(secret), false);
        }

        kvSet('catalogs_live', false);
        refreshCatalogOptions();
        const offMail = await compileEmail({
          template: tpl,
          registration: { id: regId, seq_id: regId, ws_block1: `${workshop1.data.name} - Fallback Lektor` },
          allowedColumns: ['ws_block1'],
        });
        assert.ok(offMail.text.includes(`L=Fallback Lektor|M=|K=|C=|P=${workshop1.data.name} – Fallback Lektor`));
        assert.equal(offMail.text.includes(`Sál PR6 ${stamp}`), false);
        assert.equal(offMail.text.includes('10:00–11:15'), false);
      } finally {
        kvSet('catalogs_live', prevInProc);
        refreshCatalogOptions();
      }
    });
  } finally {
    if (regId) {
      try { deleteRegistration(regId); } catch {}
    }
    if (editedTermId && origTermData) {
      try { await api(admin, 'PATCH', `/api/admin/catalogs/workshop_terms/rows/${editedTermId}`, { data: origTermData }); } catch {}
    }
    if (editedBlockId && origBlockData) {
      try { await api(admin, 'PATCH', `/api/admin/catalogs/blocks/rows/${editedBlockId}`, { data: origBlockData }); } catch {}
    }
    if (createdRoomId) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/rooms/rows/${createdRoomId}`); } catch {}
    }
    if (createdHouseId) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/houses/rows/${createdHouseId}`); } catch {}
    }
    if (createdDietId) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/diets/rows/${createdDietId}`); } catch {}
    }
    if (createdShirtId) {
      try { await api(admin, 'DELETE', `/api/admin/catalogs/tshirts/rows/${createdShirtId}`); } catch {}
    }
    if (colorColId && origColorOptions) {
      try { await api(admin, 'PATCH', `/api/admin/catalogs/tshirts/columns/${colorColId}`, { options: origColorOptions }); } catch {}
    }
    try { await api(admin, 'PUT', '/api/admin/catalogs/live', { enabled: prevLive }); } catch {}
  }
});
