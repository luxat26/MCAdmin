// ADR-003 (#344): omezený správce se o skrytém sloupci nedozví nic z hledání, filtrů, řazení ani ze statistik.
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, insertRegistration, deleteRegistration, getRegistration } from '../src/db.js';
import { COLUMN_KEYS } from '../src/fields.js';
import { hasForbiddenFilter } from '../src/domain/view-permissions.js';
import { computeStats } from '../src/stats.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const run = `skryte${Date.now()}`;
const PEOPLE = [
  {
    first_name: 'Žofie', last_name: 'Řeháková', email: `alice.${run}@test.local`, phone: '+420 601 234 567', city: 'Kocourkov',
    gender: 'Žena', birth_date: '2000-01-10', ticket_type: 'Student', payment_status: 'Zaplaceno', total_price: '1700',
    hall_donation: '500 Kč', sponsor_support: 'Ano, 1-2 lidem', team_role: 'Baseman (-100%)', allergies: 'Orechy',
    diet: 'Bezlepková', meals: 'Pátek (S, O, V), Sobota (S, O, V)', tshirt_wanted: 'Ano', tshirt_size: 'L', tshirt_color: 'Bílé',
    accommodation_house: 'Hotel Rada', accommodation_bed: 'Pokoj 01 / Lůžko 1', volunteer_areas: 'Úklid', small_group_pref: 'Ne',
    ws_block3: 'Téma X', stay_afternoon_saturday: 'Ano',
  },
  {
    first_name: 'Karel', last_name: 'Alfa', email: `karel.${run}@test.local`, phone: '+420 700 000 000', city: 'Brno',
    gender: 'Muž', birth_date: '1980-01-10', ticket_type: 'Standard', payment_status: 'Čeká na platbu', total_price: '900',
    hall_donation: '0 Kč', sponsor_support: 'Ne', diet: 'Bez omezení', tshirt_wanted: 'Ne', tshirt_size: 'S', tshirt_color: 'Zelené',
    accommodation_house: 'Sbory', accommodation_bed: '', volunteer_areas: '', small_group_pref: 'Ne',
    ws_block3: 'Téma X', stay_afternoon_saturday: 'Ne',
  },
];

function addUser(name, columns, flags = {}) {
  const perms = { can_stats: 1, can_export: 1, access_admin: 1, status: 'active', ...flags };
  return Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_stats, can_export, access_admin, is_test, created_at)
    VALUES (?, ?, 'admin', ?, ?, ?, ?, ?, 1, datetime('now'))
  `).run(`${name}.${run}@test.local`, name, perms.status, JSON.stringify(columns), perms.can_stats, perms.can_export, perms.access_admin).lastInsertRowid);
}

async function login(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login ${email}`);
  await res.text();
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

