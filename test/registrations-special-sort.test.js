import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  db,
  createForm,
  deleteForm,
  insertRegistration,
  updateRegistrationField,
} from '../src/db.js';
import { recordEmailCampaign, deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { recordLiveMailCampaign, deleteLiveMailCampaign } from '../src/db/repos/live-mail.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie, 'Session cookie must be returned');
  return cookie;
}

test('API & RBAC: řazení sloupců internal_note, _email_history a _live_mail_history (Ticket #12)', async (t) => {
  const ts = Date.now();
  const formId = createForm({
    title: `Sort Test ${ts}`,
    slug: `sort-test-${ts}`,
    sheetTab: `SortTest${String(ts).slice(-6)}`,
  });

  const restrictedEmail = `restricted-sort-${ts}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_email, can_live_mail, access_admin, is_test, created_at)
    VALUES (?, 'Restricted Sort Tester', 'admin', 'active', '["first_name","last_name"]', 0, 0, 1, 1, datetime('now'))
  `).run(restrictedEmail);

  const emailCampaignIds = [];
  const liveCampaignIds = [];

  const r1 = insertRegistration({ first_name: 'Anna', last_name: 'První', email: `r1-${ts}@example.com` }, { formId });
  const r2 = insertRegistration({ first_name: 'Břetislav', last_name: 'Druhý', email: `r2-${ts}@example.com` }, { formId });
  const r3 = insertRegistration({ first_name: 'Cyril', last_name: 'Třetí', email: `r3-${ts}@example.com` }, { formId });
  const r4 = insertRegistration({ first_name: 'Dana', last_name: 'Čtvrtá', email: `r4-${ts}@example.com` }, { formId });

  updateRegistrationField(r1, 'internal_note', 'židle navíc');
  updateRegistrationField(r2, 'internal_note', '');
  updateRegistrationField(r3, 'internal_note', 'Alergie lepek');
  updateRegistrationField(r4, 'internal_note', 'Čeká odvoz');

  // E-mail counts: R3=2 (latest 06-03), R2=2 (latest 06-01 12:00), R1=1 (06-01 10:00), R4=0
  emailCampaignIds.push(recordEmailCampaign({
    templateKey: 'custom',
    subject: 'Sort mail 1',
    actor: 'test',
    simulated: true,
    items: [
      { registrationId: r1, recipientEmail: `r1-${ts}@example.com`, status: 'sent', sentAt: '2026-06-01 10:00:00' },
      { registrationId: r2, recipientEmail: `r2-${ts}@example.com`, status: 'sent', sentAt: '2026-06-01 11:00:00' },
      { registrationId: r3, recipientEmail: `r3-${ts}@example.com`, status: 'sent', sentAt: '2026-06-01 09:00:00' },
    ],
  }).campaignId);
  emailCampaignIds.push(recordEmailCampaign({
    templateKey: 'custom',
    subject: 'Sort mail 2',
    actor: 'test',
    simulated: true,
    items: [
      { registrationId: r2, recipientEmail: `r2-${ts}@example.com`, status: 'sent', sentAt: '2026-06-01 12:00:00' },
      { registrationId: r3, recipientEmail: `r3-${ts}@example.com`, status: 'sent', sentAt: '2026-06-03 15:00:00' },
    ],
  }).campaignId);

  // Live Mail counts: R4=2 (latest 06-04), R1=2 (latest 06-02), R3=1 (06-01 08:00), R2=0
  liveCampaignIds.push(recordLiveMailCampaign({
    templateKey: 'general_info',
    subject: 'Live 1',
    body: 'Zpráva 1',
    actor: 'test',
    items: [
      { registrationId: r1, recipientName: 'Anna', status: 'sent', sentAt: '2026-06-01 09:00:00' },
      { registrationId: r3, recipientName: 'Cyril', status: 'sent', sentAt: '2026-06-01 08:00:00' },
      { registrationId: r4, recipientName: 'Dana', status: 'sent', sentAt: '2026-06-01 10:00:00' },
    ],
  }).campaignId);
  liveCampaignIds.push(recordLiveMailCampaign({
    templateKey: 'general_info',
    subject: 'Live 2',
    body: 'Zpráva 2',
    actor: 'test',
    items: [
      { registrationId: r1, recipientName: 'Anna', status: 'sent', sentAt: '2026-06-02 09:00:00' },
      { registrationId: r4, recipientName: 'Dana', status: 'sent', sentAt: '2026-06-04 18:00:00' },
    ],
  }).campaignId);

  t.after(() => {
    for (const cid of emailCampaignIds) {
      try { deleteEmailCampaign(cid, 'test-cleanup'); } catch {}
    }
    for (const cid of liveCampaignIds) {
      try { deleteLiveMailCampaign(cid, 'test-cleanup'); } catch {}
    }
    try { deleteForm(formId); } catch {}
    try { db.prepare('DELETE FROM users WHERE email = ?').run(restrictedEmail); } catch {}
  });

  const superCookie = await devLogin('superadmin@test.local');
  const restrictedCookie = await devLogin(restrictedEmail);

  const fetchSortedIds = async (cookie, sort, dir) => {
    const res = await fetch(`${BASE}/api/admin/registrations?formId=${formId}&pageSize=50&sort=${encodeURIComponent(sort)}&dir=${dir}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    return { rows: data.rows, ids: data.rows.map((r) => Number(r.id)) };
  };

  await t.test('internal_note řadí česky (A < Č < ž) a prázdné poznámky nechává vždy na konci', async () => {
    const asc = await fetchSortedIds(superCookie, 'internal_note', 'asc');
    assert.deepEqual(asc.ids, [r3, r4, r1, r2]);

    const desc = await fetchSortedIds(superCookie, 'internal_note', 'desc');
    assert.deepEqual(desc.ids, [r1, r4, r3, r2]);
  });

  await t.test('_email_history řadí podle počtu odeslaných e-mailů a při shodě podle data posledního', async () => {
    const desc = await fetchSortedIds(superCookie, '_email_history', 'desc');
    assert.deepEqual(desc.ids, [r3, r2, r1, r4]);

    const asc = await fetchSortedIds(superCookie, '_email_history', 'asc');
    assert.deepEqual(asc.ids, [r4, r1, r2, r3]);
  });

  await t.test('_live_mail_history řadí podle počtu Live zpráv a při shodě podle data poslední', async () => {
    const desc = await fetchSortedIds(superCookie, '_live_mail_history', 'desc');
    assert.deepEqual(desc.ids, [r4, r1, r3, r2]);

    const asc = await fetchSortedIds(superCookie, '_live_mail_history', 'asc');
    assert.deepEqual(asc.ids, [r2, r3, r1, r4]);
  });

  await t.test('ADR-003 RBAC: omezený admin smí řadit podle internal_note, ale _email_history a _live_mail_history se tiše ignorují', async () => {
    const noteAsc = await fetchSortedIds(restrictedCookie, 'internal_note', 'asc');
    assert.deepEqual(noteAsc.ids, [r3, r4, r1, r2]);

    const emailDesc = await fetchSortedIds(restrictedCookie, '_email_history', 'desc');
    assert.deepEqual(emailDesc.ids, [r4, r3, r2, r1]);
    assert.equal(emailDesc.rows[0].email_count, undefined);

    const emailAsc = await fetchSortedIds(restrictedCookie, '_email_history', 'asc');
    assert.deepEqual(emailAsc.ids, [r1, r2, r3, r4]);

    const liveDesc = await fetchSortedIds(restrictedCookie, '_live_mail_history', 'desc');
    assert.deepEqual(liveDesc.ids, [r4, r3, r2, r1]);
    assert.equal(liveDesc.rows[0].live_mail_count, undefined);

    const liveAsc = await fetchSortedIds(restrictedCookie, '_live_mail_history', 'asc');
    assert.deepEqual(liveAsc.ids, [r1, r2, r3, r4]);
  });
});

test('Frontend contract: hlavičky Poznámka / Pošta / Pošta Live a výchozí směr changeSort', () => {
  const adminJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'registrations-grid.js'), 'utf8');
  for (const key of ['internal_note', '_email_history', '_live_mail_history']) {
    assert.ok(adminJs.includes(`data-sort-key="${key}"`), `registrations-grid.js must emit data-sort-key="${key}"`);
    assert.ok(adminJs.includes(`changeSort('${key}')`), `registrations-grid.js must bind onclick="changeSort('${key}')"`);
    assert.ok(adminJs.includes(`sortArrow('${key}')`), `registrations-grid.js must render sort arrow for ${key}`);
  }
  assert.match(adminJs, /DESC_FIRST_SORT_KEYS\s*=\s*new Set\(\['_email_history',\s*'_live_mail_history'\]\)/);
  assert.match(adminJs, /DESC_FIRST_SORT_KEYS\.has\(colKey\)\s*\?\s*'desc'\s*:\s*'asc'/);
});
