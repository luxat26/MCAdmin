import test from 'node:test';
import assert from 'node:assert/strict';
import { db, tx, createForm, deleteForm, updateForm, getForm, getRegistration, insertRegistration } from '../src/db.js';
import { saveFormRules } from '../src/db/repos/form-rules.repo.js';
import { validateRegistration, normalizeFormInput } from '../src/validate.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

let ipCounter = 0;
/** Sends a raw public registration body (no implicit slug). */
function post(body) {
  ipCounter += 1;
  return fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.35.1.${ipCounter}` },
    body: JSON.stringify({ gdpr_consent: true, first_name: 'Test', last_name: 'Registrace', ...body }),
  });
}

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

function adminApi(cookie, method, url, body) {
  return fetch(`${BASE}${url}`, {
    method,
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify(body),
  });
}

/** Runs `fn` with a temporary edition and always removes it with its registrations. */
async function withEdition({ fieldsConfig = {}, rules = [] }, fn) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const slug = `reg-351-${stamp}`;
  const formId = createForm({ slug, title: `Registrace ${stamp}`, fieldsConfig });
  try {
    if (rules.length) tx(() => saveFormRules(formId, rules));
    const email = (n) => `reg351.${n}.${stamp}@test.local`;
    const register = (n, data = {}) => post({ slug: getForm(formId).slug, email: email(n), ...data });
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE form_id = ?').get(formId).n;
    await fn({ formId, slug, stamp, email, register, count });
  } finally {
    deleteForm(formId);
  }
}

async function registered(resPromise) {
  const res = await resPromise;
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return { ...body, row: getRegistration(body.internalId) };
}

test('#351 interní a finanční pole z veřejného formuláře se nepřijmou', async (t) => {
  await t.test('podvržený stav platby, VS a cena se neuloží, cena odpovídá běžné registraci', async () => {
    await withEdition({}, async ({ register }) => {
      const plain = await registered(register('plain'));
      const forged = await registered(register('forged', {
        payment_status: 'Zaplaceno', variable_symbol: '999', total_price: '1', internal_note: 'x', nfc_uid: 'MC-351',
      }));
      assert.equal(forged.row.payment_status, '');
      assert.equal(forged.row.variable_symbol, '');
      assert.equal(forged.row.internal_note, '');
      assert.equal(forged.row.nfc_uid, '');
      assert.equal(forged.row.total_price, plain.row.total_price);
      assert.equal(forged.totalPrice, plain.totalPrice);
      assert.ok(plain.totalPrice > 1);
    });
  });

  await t.test('podvržená interní hodnota nespustí pravidlo se slevou ani pravidlo nenastaví stav platby', async () => {
    await withEdition({
      rules: [
        { when: { field: 'payment_status', op: 'eq', value: 'Zaplaceno' }, then: [{ action: 'discount', amount: 500 }] },
        { when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'set', field: 'payment_status', value: 'Zaplaceno', lock: true }] },
      ],
    }, async ({ register }) => {
      const plain = await registered(register('plain'));
      const forged = await registered(register('forged', { payment_status: 'Zaplaceno' }));
      assert.equal(forged.totalPrice, plain.totalPrice);
      assert.equal((await registered(register('rule', { gender: 'Muž' }))).row.payment_status, '');
    });
  });

  await t.test('interní pole označené jako povinné registraci neblokuje', async () => {
    await withEdition({ fieldsConfig: { total_price: { required: true }, payment_status: { required: true }, variable_symbol: { required: true } } }, async ({ register }) => {
      const { row } = await registered(register('ok', { total_price: '1100' }));
      assert.equal(row.payment_status, '');
      assert.ok(Number(row.total_price) > 1);
    });
  });
});

test('#351 stejný e-mail projde v ročníku jen jednou', async (t) => {
  await t.test('souběžné požadavky: jeden projde, ostatní dostanou chybu u e-mailu', async () => {
    await withEdition({}, async ({ register, count }) => {
      const results = await Promise.all([1, 2, 3, 4].map(() => register('dup')));
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 400, 400, 400]);
      const failed = await results.find((r) => r.status === 400).json();
      assert.match(failed.errors.email, /už je zaregistrovaný/);
      assert.equal(count(), 1);
    });
  });

  await t.test('starší záznam s velkými písmeny a mezerami se pozná, jiný ročník ne', async () => {
    await withEdition({}, async ({ formId, email, register, count }) => {
      insertRegistration({ first_name: 'Starý', last_name: 'Záznam', email: ` ${email('old').toUpperCase()} ` }, { formId });
      const res = await register('old');
      assert.equal(res.status, 400);
      assert.ok((await res.json()).errors.email);
      assert.equal(count(), 1);
      await withEdition({}, async (other) => {
        await registered(other.register('x', { email: email('old') }));
      });
    });
  });
});

test('#351 povinné zaškrtávátko', async (t) => {
  const fieldsConfig = { photo_consent: { required: true } };

  await t.test('nezaškrtnuté vrátí 400 s chybou u pole, zaškrtnuté projde ve všech dosavadních tvarech', async () => {
    await withEdition({ fieldsConfig }, async ({ register, count }) => {
      for (const value of [false, '', 'Ne', '0', undefined]) {
        const res = await register('no', { photo_consent: value });
        assert.equal(res.status, 400, `hodnota ${value}`);
        assert.equal((await res.json()).errors.photo_consent, 'Povinné pole.');
      }
      assert.equal(count(), 0);
      for (const [i, value] of [true, 'true', 'Ano', 'yes', '1'].entries()) {
        const { row } = await registered(register(`yes${i}`, { photo_consent: value }));
        assert.equal(row.photo_consent, 'Ano');
      }
    });
  });

  await t.test('nepovinné, vypnuté ani pravidlem skryté zaškrtávátko registraci neblokuje', async () => {
    const hide = [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['photo_consent'] }] }];
    await withEdition({}, async ({ register }) => {
      assert.equal((await registered(register('optional'))).row.photo_consent, 'Ne');
    });
    for (const off of [{ enabled: false, required: true }, { deleted: true, required: true }]) {
      await withEdition({ fieldsConfig: { photo_consent: off } }, async ({ register }) => {
        await registered(register('off'));
      });
    }
    await withEdition({ fieldsConfig, rules: hide }, async ({ register }) => {
      await registered(register('hidden', { gender: 'Muž' }));
      assert.equal((await register('shown', { gender: 'Žena' })).status, 400);
    });
  });

  await t.test('povinný zájem o ubytování neblokuje, když pravidlo skrylo výběr lůžka', async () => {
    await withEdition({
      fieldsConfig: { accommodation: { required: true } },
      rules: [{ when: { field: 'gender', op: 'eq', value: 'Muž' }, then: [{ action: 'hide', fields: ['accommodation_house', 'accommodation_bed'] }] }],
    }, async ({ register }) => {
      const { row } = await registered(register('hidden', { gender: 'Muž', accommodation: 'Ne' }));
      assert.equal(row.accommodation, 'Ne');
      assert.equal((await register('shown', { gender: 'Žena', accommodation: 'Ne' })).status, 400);
      const invalid = await register('invalid', { gender: 'Muž', accommodation: 'možná' });
      assert.equal(invalid.status, 400, 'neplatná hodnota se nezahodí');
      assert.match((await invalid.json()).errors.accommodation, /Očekávám/);
    });
  });

  await t.test('admin může starou registraci bez souhlasu dál upravit i souhlas odvolat', async () => {
    await withEdition({ fieldsConfig }, async ({ formId, email }) => {
      const id = insertRegistration({ first_name: 'Starý', last_name: 'Záznam', email: email('adm'), photo_consent: 'Ne' }, { formId });
      const admin = await devLogin('superadmin@test.local');
      const full = await adminApi(admin, 'PATCH', `/api/admin/registrations/${id}`, { data: { first_name: 'Nový', photo_consent: 'Ne' } });
      assert.equal(full.status, 200);
      assert.equal(getRegistration(id).first_name, 'Nový');
      assert.equal((await adminApi(admin, 'PATCH', `/api/admin/registrations/${id}`, { field: 'photo_consent', value: 'Ano' })).status, 200);
      assert.equal((await adminApi(admin, 'PATCH', `/api/admin/registrations/${id}`, { field: 'photo_consent', value: 'Ne' })).status, 200);
      const created = await adminApi(admin, 'POST', '/api/admin/registrations', { formId, data: { first_name: 'Ruční', last_name: 'Zápis', email: email('adm2') } });
      assert.equal(created.status, 200);
    });
  });
});

test('#351 cílový ročník registrace', async (t) => {
  const formOneCount = () => db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE form_id = 1').get().n;

  await t.test('neexistující slug nebo form_id vrátí 404 a nic nezapíše', async () => {
    const before = formOneCount();
    const targets = [{ slug: 'mc-neexistuje' }, { form_id: 99999999 }, { formId: '99999999' }, { form_id: 'abc' }, { slug: 'mc-neexistuje', form_id: 99999999 }];
    for (const [i, target] of targets.entries()) {
      const res = await post({ ...target, email: `reg351.unknown.${i}.${Date.now()}@test.local` });
      if (res.status === 200) tx(() => db.prepare("DELETE FROM registrations WHERE email LIKE 'reg351.unknown.%'").run());
      assert.equal(res.status, 404, JSON.stringify(target));
      assert.equal((await res.json()).error, 'Cílový formulář neexistuje.');
    }
    assert.equal(formOneCount(), before);
  });

  await t.test('bez určení ročníku zůstává výchozí formulář #1', async () => {
    try {
      for (const [i, target] of [{}, { slug: '', form_id: '' }, { slug: null, form_id: null }].entries()) {
        const body = await registered(post({ ...target, email: `reg351.default.${i}.${Date.now()}@test.local` }));
        assert.equal(body.formId, 1);
      }
    } finally {
      tx(() => db.prepare("DELETE FROM registrations WHERE email LIKE 'reg351.default.%'").run());
    }
  });

  await t.test('otevřená stránka přežije přejmenování adresy ročníku, uzavřený ročník vrací 403', async () => {
    await withEdition({}, async ({ formId, slug, email }) => {
      updateForm(formId, { slug: `${slug}-novy` });
      const body = await registered(post({ slug, form_id: formId, email: email('renamed') }));
      assert.equal(body.formId, formId);
      updateForm(formId, { isActive: false });
      assert.equal((await post({ slug: `${slug}-novy`, form_id: formId, email: email('closed') })).status, 403);
    });
  });
});

test('#351 pravidla a slevy vycházejí ze stejných hodnot', async (t) => {
  const on = { enabled: true };

  await t.test('first_time „yes“ / true / „1“ / „Ano“ spustí skrytí i slevu shodně', async () => {
    await withEdition({
      fieldsConfig: { first_time: on, promoter_name: { required: true } },
      rules: [{ when: { field: 'first_time', op: 'eq', value: 'Ano' }, then: [{ action: 'hide', fields: ['promoter_name'] }, { action: 'discount', amount: 100 }] }],
    }, async ({ register }) => {
      const base = await registered(register('base', { first_time: 'Ne', promoter_name: 'Někdo' }));
      assert.equal(base.row.promoter_name, 'Někdo');
      for (const [i, value] of ['yes', true, '1', 'Ano'].entries()) {
        const r = await registered(register(`yes${i}`, { first_time: value, promoter_name: 'Někdo' }));
        assert.equal(r.row.promoter_name, '', `hodnota ${value}`);
        assert.equal(r.totalPrice, base.totalPrice - 100, `hodnota ${value}`);
      }
      const missing = await register('missing', { first_time: 'Ne' });
      assert.equal(missing.status, 400);
      assert.ok((await missing.json()).errors.promoter_name);
    });
  });

  // Stránka vyhodnocuje pravidla nad tím, co člověk napsal; server ukládá až přeformátovanou hodnotu.
  const typedCases = [
    { field: 'zip', typed: '71000', stored: '710 00' },
    { field: 'phone', typed: '777123456', stored: '+420 777 123 456' },
  ];
  for (const { field, typed, stored } of typedCases) {
    const editionFor = (value) => ({
      fieldsConfig: { [field]: on, promoter_name: { required: true } },
      rules: [{ when: { field, op: 'eq', value }, then: [{ action: 'hide', fields: ['promoter_name'] }, { action: 'discount', amount: 100 }] }],
    });

    await t.test(`${field}: pravidlo na zapsaný tvar skryje povinnou otázku a dá slevu`, async () => {
      await withEdition(editionFor(typed), async ({ register }) => {
        const base = await registered(register('base', { promoter_name: 'Někdo' }));
        const hit = await registered(register('hit', { [field]: typed }));
        assert.equal(hit.row[field], stored);
        assert.equal(hit.row.promoter_name, '');
        assert.equal(hit.totalPrice, base.totalPrice - 100);
        const other = await register('other', { [field]: stored });
        assert.equal(other.status, 400, 'jinak zapsaná hodnota otázku na stránce neskryje');
        assert.ok((await other.json()).errors.promoter_name);
      });
    });

    await t.test(`${field}: pravidlo na uložený tvar nesmaže odpověď, kterou stránka ukázala`, async () => {
      await withEdition(editionFor(stored), async ({ register }) => {
        const base = await registered(register('base', { promoter_name: 'Někdo' }));
        const shown = await registered(register('shown', { [field]: typed, promoter_name: 'Někdo' }));
        assert.equal(shown.row[field], stored);
        assert.equal(shown.row.promoter_name, 'Někdo');
        assert.equal(shown.totalPrice, base.totalPrice);
        const hit = await registered(register('hit', { [field]: stored }));
        assert.equal(hit.row.promoter_name, '');
        assert.equal(hit.totalPrice, base.totalPrice - 100);
      });
    });
  }

  await t.test('hodnota vypnutého pole nespustí skrytí ani slevu', async () => {
    await withEdition({
      fieldsConfig: { first_time: { enabled: false }, diet: { required: true } },
      rules: [
        { when: { field: 'first_time', op: 'eq', value: 'Ano' }, then: [{ action: 'hide', fields: ['diet'] }, { action: 'discount', amount: 100 }] },
        { when: { field: 'first_time', op: 'eq', value: 'Ne' }, then: [{ action: 'discount', amount: 50 }] },
      ],
    }, async ({ register }) => {
      const res = await register('forged', { first_time: 'Ano' });
      assert.equal(res.status, 400);
      assert.ok((await res.json()).errors.diet);
      const plain = await registered(register('plain', { diet: 'Bez omezení' }));
      const forged = await registered(register('forged', { diet: 'Bez omezení', first_time: 'Ano' }));
      assert.equal(forged.totalPrice, plain.totalPrice);
      assert.equal(forged.row.first_time, 'Ne');
    });
  });

  await t.test('zamčené vyplnění, řetězení na slevu a sourozenec fungují dál', async () => {
    await withEdition({
      fieldsConfig: { sibling_discount: on, sibling_first_name: on, sibling_last_name: on },
      rules: [
        { when: { field: 'gender', op: 'eq', value: 'Žena' }, then: [{ action: 'set', field: 'ticket_type', value: 'Student', lock: true }] },
        { when: { field: 'ticket_type', op: 'eq', value: 'Student' }, then: [{ action: 'discount', amount: 70 }] },
        { when: { field: 'sibling_discount', op: 'eq', value: 'Ano' }, then: [{ action: 'discount', amount: 30 }] },
      ],
    }, async ({ register }) => {
      const first = await registered(register('a', { first_name: 'Anna', last_name: 'Vzorová', sibling_first_name: 'X' }));
      assert.equal(first.row.sibling_discount, 'Ne');
      assert.equal(first.row.sibling_first_name, '');
      const second = await registered(register('b', { gender: 'žena', ticket_type: 'VIP', sibling_discount: 'yes', sibling_first_name: 'Anna', sibling_last_name: 'Vzorová' }));
      assert.equal(second.row.ticket_type, 'Student');
      assert.equal(second.row.sibling_first_name, 'Anna');
      assert.equal(second.totalPrice, first.totalPrice - 100);
    });
  });
});

test('#351 L0: povinné zaškrtávátko se vynucuje jen na vyžádání, vstup se znormalizuje', () => {
  const cfg = { photo_consent: { required: true }, first_time: { enabled: true }, is_student: { enabled: false } };
  const base = { first_name: 'A', last_name: 'B', email: 'a@test.local' };
  assert.equal(validateRegistration(base, cfg).ok, true, 'admin a ostatní volající beze změny');
  const strict = validateRegistration(base, cfg, { enforceRequiredBools: true });
  assert.deepEqual(Object.keys(strict.errors), ['photo_consent']);
  assert.equal(validateRegistration(base, cfg, { enforceRequiredBools: true, hiddenKeys: new Set(['photo_consent']) }).ok, true);

  const input = normalizeFormInput({ ...base, first_time: 'yes', is_student: 'yes', total_price: '1', phone: ' 777123456', evil: 1 }, cfg, { excludeKeys: new Set(['total_price']) });
  assert.equal(input.first_time, 'Ano');
  assert.equal(input.phone, ' 777123456', 'ostatní hodnoty zůstávají tak, jak přišly');
  for (const key of ['is_student', 'total_price', 'evil']) assert.equal(key in input, false, key);
});

test('Limit registrací: 100 pokusů z jedné IP za 10 minut projde, 101. vrátí 429, jiná IP není omezená', async () => {
  const attempt = (ip) => fetch(`${BASE}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ slug: 'neexistujici-rocnik-limit' }),
  });
  for (let i = 1; i <= 100; i++) assert.equal((await attempt('10.35.2.1')).status, 404, `pokus ${i}`);
  const blocked = await attempt('10.35.2.1');
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /Příliš mnoho registrací/);
  assert.equal((await attempt('10.35.2.2')).status, 404);
});
