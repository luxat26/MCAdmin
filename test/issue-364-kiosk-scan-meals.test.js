import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration } from '../src/db.js';
import { parseMealEntitlements } from '../src/domain/kiosk-meals.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

test('Issue #364: parseMealEntitlements ignoruje negovaná jídla v sobotar_meals', () => {
  assert.deepEqual(parseMealEntitlements({ sobotar_meals: 'Jen večeře, bez oběda' }), {
    known: true,
    byDay: { Sobota: ['V'] }
  });
  assert.deepEqual(parseMealEntitlements({ sobotar_meals: 'Only dinner, without lunch' }), {
    known: true,
    byDay: { Sobota: ['V'] }
  });

  const onlyNegated = parseMealEntitlements({ sobotar_meals: 'Bez oběda' });
  assert.equal(onlyNegated.known, true);
  assert.deepEqual(onlyNegated.byDay, {});
});

test('Issue #364: POST /api/admin/kiosk/scan normalizuje ?uid= z QR URL a GET /links + /meals/summary validují formId', async (t) => {
  const ts = Date.now();
  const formId = Number(db.prepare('SELECT MIN(id) AS id FROM forms').get().id);
  let regId = null;

  try {
    const uid = `MC-${ts.toString(16).slice(-8).toUpperCase().padStart(8, 'A')}`;
    const created = insertRegistration(
      {
        form_id: formId,
        first_name: 'QR',
        last_name: 'Skener',
        email: `qr.scan.${ts}@test.local`,
        gdpr: 'Ano'
      },
      'Test'
    );
    regId = Number(created?.id ?? created);
    db.prepare("UPDATE registrations SET nfc_uid = ?, checked_in_at = '' WHERE id = ?").run(uid, regId);

    const loginRes = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin@test.local' })
    });
    assert.equal(loginRes.status, 200);
    const superCookie = loginRes.headers.get('set-cookie');

    await t.test('POST /api/admin/kiosk/scan s QR URL ?uid=... najde a odbaví účastníka', async () => {
      const scanRes = await fetch(`${BASE}/api/admin/kiosk/scan`, {
        method: 'POST',
        headers: {
          Cookie: superCookie,
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ uid: `https://example.test/kiosk?uid=${uid}` })
      });
      assert.equal(scanRes.status, 200);
      const data = await scanRes.json();
      assert.equal(data.ok, true);
      assert.equal(data.alreadyCheckedIn, false);
      assert.equal(data.participant?.nfc_uid, uid);
      assert.ok(String(data.participant?.checked_in_at || '').length > 0);
    });

    await t.test('GET /api/admin/kiosk/links a /meals/summary vrací 400 pro neplatné formId, 404 pro neznámé a 200 bez formId', async () => {
      for (const bad of ['abc', '0', '-1', '%20']) {
        const resLinks = await fetch(`${BASE}/api/admin/kiosk/links?formId=${bad}`, {
          headers: { Cookie: superCookie }
        });
        assert.equal(resLinks.status, 400, `/kiosk/links?formId=${bad} musí vrátit 400`);
        assert.ok((await resLinks.json()).error);

        const resSummary = await fetch(`${BASE}/api/admin/kiosk/meals/summary?formId=${bad}`, {
          headers: { Cookie: superCookie }
        });
        assert.equal(resSummary.status, 400, `/kiosk/meals/summary?formId=${bad} musí vrátit 400`);
        assert.ok((await resSummary.json()).error);
      }

      const resLinks404 = await fetch(`${BASE}/api/admin/kiosk/links?formId=999999`, {
        headers: { Cookie: superCookie }
      });
      assert.equal(resLinks404.status, 404);
      assert.ok((await resLinks404.json()).error);

      const resSummary404 = await fetch(`${BASE}/api/admin/kiosk/meals/summary?formId=999999`, {
        headers: { Cookie: superCookie }
      });
      assert.equal(resSummary404.status, 404);
      assert.ok((await resSummary404.json()).error);

      const resLinksDefault = await fetch(`${BASE}/api/admin/kiosk/links`, {
        headers: { Cookie: superCookie }
      });
      assert.equal(resLinksDefault.status, 200);
      const defaultData = await resLinksDefault.json();
      assert.equal(defaultData.ok, true);
      assert.ok(Number.isInteger(defaultData.formId) && defaultData.formId > 0);
    });
  } finally {
    if (regId) {
      try { deleteRegistration(regId, 'Test'); } catch {}
    }
  }
});