test('ADR-003 (#344): skryté sloupce v hledání, filtrech, exportu a statistikách', async (t) => {
  const userIds = [];
  const regIds = [];
  let formId = null;
  try {
    formId = createForm({ title: `Skryté sloupce ${run}`, slug: run, sheetTab: run });
    for (const p of PEOPLE) regIds.push(insertRegistration(p, { formId }));
    const [alice, karel] = regIds;

    const as = async (name, columns, flags) => {
      userIds.push(addUser(name, columns, flags));
      const cookie = await login(`${name}.${run}@test.local`);
      return async (path, params = {}) => {
        const qs = new URLSearchParams({ formId: String(formId), ...params });
        const res = await fetch(`${BASE}/api/admin${path}?${qs}`, { headers: { Cookie: cookie } });
        const text = await res.text();
        return { status: res.status, body: text.startsWith('{') ? JSON.parse(text) : text };
      };
    };
    const superCookie = await login('superadmin@test.local');
    const asSuper = async (path, params = {}) => (await fetch(
      `${BASE}/api/admin${path}?${new URLSearchParams({ formId: String(formId), ...params })}`, { headers: { Cookie: superCookie } })).json();
    const idsOf = async (get, params) => (await get('/registrations', params)).body.rows.map((r) => r.id);
    const statsOf = async (get, params) => (await get('/stats', params)).body.stats;

    const ticket = await as('ticket', ['ticket_type', 'payment_status']);
    const surname = await as('surname', ['last_name']);
    const full = await as('full', COLUMN_KEYS);

    await t.test('q nenajde nic přes skrytý sloupec (ani bez diakritiky, části jména a sloupce mimo pětici)', async () => {
      const hidden = [PEOPLE[0].email, 'alice', '601 234', 'kocourkov', 'zofie', 'Řeháková', 'rehakova', 'orechy', '1700', '2000-01-10'];
      for (const q of hidden) {
        assert.ok((await asSuper('/registrations', { q })).total >= 1, `superadmin najde „${q}“`);
        const { body } = await ticket('/registrations', { q });
        assert.deepEqual([body.total, body.rows], [0, []], q);
        const csv = await ticket('/export', { q, format: 'csv' });
        assert.equal(csv.body.trim().split('\n').length, 1, `export jen se záhlavím: ${q}`);
      }
      assert.deepEqual(await idsOf(ticket, { q: 'student' }), [alice]);
      assert.equal((await statsOf(ticket, { groupBy: 'ticket_type', search: 'student' })).custom.totalFiltered, 1);
    });

    await t.test('q celým jménem vyžaduje právo na obě části jména', async () => {
      assert.deepEqual(await idsOf(surname, { q: 'rehakova' }), [alice]);
      assert.deepEqual(await idsOf(surname, { q: 'zofie rehakova' }), []);
      assert.deepEqual((await asSuper('/registrations', { q: 'zofie rehakova' })).rows.map((r) => r.id), [alice]);
    });

    await t.test('pořadí podle relevance neprozradí shodu ve skrytém sloupci', async () => {
      // Karel má „Alfa“ v příjmení; Alice až po úpravě ve skrytém jméně a viditelném typu vstupenky.
      tx(() => db.prepare("UPDATE registrations SET first_name = 'Alfa', ticket_type = 'Alfa typ' WHERE id = ?").run(alice));
      tx(() => db.prepare("UPDATE registrations SET ticket_type = 'Alfa typ' WHERE id = ?").run(karel));
      tx(() => db.prepare("UPDATE registrations SET last_name = 'Beta' WHERE id = ?").run(alice));
      try {
        assert.deepEqual(await idsOf(ticket, { q: 'alfa' }), [alice, karel]);
        tx(() => db.prepare("UPDATE registrations SET first_name = 'Gama' WHERE id = ?").run(alice));
        assert.deepEqual((await asSuper('/registrations', { q: 'alfa' })).rows.map((r) => r.id), [karel, alice]);
        assert.deepEqual(await idsOf(ticket, { q: 'alfa' }), [alice, karel]);
      } finally {
        tx(() => {
          const set = db.prepare('UPDATE registrations SET first_name = ?, last_name = ?, ticket_type = ? WHERE id = ?');
          PEOPLE.forEach((p, i) => set.run(p.first_name, p.last_name, p.ticket_type, regIds[i]));
        });
      }
    });

    await t.test('aktivní filtr nad skrytým údajem nevrátí nic a export do Sheets odmítne; neaktivní nevadí', async () => {
      for (const filters of [
        { gender: ['Žena'] }, { gender: { values: ['neexistuje'] } }, { birth_date: { rangeMode: 'age', ranges: [{ from: 10, to: 90 }] } },
        { email: { mode: 'not_empty' } }, { ticket_type: ['Student'], city: { text: 'brno' } }, { _email_history: { mode: 'not_sent', values: ['__any__'] } },
        { smazany_sloupec: ['x'] },
      ]) {
        const params = { filters: JSON.stringify(filters) };
        assert.deepEqual(await idsOf(ticket, params), [], params.filters);
        assert.equal((await ticket('/export', { ...params, format: 'csv' })).body.trim().split('\n').length, 1);
      }
      assert.deepEqual(await idsOf(surname, { filters: JSON.stringify({ _payment_color: { values: ['green'] } }) }), []);
      assert.deepEqual(await idsOf(ticket, { filters: JSON.stringify({ gender: [], city: { text: '' }, smazany_sloupec: [] }) }), [alice, karel]);
      assert.deepEqual(await idsOf(ticket, { filters: JSON.stringify({ ticket_type: ['Student'] }) }), [alice]);

      const res = await fetch(`${BASE}/api/admin/export/sheets`, {
        method: 'POST',
        headers: { Cookie: await login(`ticket.${run}@test.local`), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ formId, tabName: run, filters: { gender: ['Žena'] } }),
      });
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /nemáte přístup/);
    });

    await t.test('řazení podle skrytého sloupce se ignoruje a hodnoty sloupců jsou jen povolené', async () => {
      for (const dir of ['asc', 'desc']) {
        assert.deepEqual(await idsOf(ticket, { sort: 'last_name', dir }), await idsOf(ticket, { sort: 'id', dir }));
        assert.deepEqual(await idsOf(ticket, { sort: 'last_name', dir, q: 'student' }), [alice]);
      }
      const { body } = await ticket('/column-values');
      assert.deepEqual(Object.keys(body).sort(), ['_meta', '_payment_color', 'payment_status', 'ticket_type']);
      assert.deepEqual(Object.keys(body._meta).sort(), ['payment_status', 'ticket_type']);
    });

    await t.test('AC: statistiky bez total_price/hall_donation vrátí null a filtry na skryté sloupce ignorují', async () => {
      const plain = await statsOf(ticket, { groupBy: 'ticket_type' });
      assert.equal(plain.custom.totalFiltered, 2);
      for (const params of [{ ageMin: '15', gender: 'Žena' }, { ageMax: '30' }, { gender: 'Muž' }, { city: 'Brno' }, { ageMin: '120' }]) {
        assert.deepEqual(await statsOf(ticket, { groupBy: 'ticket_type', ...params }), plain, JSON.stringify(params));
      }
      const { paymentStatuses, ...rest } = plain.mc_finance;
      assert.equal(paymentStatuses.length, 2);
      assert.deepEqual(rest, {
        totalExpected: null, totalPaid: null, totalPending: null, totalPartial: null,
        hallDonationsTotal: null, hallDonorsCount: null, sponsorsCount: null, teamDiscounts: null,
      });
      assert.equal((await statsOf(ticket, { groupBy: 'gender' })).custom, null);
    });

    await t.test('částka rozdělená podle stavu platby vyžaduje obě práva', async () => {
      const finance = (await statsOf(await as('price', ['total_price', 'hall_donation']))).mc_finance;
      assert.deepEqual(
        [finance.totalExpected, finance.totalPaid, finance.totalPending, finance.totalPartial, finance.paymentStatuses],
        [2600, null, null, null, null]);
      assert.deepEqual([finance.hallDonationsTotal, finance.hallDonorsCount, finance.sponsorsCount], [500, 1, null]);
    });

    await t.test('strava, ubytování, workshopy, trička a dobrovolníci: jen metriky z povolených sloupců', async () => {
      const s = await statsOf(await as('parts', ['diet', 'accommodation_bed', 'ws_block3', 'tshirt_size', 'tshirt_color', 'small_group_pref']));
      assert.deepEqual([s.mc_catering.fullBoardCount, s.mc_catering.weekendMealsCount, s.mc_catering.lunchFriday], [null, null, null]);
      assert.equal(s.mc_catering.diet.length, 2);
      assert.equal(s.mc_accommodation.houses, null);
      assert.ok(s.mc_accommodation.bedCounts.some((b) => b.label === 'Pokoj 01 / Lůžko 1'));
      assert.deepEqual([s.mc_workshops.group, s.mc_workshops.staySaturdayAfternoon], [null, null]);
      assert.deepEqual(Object.keys(s.mc_workshops.blocks), ['blok3']);
      assert.deepEqual([s.mc_merch.wanted, s.mc_merch.wantedCount, s.mc_merch.matrix], [null, null, null]);
      assert.deepEqual(s.mc_merch.sizes.map((i) => [i.label, i.pct]), [['S', 50], ['L', 50]], 'procenta neprozradí počet zájemců');
      assert.deepEqual([s.mc_volunteers.areas, s.mc_volunteers.sponsorSupport], [null, null]);

      const stay = await statsOf(await as('stay', ['stay_afternoon_saturday', 'tshirt_wanted']));
      assert.equal(stay.mc_workshops.staySaturdayAfternoon.length, 2);
      assert.deepEqual([stay.mc_merch.wantedCount, stay.mc_merch.sizes, stay.mc_merch.matrix], [1, null, null]);
    });

    await t.test('#422 statistika lůžek bez práva na objekt nepoužije skrytý objekt', async () => {
      const bedOnly = await statsOf(await as('bed-only', ['accommodation_bed']));
      assert.ok(bedOnly.mc_accommodation.bedCounts.some((b) => b.label === 'Pokoj 01 / Lůžko 1'));
    });

    await t.test('správce se všemi sloupci dostane totéž co superadmin', async () => {
      const strip = ({ rows, ...rest }) => ({ ...rest, rows: rows.map((r) => Object.fromEntries(COLUMN_KEYS.map((k) => [k, r[k]]))) });
      for (const params of [{ q: 'alice' }, { q: 'a', sort: 'city' }, { filters: JSON.stringify({ gender: ['Žena'], total_price: { ranges: [{ from: 1000, to: 2000 }] } }) }]) {
        assert.deepEqual(strip((await full('/registrations', params)).body), strip(await asSuper('/registrations', params)));
      }
      const params = { groupBy: 'city', gender: 'Žena', ageMin: '18' };
      const stats = await statsOf(full, params);
      assert.deepEqual(stats, (await asSuper('/stats', params)).stats);
      assert.deepEqual([stats.custom.totalFiltered, stats.mc_finance.totalPaid, stats.mc_merch.matrix.length], [1, 1700, 1]);
    });

    await t.test('401 bez přihlášení, 403 bez práva i pro neaktivní účet', async () => {
      for (const path of ['/registrations', '/export', '/column-values', '/stats']) {
        const anonymous = await fetch(`${BASE}/api/admin${path}`);
        await anonymous.text();
        assert.equal(anonymous.status, 401, path);
      }
      const noRights = await as('norights', ['email'], { can_stats: 0, can_export: 0 });
      assert.deepEqual([(await noRights('/stats')).status, (await noRights('/export')).status], [403, 403]);
      const noAdmin = await as('noadmin', ['email'], { access_admin: 0 });
      const pending = await as('pending', ['email'], { status: 'pending' });
      for (const path of ['/registrations', '/stats']) {
        assert.equal((await noAdmin(path)).status, 403, path);
        assert.equal((await pending(path)).status, 403, path);
      }
    });
  } finally {
    tx(() => {
      for (const id of regIds) if (getRegistration(id)) deleteRegistration(id);
      for (const id of userIds) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
      }
    });
    if (formId) deleteForm(formId);
  }
});

