import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, deleteRegistration, getRegistration } from '../src/db.js';
import { checkRoomAudience, roomAudience, audienceAllowsGender } from '../src/domain/room-audience.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { ACCOMMODATION_CONFIG, FIELDS } from '../src/fields.js';
import { admin as pageAdmin, withEdition } from './helpers/participant-page.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const SOBOTA = 'Přijedu jen na sobotu';
const CELY = 'Jsem účastník MC (přijedu na celou dobu)';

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
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
}

let ipCounter = 0;
function register(slug, data) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.121.0.${ipCounter}` },
    body: JSON.stringify({ slug, gdpr_consent: true, first_name: 'Test', last_name: 'Pravidla', ...data }),
  });
}

test('room-audience: určení pokoje z číselníku i z odznaku statické konfigurace', () => {
  assert.equal(roomAudience({ audience: 'Jen muži' }), 'Jen muži');
  assert.equal(roomAudience({ badge: 'POUZE ŽENY' }), 'Jen ženy');
  assert.equal(roomAudience({ badge: 'KLID' }), 'Kdokoli');
  assert.equal(audienceAllowsGender('Jen ženy', 'Žena'), true);
  assert.equal(audienceAllowsGender('Jen ženy', 'Muž'), false);
  assert.equal(audienceAllowsGender('Jen ženy', ''), false);
  assert.equal(audienceAllowsGender('Rodiny', 'Muž'), true);
  assert.equal(checkRoomAudience(ACCOMMODATION_CONFIG, 'Sbory - ženy', 'Ostrava-Zábřeh / Lůžko 1', 'Muž').ok, false);
  assert.equal(checkRoomAudience(ACCOMMODATION_CONFIG, 'Sbory - ženy', 'Ostrava-Zábřeh / Lůžko 1', 'Žena').ok, true);
  assert.equal(checkRoomAudience(ACCOMMODATION_CONFIG, 'Sbory', 'Dětmarovice / Lůžko 1', 'Žena').ok, true, 'Rodiny bez omezení');
  assert.equal(checkRoomAudience(ACCOMMODATION_CONFIG, 'Vlastní ubytování', 'Vlastní ubytování', '').ok, true);
});

test('#121 API: pravidla formuláře – uložení, veřejné čtení a vynucení při registraci', async (t) => {
  const stamp = Date.now();
  const slug = `rules-${stamp}`;
  const formId = createForm({ slug, title: `Pravidla ${stamp}`, fieldsConfig: { diet: { required: true } } });
  const admin = await devLogin('superadmin@test.local');
  const email = (n) => `rules.${n}.${stamp}@test.local`;
  const rules = [
    {
      id: 'sobotar',
      when: { field: 'participant_group', op: 'eq', value: SOBOTA },
      then: [
        { action: 'hide', fields: ['diet'] },
        { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true },
      ],
    },
    { id: 'vypnute', enabled: false, when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['phone'] }] },
  ];

  try {
    await t.test('PUT /rules: bez přihlášení 401, bez práva 403, nesmysl 400 česky', async () => {
      assert.equal((await fetch(`${BASE}/api/admin/forms/${formId}/rules`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })).status, 401);
      const viewerEmail = `rules-viewer-${stamp}@test.local`;
      db.prepare(`INSERT INTO users (email, name, role, status, columns, is_test, created_at)
        VALUES (?, 'Bez práv', 'admin', 'active', '[]', 1, datetime('now'))`).run(viewerEmail);
      const viewer = await devLogin(viewerEmail);
      assert.equal((await api(viewer, 'PUT', `/api/admin/forms/${formId}/rules`, { rules })).status, 403);
      const bad = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, { rules: [{ when: { field: 'neexistuje', op: 'eq', value: 'x' }, then: [{ action: 'hide', fields: ['diet'] }] }] });
      assert.equal(bad.status, 400);
      assert.match((await bad.json()).error, /neexistuje/);
    });

    await t.test('PUT /rules uloží znormalizovaná pravidla a zapíše audit', async () => {
      const res = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, { rules });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.rules.length, 2);
      assert.equal(body.rules[0].then[1].lock, true);
      const entry = db.prepare("SELECT * FROM audit_log WHERE action = 'form_rules_update' ORDER BY id DESC LIMIT 1").get();
      assert.match(entry.note, new RegExp(`#${formId}`));
    });

    await t.test('GET /api/forms/:slug: účastník vidí jen zapnutá pravidla, organizátor všechna', async () => {
      const pub = await (await fetch(`${BASE}/api/forms/${slug}`)).json();
      assert.deepEqual(pub.rules.map((r) => r.id), ['sobotar']);
      const org = await (await api(admin, 'GET', `/api/forms/${slug}`)).json();
      assert.deepEqual(org.rules.map((r) => r.id), ['sobotar', 'vypnute']);
    });

    await t.test('prohlížeč dostane stejné jádro pravidel jako server (/js/shared/form-rules.js)', async () => {
      const res = await fetch(`${BASE}/js/shared/form-rules.js`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /javascript/);
      assert.match(await res.text(), /export function resolveRules/);
    });

    await t.test('registrace: skryté povinné pole není povinné a ukládá se prázdné, zamčené vyplnění vynutí server', async () => {
      const full = await register(slug, { email: email('full'), participant_group: CELY });
      assert.equal(full.status, 400, 'bez pravidla je strava povinná');
      assert.ok((await full.json()).errors.diet);

      const res = await register(slug, { email: email('sob'), participant_group: SOBOTA, diet: 'Bez omezení', ticket_type: 'VIP' });
      assert.equal(res.status, 200);
      const { internalId } = await res.json();
      const row = db.prepare('SELECT diet, ticket_type FROM registrations WHERE id = ?').get(internalId);
      assert.equal(row.diet, '', 'skryté pole se neuloží');
      assert.equal(row.ticket_type, 'Sobotár', 'podvržené VIP přepíše zamčené pravidlo');
    });

    await t.test('registrace: muž nesmí na lůžko v pokoji „POUZE ŽENY“, žena ano', async () => {
      const base = { participant_group: CELY, diet: 'Bez omezení', accommodation: 'Ano', accommodation_house: 'Sbory - ženy', accommodation_bed: 'Ostrava-Zábřeh / Lůžko 1' };
      const man = await register(slug, { ...base, email: email('man'), gender: 'Muž' });
      assert.equal(man.status, 400);
      assert.match((await man.json()).errors.accommodation_bed, /jen pro ženy/);
      const woman = await register(slug, { ...base, email: email('woman'), gender: 'Žena' });
      assert.equal(woman.status, 200);
    });

    await t.test('admin úprava záznamu pravidla obchází (může dát muže do ženského pokoje)', async () => {
      const res = await api(admin, 'POST', '/api/admin/registrations', {
        formId,
        data: { first_name: 'Admin', last_name: 'Vyjimka', email: email('adm'), gender: 'Muž', diet: 'Bez omezení', accommodation_house: 'Sbory - ženy', accommodation_bed: 'Ostrava-Zábřeh / Lůžko 2' },
      });
      assert.equal(res.status, 200);
    });
  } finally {
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(formId);
    db.prepare('DELETE FROM users WHERE email = ?').run(`rules-viewer-${stamp}@test.local`);
    deleteForm(formId);
  }
});

