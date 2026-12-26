// #441: Fuzzing ochrana — JSON tělo null/[], neplatný JSON, %ZZ v :param a objekty { toString: 1 } nesmí vracet HTTP 500.
import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function login(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function rawJson(method, path, rawBody, cookie = '') {
  const headers = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'fetch',
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const res = await fetch(`${BASE}${path}`, { method, headers, body: rawBody });
  const text = await res.text();
  return { status: res.status, text };
}

test('#441: ne-objektová JSON těla, %ZZ a { toString: 1 } vrací 400 (nikoli 500)', async (t) => {
  const superCookie = await login('superadmin@test.local');

  await t.test('JSON tělo null vrací 400 na všech 8 endpointech z AC (+ payments/1/assign)', async () => {
    const cases = [
      ['POST', '/api/register', ''],
      ['POST', '/api/client-error', ''],
      ['PUT', '/api/lecturer-portal/session', ''],
      ['PATCH', '/api/admin/registrations/1', superCookie],
      ['POST', '/api/admin/catalogs', superCookie],
      ['POST', '/api/admin/payments/assign', superCookie],
      ['POST', '/api/admin/payments/1/assign', superCookie],
      ['POST', '/api/admin/views', superCookie],
      ['POST', '/api/admin/forms', superCookie],
    ];
    for (const [method, path, cookie] of cases) {
      const res = await rawJson(method, path, 'null', cookie);
      assert.equal(res.status, 400, `${method} ${path} s tělem null vrátil ${res.status}: ${res.text}`);
    }
  });

  await t.test('JSON pole [] vrací 400 na klíčových endpointech', async () => {
    const cases = [
      ['POST', '/api/register', ''],
      ['POST', '/api/client-error', ''],
      ['PUT', '/api/lecturer-portal/session', ''],
      ['PATCH', '/api/admin/registrations/1', superCookie],
      ['POST', '/api/admin/forms', superCookie],
    ];
    for (const [method, path, cookie] of cases) {
      const res = await rawJson(method, path, '[]', cookie);
      assert.equal(res.status, 400, `${method} ${path} s tělem [] vrátil ${res.status}: ${res.text}`);
    }
  });

  await t.test('poškozený JSON {broken vrací 400', async () => {
    const res = await rawJson('POST', '/api/admin/email/preview', '{broken', superCookie);
    assert.equal(res.status, 400, `vrátil ${res.status}: ${res.text}`);
  });

  await t.test('neplatné percent-kódování %ZZ v :param vrací 400', async () => {
    const r1 = await fetch(`${BASE}/api/forms/%ZZ`);
    assert.equal(r1.status, 400, `GET /api/forms/%ZZ vrátil ${r1.status}`);

    const r2 = await rawJson('POST', '/api/admin/kiosk/modes/bad%ZZ/scan', '{}', superCookie);
    assert.equal(r2.status, 400, `POST /api/admin/kiosk/modes/bad%ZZ/scan vrátil ${r2.status}: ${r2.text}`);
  });

  await t.test('objekty { toString: 1 } místo řetězců vrací 400 (nikoli 500)', async () => {
    const cases = [
      ['POST', '/api/lecturer-portal/lookup', '{"email":{"toString":1}}', ''],
      ['POST', '/api/lecturer-portal/submit', '{"email":{"toString":1}}', ''],
      ['POST', '/api/lecturer-portal/attachments', '{"ownerSlug":{"toString":1}}', ''],
      ['POST', '/api/register', '{"slug":{"toString":1}}', ''],
      ['POST', '/api/register', '{"first_name":{"toString":1},"gdpr_consent":true}', ''],
      ['POST', '/api/client-error', '{"message":{"toString":1}}', ''],
      ['POST', '/api/kiosk/live-mail/read', '{"uid":{"toString":1}}', ''],
    ];
    for (const [method, path, payload, cookie] of cases) {
      const res = await rawJson(method, path, payload, cookie);
      assert.equal(res.status, 400, `${method} ${path} (${payload}) vrátil ${res.status}: ${res.text}`);
    }
  });

  await t.test('validní prázdný admin POST (/api/admin/payments/recheck) dál projde', async () => {
    const rEmpty = await fetch(`${BASE}/api/admin/payments/recheck`, {
      method: 'POST',
      headers: { Cookie: superCookie, 'X-Requested-With': 'fetch' },
    });
    assert.equal(rEmpty.status, 200, `prázdné tělo bez Content-Type vrátilo ${rEmpty.status}`);

    const rObj = await rawJson('POST', '/api/admin/payments/recheck', '{}', superCookie);
    assert.equal(rObj.status, 200, `prázdný JSON objekt vrátil ${rObj.status}: ${rObj.text}`);
  });
});
