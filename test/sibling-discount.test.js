import test from 'node:test';
import assert from 'node:assert/strict';
import { db, createForm, deleteForm, deleteRegistration } from '../src/db.js';
import { checkSiblingReference, siblingWarning } from '../src/domain/sibling-discount.js';
import { resolveRules, withBuiltInRules } from '../src/domain/form-rules.js';
import { validateRegistration } from '../src/validate.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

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
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.200.0.${ipCounter}` },
    body: JSON.stringify({ slug, gdpr_consent: true, ...data }),
  });
}

test('#200 L0: ověření sourozence a upozornění pro admin', () => {
  const rows = [{ id: 1, first_name: 'Anna', last_name: 'Nováková' }];
  assert.deepEqual(checkSiblingReference({ sibling_discount: 'Ne' }, rows), {});
  assert.deepEqual(checkSiblingReference({ sibling_discount: 'Ano', sibling_first_name: ' anna ', sibling_last_name: 'NOVAKOVA' }, rows), {}, 'bez diakritiky a velikosti písmen');
  const missing = checkSiblingReference({ sibling_discount: 'Ano', sibling_first_name: '', sibling_last_name: '' }, rows);
  assert.ok(missing.sibling_first_name && missing.sibling_last_name);
  assert.match(checkSiblingReference({ sibling_discount: 'Ano', sibling_first_name: 'Eva', sibling_last_name: 'Nováková' }, rows).sibling_last_name, /nenašli/);

  const me = { id: 5, sibling_discount: 'Ano', sibling_first_name: 'Anna', sibling_last_name: 'Nováková', last_name: 'Novák' };
  assert.match(siblingWarning(me, rows), /Jiné příjmení/);
  assert.doesNotMatch(siblingWarning(me, rows), /Anna/, 'bez práva na jména obecný text (ADR-003)');
  assert.match(siblingWarning(me, rows, { showNames: true }), /Anna Nováková/);
  assert.doesNotMatch(siblingWarning(me, []), /Anna/);
  assert.match(checkSiblingReference({ sibling_discount: 'Ano' }, rows, { namesEnabled: false }).sibling_discount, /nelze uplatnit/);
  assert.equal(siblingWarning({ ...me, last_name: 'Nováková' }, rows), '');
  assert.match(siblingWarning(me, []), /už v tomto ročníku není/);
  assert.match(siblingWarning({ ...me, id: 1 }, rows), /už v tomto ročníku není/, 'registrace se nemůže odkázat sama na sebe');
  assert.equal(siblingWarning({ ...me, sibling_discount: 'Ne' }, []), '');

  const hidden = resolveRules(withBuiltInRules([], { sibling_discount: 'Ne' }), { sibling_discount: 'Ne', sibling_first_name: 'X' }).hiddenFields;
  assert.ok(hidden.has('sibling_first_name') && hidden.has('sibling_last_name'));
  const shown = { tshirt_wanted: 'Ano', participant_group: 'sobota', sibling_discount: 'Ano', accommodation_house: '', accommodation_bed: '' };
  assert.equal(resolveRules(withBuiltInRules([], shown), shown).hiddenFields.size, 0);
});

test('#200 pole sourozenecké slevy jsou ve výchozím stavu vypnutá', () => {
  const { data } = validateRegistration({ sibling_discount: 'Ano', sibling_first_name: 'Anna' }, {});
  assert.equal(data.sibling_discount, 'Ne');
  assert.equal(data.sibling_first_name, '');
});

test('#200 API: registrace se sourozeneckou slevou a upozornění v adminu', async (t) => {
  const stamp = Date.now();
  const slug = `sibling-${stamp}`;
  const on = { enabled: true };
  const formId = createForm({
    slug,
    title: `Sourozenci ${stamp}`,
    fieldsConfig: { sibling_discount: on, sibling_first_name: on, sibling_last_name: on },
  });
  const otherSlug = `sibling-other-${stamp}`;
  const otherFormId = createForm({ slug: otherSlug, title: `Jiný ročník ${stamp}`, fieldsConfig: {} });
  const admin = await devLogin('superadmin@test.local');
  const email = (n) => `sibling.${n}.${stamp}@test.local`;
  const ids = {};

  try {
    const rulesRes = await api(admin, 'PUT', `/api/admin/forms/${formId}/rules`, {
      rules: [{ id: 'sourozenec', when: { field: 'sibling_discount', op: 'eq', value: 'Ano' }, then: [{ action: 'discount', label: 'Sourozenec', amount: 100 }] }],
    });
    assert.equal(rulesRes.status, 200);

    await t.test('pole jsou ve veřejném formuláři zapnutá jen tam, kde je organizátor zapnul', async () => {
      const on = await (await fetch(`${BASE}/api/forms/${slug}`)).json();
      assert.ok(on.fields.some((f) => f.key === 'sibling_discount'));
      const off = await (await fetch(`${BASE}/api/forms/${otherSlug}`)).json();
      assert.ok(!off.fields.some((f) => f.key === 'sibling_discount'));
    });

    await t.test('první sourozenec bez slevy, neexistující sourozenec → chyba u pole', async () => {
      const first = await register(slug, { email: email('a'), first_name: 'Anna', last_name: 'Nováková' });
      assert.equal(first.status, 200);
      ids.anna = (await first.json()).internalId;

      const bad = await register(slug, { email: email('x'), first_name: 'Petr', last_name: 'Novák', sibling_discount: true, sibling_first_name: 'Eva', sibling_last_name: 'Nováková' });
      assert.equal(bad.status, 409);
      const body = await bad.json();
      assert.match(body.errors.sibling_last_name, /nenašli/);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE email = ?').get(email('x')).n, 0);
    });

    await t.test('sourozenec z jiného ročníku se nepočítá', async () => {
      const res = await register(otherSlug, { email: email('o'), first_name: 'Olga', last_name: 'Malá' });
      assert.equal(res.status, 200);
      ids.olga = (await res.json()).internalId;
      const bad = await register(slug, { email: email('o2'), first_name: 'Ota', last_name: 'Malý', sibling_discount: true, sibling_first_name: 'Olga', sibling_last_name: 'Malá' });
      assert.equal(bad.status, 409);
    });

    await t.test('platný sourozenec → sleva v ceně, více sourozenců na jednoho bez limitu', async () => {
      const base = await (await register(slug, { email: email('base'), first_name: 'Bez', last_name: 'Slevy' })).json();
      ids.base = base.internalId;
      const r1 = await register(slug, { email: email('b'), first_name: 'Petr', last_name: 'Novák', sibling_discount: true, sibling_first_name: 'anna', sibling_last_name: 'novakova' });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      ids.petr = b1.internalId;
      assert.equal(b1.totalPrice, base.totalPrice - 100);
      const r2 = await register(slug, { email: email('c'), first_name: 'Jana', last_name: 'Nováková', sibling_discount: 'Ano', sibling_first_name: 'Anna', sibling_last_name: 'Nováková' });
      assert.equal(r2.status, 200);
      ids.jana = (await r2.json()).internalId;
      const row = db.prepare('SELECT sibling_discount, sibling_first_name, sibling_last_name FROM registrations WHERE id = ?').get(ids.jana);
      assert.deepEqual({ ...row }, { sibling_discount: 'Ano', sibling_first_name: 'Anna', sibling_last_name: 'Nováková' });
    });

    await t.test('jméno sourozence se bez zaškrtnutí neuloží', async () => {
      const res = await register(slug, { email: email('d'), first_name: 'Dan', last_name: 'Dvořák', sibling_first_name: 'Anna', sibling_last_name: 'Nováková' });
      assert.equal(res.status, 200);
      ids.dan = (await res.json()).internalId;
      const row = db.prepare('SELECT sibling_discount, sibling_first_name FROM registrations WHERE id = ?').get(ids.dan);
      assert.equal(row.sibling_discount, 'Ne');
      assert.equal(row.sibling_first_name, '');
    });

    const warnings = async () => {
      const res = await api(admin, 'GET', `/api/admin/registrations?formId=${formId}&columns=first_name,sibling_discount&pageSize=all`);
      assert.equal(res.status, 200);
      const { rows } = await res.json();
      return Object.fromEntries(rows.map((r) => [r.id, r.sibling_warning || '']));
    };

    await t.test('admin: jiné příjmení → upozornění, stejné příjmení bez upozornění', async () => {
      const w = await warnings();
      assert.match(w[ids.petr], /Jiné příjmení/);
      assert.equal(w[ids.jana], '');
      assert.equal(w[ids.anna], '');
    });

    await t.test('admin: smazaný sourozenec → sleva zůstává, upozornění', async () => {
      deleteRegistration(ids.anna);
      const w = await warnings();
      assert.match(w[ids.jana], /už v tomto ročníku není/);
      assert.equal(db.prepare('SELECT sibling_discount FROM registrations WHERE id = ?').get(ids.jana).sibling_discount, 'Ano');
    });
  } finally {
    for (const id of Object.values(ids)) {
      try { deleteRegistration(id); } catch {}
    }
    try { deleteForm(formId); } catch {}
    try { deleteForm(otherFormId); } catch {}
  }
});