test('#121 API: pravidlové slevy (discount) – validace v PUT /rules a bezpečný výpočet v POST /api/register', async (t) => {
  const stamp = Date.now();
  const slug = `rules-disc-${stamp}`;
  const formId = createForm({
    slug,
    title: `Slevy ${stamp}`,
    fieldsConfig: { referral: { enabled: false } },
  });
  const admin = await devLogin('superadmin@test.local');
  const email = (n) => `rules.disc.${n}.${stamp}@test.local`;
  const createdIds = [];

  try {
    await t.test('PUT /rules uloží pravidlo s all/any + discount a odmítne neplatnou slevu 400 česky', async () => {
      const badBoth = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, {
        rules: [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'discount', amount: 100, percent: 10 }] }],
      });
      assert.equal(badBoth.status, 400);
      assert.match((await badBoth.json()).error, /buď v Kč, nebo v %/);

      const badDecimal = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, {
        rules: [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'discount', amount: 50.5 }] }],
      });
      assert.equal(badDecimal.status, 400);
      assert.match((await badDecimal.json()).error, /celé kladné číslo/);

      const validRules = [
        {
          id: 'lock-sobotar',
          when: { field: 'participant_group', op: 'eq', value: SOBOTA },
          then: [{ action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true }],
        },
        {
          id: 'chain-sobotar-discount',
          when: { all: [{ field: 'ticket_type', op: 'eq', value: 'Sobotár' }, { any: [{ field: 'gender', op: 'eq', value: 'Žena' }, { field: 'city', op: 'eq', value: 'Ostrava' }] }] },
          then: [{ action: 'discount', amount: 100, label: 'Sobotářská' }],
        },
        {
          id: 'percent-discount',
          when: { field: 'tshirt_wanted', op: 'eq', value: 'Ano' },
          then: [{ action: 'discount', percent: 20, label: 'Tričko akce' }],
        },
        {
          id: 'disabled-discount',
          enabled: false,
          when: { field: 'gender', op: 'eq', value: 'Muž' },
          then: [{ action: 'discount', amount: 500, label: 'Vypnutá' }],
        },
        {
          id: 'disabled-field-discount',
          when: { field: 'referral', op: 'not_empty' },
          then: [{ action: 'discount', amount: 300, label: 'Podvrh' }],
        },
        {
          id: 'clamp-zero',
          when: { field: 'feedback_note', op: 'eq', value: 'zdarma' },
          then: [{ action: 'discount', amount: 99999, label: 'Strop' }],
        },
      ];
      const okRes = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, { rules: validRules });
      assert.equal(okRes.status, 200);
      const saved = await okRes.json();
      assert.equal(saved.rules.length, 6);
    });

    await t.test('POST /api/register uplatní slevu v Kč i %, řetězení set -> discount a ignoruje podvrženou total_price', async () => {
      // Standard (1100) + tričko (350) = 1450 -> -20% (290) = 1160
      // Podvržené referral='Web' (pole je disabled v fieldsConfig) a vypnuté pravidlo pro Muž se neuplatní
      const r1 = await register(slug, {
        email: email('std'),
        participant_group: CELY,
        ticket_type: 'Standard',
        gender: 'Muž',
        tshirt_wanted: 'Ano',
        referral: 'Web',
        total_price: '1',
      });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      createdIds.push(b1.internalId);
      assert.equal(b1.totalPrice, 1160);
      assert.equal(getRegistration(b1.internalId)?.total_price, '1160');

      // Řetězení: participant_group=SOBOTA -> lock ticket_type='Sobotár' (350 Kč) -> all/any s city='Ostrava' -> -100 Kč = 250 Kč
      const r2 = await register(slug, {
        email: email('sob'),
        participant_group: SOBOTA,
        ticket_type: 'VIP',
        gender: 'Muž',
        city: 'Ostrava',
        total_price: '0',
      });
      assert.equal(r2.status, 200);
      const b2 = await r2.json();
      createdIds.push(b2.internalId);
      assert.equal(b2.totalPrice, 250);
      assert.equal(getRegistration(b2.internalId)?.ticket_type, 'Sobotár');
      assert.equal(getRegistration(b2.internalId)?.total_price, '250');

      // Sleva větší než cena neklesne pod 0 Kč
      const r3 = await register(slug, {
        email: email('zero'),
        participant_group: CELY,
        ticket_type: 'Standard',
        feedback_note: 'zdarma',
      });
      assert.equal(r3.status, 200);
      const b3 = await r3.json();
      createdIds.push(b3.internalId);
      assert.equal(b3.totalPrice, 0);
      assert.equal(getRegistration(b3.internalId)?.total_price, '0');
    });
  } finally {
    for (const id of createdIds) {
      deleteRegistration(id);
      db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(id);
    }
    deleteForm(formId);
  }
});