test('hasForbiddenFilter: rozhoduje jen aktivní filtr nad sloupcem bez práva nebo smazanou otázkou', () => {
  const perms = { columns: ['city'], superadmin: false, canEmail: false };
  assert.equal(hasForbiddenFilter('{"email":{"text":"x"}}', perms), true);
  assert.equal(hasForbiddenFilter({ _payment_color: { values: ['red'] } }, perms), true);
  for (const ok of [null, '{x', [], { city: ['Brno'] }, { email: { text: ' ' } }, { smazany_sloupec: [] }]) {
    assert.equal(hasForbiddenFilter(ok, perms), false);
  }
  assert.equal(hasForbiddenFilter({ email: { text: 'x' } }, { columns: [], superadmin: true }), false);
});

test('computeStats: žádná dvojice práv neprozradí změnu skrytého sloupce', () => {
  const keys = [...new Set(PEOPLE.flatMap(Object.keys))];
  const customQuery = { ageMin: 18, gender: 'žena', city: 'kocourkov' };
  for (const a of keys) {
    for (const b of keys) {
      const allowedColumns = [a, b];
      const scrubbed = PEOPLE.map((r) => Object.fromEntries(allowedColumns.map((k) => [k, r[k]])));
      const args = { allowedColumns, customQuery: { ...customQuery, groupBy: a } };
      const real = computeStats({ ...args, records: PEOPLE });
      assert.deepEqual(real, computeStats({ ...args, records: scrubbed }), `${a} + ${b}`);
    }
  }
});
