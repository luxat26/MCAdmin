import test from 'node:test';
import assert from 'node:assert/strict';
import { db, insertRegistration, deleteRegistration, kvGet } from '../src/db.js';
import { normalizeKioskLinks } from '../src/domain/kiosk-links.js';
import { renderKioskLinksHtml } from '../public/js/kiosk-links.js';
import { escapeHtml } from '../public/js/kiosk.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

test('normalizeKioskLinks: povolí jen http(s), ořízne a doplní ikonu, hlídá limity', () => {
  assert.deepEqual(normalizeKioskLinks([{ label: ' Registrovna ', url: ' https://example.org/reg ', icon: '' }]), [
    { label: 'Registrovna', icon: '🔗', url: 'https://example.org/reg' }
  ]);
  assert.equal(normalizeKioskLinks([{ label: 'R', url: 'https://a.cz', icon: '👨‍👩‍👧 navíc' }])[0].icon, '👨‍👩‍👧');
  assert.throws(() => normalizeKioskLinks([{ label: 'X', url: 'javascript:alert(1)' }]), /https:\/\//);
  assert.throws(() => normalizeKioskLinks([{ label: 'X', url: 'example.org' }]), /https:\/\//);
  assert.throws(() => normalizeKioskLinks([{ label: '', url: 'https://a.cz' }]), /název/);
  assert.throws(() => normalizeKioskLinks('nic'), /seznam/);
  assert.throws(() => normalizeKioskLinks(Array.from({ length: 13 }, () => ({ label: 'A', url: 'https://a.cz' }))), /nejvýš 12/);
});

test('renderKioskLinksHtml: escapuje text, vynechá nebezpečné adresy, prázdný seznam = nic', () => {
  assert.equal(renderKioskLinksHtml([], escapeHtml), '');
  assert.equal(renderKioskLinksHtml(undefined, escapeHtml), '');
  const html = renderKioskLinksHtml([
    { label: '<b>Linkstream</b>', icon: '🎧', url: 'https://example.org/?a=1&b="2"' },
    { label: 'Zlý', url: 'javascript:alert(1)' }
  ], escapeHtml);
  assert.match(html, /&lt;b&gt;Linkstream&lt;\/b&gt;/);
  assert.match(html, /href="https:\/\/example\.org\/\?a=1&amp;b=&quot;2&quot;"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /javascript:/);
});

test('Rychlé odkazy kiosku: API po ročnících, práva canEditKiosk a zobrazení na kartě', async () => {
  const ts = Date.now();
  const formId = Number(db.prepare('SELECT MIN(id) AS id FROM forms').get().id);
  const kvKey = `kiosk_links:${formId}`;
  const prevKv = db.prepare('SELECT value FROM kv WHERE key = ?').get(kvKey);
  let regId = null;
  let readOnlyStaffId = null;

  try {
    const created = insertRegistration({ form_id: formId, first_name: 'Odkaz', last_name: 'Tester', email: `links.${ts}@test.local`, gdpr: 'Ano' }, 'Test');
    regId = Number(created?.id ?? created);
    const uid = `MC-L${ts.toString(16).slice(-7).toUpperCase()}`;
    db.prepare('UPDATE registrations SET nfc_uid = ? WHERE id = ?').run(uid, regId);

    readOnlyStaffId = Number(db.prepare(`
      INSERT INTO users (email, name, role, status, is_test, columns, access_admin, access_kiosk, can_edit_kiosk, can_edit, created_at)
      VALUES (?, 'Kiosk jen čtení', 'admin', 'active', 1, '["first_name","last_name"]', 0, 1, 0, 0, datetime('now'))
    `).run(`links.ro.${ts}@test.local`).lastInsertRowid);

    const loginAs = async (payload) => {
      const r = await fetch(`${BASE}/auth/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie');
    };
    const superCookie = await loginAs({ email: 'superadmin@test.local' });
    const roCookie = await loginAs({ userId: readOnlyStaffId });
    const put = (cookie, body) => fetch(`${BASE}/api/admin/kiosk/links`, {
      method: 'PUT',
      headers: { Cookie: cookie, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const links = [
      { icon: '📝', label: 'Registrovna', url: 'https://example.org/registrovna' },
      { icon: '🎧', label: 'Linkstream – překlady', url: 'https://example.org/live' }
    ];

    // Bez canEditKiosk nelze ukládat, číst ano
    assert.equal((await put(roCookie, { formId, links })).status, 403);
    assert.equal((await fetch(`${BASE}/api/admin/kiosk/links?formId=${formId}`, { headers: { Cookie: roCookie } })).status, 200);

    // Neplatná adresa -> 400 a nic se neuloží
    const bad = await put(superCookie, { formId, links: [{ label: 'X', url: 'javascript:alert(1)' }] });
    assert.equal(bad.status, 400);

    const ok = await put(superCookie, { formId, links });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).links.length, 2);
    assert.deepEqual(kvGet(kvKey), links);
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'kiosk_links_update' AND field = ?").get(kvKey));

    const got = await (await fetch(`${BASE}/api/admin/kiosk/links?formId=${formId}`, { headers: { Cookie: superCookie } })).json();
    assert.deepEqual(got.links.map((l) => l.label), ['Registrovna', 'Linkstream – překlady']);

    // Neexistující ročník -> 404
    assert.equal((await put(superCookie, { formId: 999999, links })).status, 404);

    // Veřejná karta nese odkazy svého ročníku v uloženém pořadí
    const lookup = await (await fetch(`${BASE}/api/kiosk/lookup?uid=${encodeURIComponent(uid)}`)).json();
    assert.deepEqual(lookup.card.quick_links.map((l) => l.url), links.map((l) => l.url));
  } finally {
    if (prevKv) db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(kvKey, prevKv.value);
    else db.prepare('DELETE FROM kv WHERE key = ?').run(kvKey);
    if (regId) deleteRegistration(regId, 'Test');
    if (readOnlyStaffId) db.prepare('DELETE FROM users WHERE id = ?').run(readOnlyStaffId);
  }
});