test('#378 API: vypnuté, smazané a interní pole poslané přímo v požadavku nespustí pravidlo ani nezmění cenu', async (t) => {
  const off = { enabled: false };
  const catering = FIELDS.filter((f) => f.group === 'catering').map((f) => f.key);
  const fieldsConfig = {
    city: { required: true }, team_role: off, hall_donation: { enabled: true, deleted: true }, first_time: {},
    total_price: { enabled: true }, payment_status: { enabled: true }, variable_symbol: { enabled: true },
    ...Object.fromEntries(catering.map((k) => [k, off])),
  };
  const customKeys = [];
  await withEdition({}, async (other) => {
    await withEdition({ fieldsConfig }, async ({ formId, post }) => {
      try {
        const addQuestion = async (ownerId) => {
          const res = await pageAdmin('POST', '/api/admin/custom-fields', { label: `Otázka 378 ${customKeys.length} ${Date.now()}`, formId: ownerId });
          const { key } = await res.json();
          assert.ok(key, 'otázka se založila');
          customKeys.push(key);
          return key;
        };
        const foreign = await addQuestion(other.formId); // v tomto ročníku smazaná
        const switchedOff = await addQuestion(formId);
        const cfg = JSON.parse(db.prepare('SELECT fields_config FROM forms WHERE id = ?').get(formId).fields_config);
        db.prepare('UPDATE forms SET fields_config = ? WHERE id = ?').run(JSON.stringify({ ...cfg, [switchedOff]: off }), formId);

        const sent = {
          team_role: 'Core team (-100%)', hall_donation: '200 Kč', first_time: 'Ano', ...Object.fromEntries(catering.map((k) => [k, 'Ano'])),
          total_price: '1', payment_status: 'Zaplaceno', variable_symbol: '378', [foreign]: 'Ano', [switchedOff]: 'Ano',
        };
        // Každé pole zkusí skrýt povinnou otázku, zamknout levnější vstupenku a uplatnit slevu.
        const actions = [
          { action: 'hide', fields: ['city'] },
          { action: 'set', field: 'ticket_type', value: 'Sobotár', lock: true },
          { action: 'discount', amount: 100 },
        ];
        tx(() => saveFormRules(formId, [
          ...Object.keys(sent).map((field) => ({ when: { field, op: 'not_empty' }, then: actions })),
          ...Object.keys(sent).map((field) => ({ when: { field, op: 'contains', value: 'a' }, then: actions })),
        ]));

        const honest = await post({ city: 'Ostrava', ticket_type: 'Standard' });
        assert.equal(honest.status, 200, JSON.stringify(honest.body));
        const each = (keyOf, valueOf) => Object.fromEntries(Object.entries(sent).map(([k, v]) => [keyOf(k), valueOf(v)]));
        const same = (x) => x;
        const shapes = {
          'text': each(same, same),
          'velká písmena v hodnotě': each(same, (v) => v.toUpperCase()),
          'velká písmena v klíči': each((k) => k.toUpperCase(), same),
          'pole hodnot': each(same, (v) => [v]),
          'objekt': each(same, (v) => ({ value: v })),
          'true': each(same, () => true),
        };
        for (const [label, extra] of Object.entries(shapes)) {
          await t.test(label, async () => {
            const missing = await post({ ...extra, ticket_type: 'Standard' });
            assert.deepEqual([missing.status, Object.keys(missing.body.errors || {})], [400, ['city']]);
            const res = await post({ ...extra, city: 'Ostrava', ticket_type: 'Standard' });
            assert.equal(res.status, 200, JSON.stringify(res.body));
            assert.deepEqual([res.body.totalPrice, res.row.ticket_type], [honest.body.totalPrice, 'Standard']);
            for (const key of Object.keys(sent)) assert.equal(res.row[key], honest.row[key], key);
          });
        }
      } finally {
        for (const key of customKeys) {
          for (const id of db.prepare('SELECT id FROM forms').all().map((f) => f.id)) {
            await (await pageAdmin('DELETE', `/api/admin/custom-fields/${key}?formId=${id}`)).text();
          }
        }
      }
    });
  });
});
