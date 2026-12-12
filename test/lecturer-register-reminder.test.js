// Upomínka k registraci pro lektory „Celý MC“ (issue #280). E-maily jen v simulaci.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { db, getCurrentEditionFormId, insertRegistration, deleteRegistration } from '../src/db.js';
import {
  DEFAULT_REMINDER_TEMPLATES, REMINDER_TEMPLATE_KEYS, fillReminderText, reminderCampaignKind, reminderTemplateKey,
} from '../src/domain/lecturer-reminder.js';
import { STAY_TYPE_FULL, STAY_TYPE_SHORT } from '../src/domain/lecturer-stay.js';
import { seedLecturerReminderTemplates } from '../src/db/migrations-lecturer.js';
import { buildLecturerReminderEmail } from '../src/services/lecturer-email.service.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { createLecturerSubmission, deleteLecturerAccount } from '../src/db/repos/lecturer-portal.repo.js';
import { recordEmailCampaign, deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import { renderLecturerReminderPreview } from '../public/js/admin/windows/lecturer-reminder.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

const api = (cookie, method, url, body) => fetch(`${BASE}${url}`, {
  method,
  headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
  body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
});

test('#280 L0: šablony a dosazení proměnných', () => {
  assert.equal(reminderTemplateKey('en'), REMINDER_TEMPLATE_KEYS.en);
  assert.equal(reminderTemplateKey('cs'), REMINDER_TEMPLATE_KEYS.cs);
  assert.equal(reminderTemplateKey(undefined), REMINDER_TEMPLATE_KEYS.cs);
  assert.equal(reminderCampaignKind('7'), 'lecturer_reminder:7');
  assert.equal(fillReminderText('Ahoj {{ name }}, {{event_name}} {{neznama}}', { name: 'Eva', event_name: 'MC' }), 'Ahoj Eva, MC {{neznama}}');
  for (const t of DEFAULT_REMINDER_TEMPLATES) {
    assert.match(t.body, /\{\{name\}\}/);
    assert.match(t.body, /\{\{registration_url\}\}/);
    assert.match(t.subject, /\{\{event_name\}\}/);
  }
});

test('#280 migrace 026: vloží obě šablony, upravenou nepřepíše, opakování je no-op', () => {
  const mem = new DatabaseSync(':memory:');
  mem.exec(`CREATE TABLE email_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    subject TEXT NOT NULL, body TEXT NOT NULL, is_system INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  seedLecturerReminderTemplates(mem);
  assert.deepEqual(mem.prepare('SELECT key, is_system FROM email_templates ORDER BY key').all().map((r) => `${r.key}:${r.is_system}`),
    [`${REMINDER_TEMPLATE_KEYS.cs}:1`, `${REMINDER_TEMPLATE_KEYS.en}:1`]);
  mem.prepare('UPDATE email_templates SET body = ? WHERE key = ?').run('Můj text', REMINDER_TEMPLATE_KEYS.cs);
  seedLecturerReminderTemplates(mem);
  assert.equal(mem.prepare('SELECT count(*) AS n FROM email_templates').get().n, 2);
  assert.equal(mem.prepare('SELECT body FROM email_templates WHERE key = ?').get(REMINDER_TEMPLATE_KEYS.cs).body, 'Můj text');
  assert.ok(db.prepare('SELECT 1 FROM email_templates WHERE key = ?').get(REMINDER_TEMPLATE_KEYS.en), 'testovací DB má šablonu po migraci');
});

test('#280 e-mail: proměnné dosazené, HTML escapované, odkaz klikací', () => {
  const template = DEFAULT_REMINDER_TEMPLATES[0];
  const mail = buildLecturerReminderEmail({
    template, eventName: 'MC 2027',
    vars: { name: 'Eva <b>', event_name: 'MC 2027', registration_url: 'https://mc.example/f/mc-2027' },
  });
  assert.equal(mail.subject, 'MC 2027 – nezapomeňte se prosím zaregistrovat');
  assert.match(mail.text, /Dobrý den, Eva <b>,/);
  assert.match(mail.html, /Eva &lt;b&gt;/);
  assert.doesNotMatch(mail.html, /Eva <b>/);
  assert.match(mail.html, /<a href="https:\/\/mc\.example\/f\/mc-2027"[^>]*>Vyplnit přihlášku<\/a>/);
  assert.match(mail.html, /Pokud tlačítko nefunguje, <a [^>]*>klikněte sem<\/a>/);
  const visible = mail.html.replace(/<a [^>]*>/g, '<a>').replace(/<[^>]+>/g, ' ');
  assert.ok(!visible.includes('mc.example'), 'adresa není v e-mailu vidět, jen v odkazu');
  assert.match(mail.text, /https:\/\/mc\.example\/f\/mc-2027/, 'textová verze adresu potřebuje');
});

test('#280 e-mail EN: tlačítko anglicky, odkaz uprostřed věty zůstane klikací', () => {
  const en = buildLecturerReminderEmail({
    template: DEFAULT_REMINDER_TEMPLATES[1], lang: 'en', eventName: 'MC 2027',
    vars: { name: 'Eva', event_name: 'MC 2027', registration_url: 'https://mc.example/f/mc-2027' },
  });
  assert.match(en.html, />Fill in the registration form<\/a>/);
  assert.match(en.html, /If the button does not work, <a [^>]*>click here<\/a>/);
  const inline = buildLecturerReminderEmail({
    template: { subject: 'S', body: 'Viz https://mc.example/info prosím.' }, vars: {},
  });
  assert.match(inline.html, /Viz <a href="https:\/\/mc\.example\/info"[^>]*>https:\/\/mc\.example\/info<\/a> prosím\./);
  const dotted = buildLecturerReminderEmail({ template: { subject: 'S', body: 'Viz https://mc.example/info.' }, vars: {} });
  assert.match(dotted.html, /href="https:\/\/mc\.example\/info"[^>]*>https:\/\/mc\.example\/info<\/a>\./);
});

test('#280 UI: náhled ukazuje příjemce, přeskočené a simulaci; tlačítko je v okně Číselníky', () => {
  const html = renderLecturerReminderPreview({
    fullStayCount: 4, simulation: true,
    recipients: [{ name: 'Anna <i>', email: 'anna@x.cz', lang: 'en' }],
    registered: [{ name: 'Bob', email: 'bob@x.cz' }], reminded: [], noEmail: [{ name: 'Dan', email: null }],
  });
  assert.match(html, /dostane <b>1<\/b> z 4/);
  assert.match(html, /Anna &lt;i&gt;/);
  assert.match(html, /anglicky/);
  assert.match(html, /Už mají přihlášku \(1\)/);
  assert.doesNotMatch(html, /Upomínku už dostali/);
  assert.match(html, /Bez e-mailu.*Dan/);
  assert.match(html, /režimu simulace/);
  assert.match(renderLecturerReminderPreview({ fullStayCount: 0, simulation: false, recipients: [], registered: [], reminded: [], noEmail: [] }), /není komu poslat/);
  assert.match(read('public/admin.html'), /id="catalogLecturerReminderBtn"/);
  assert.match(read('public/js/admin/windows/catalogs.js'), /catalogLecturerReminderBtn/);
});

test('#280 API: náhled páruje přihlášky podle e-mailu, odeslání jen simulované, dedup jen skutečných, oprávnění', async () => {
  const formId = getCurrentEditionFormId();
  const stamp = Date.now();
  const mail = (k) => `reminder.${k}.${stamp}@test.local`;
  const created = { subs: [], rows: [], regs: [], campaigns: [], users: [] };
  const submit = (k, data) => {
    const sub = createLecturerSubmission({ email: mail(k), formId, lecturer: { name: `Lektor ${k} ${stamp}`, ...data }, workshops: [{ name: `Upomínka WS ${k} ${stamp}` }], actor: 'Test' });
    created.subs.push(sub);
    return sub;
  };
  try {
    submit('full', { stay_type: STAY_TYPE_FULL, lang: 'en' });
    submit('registered', { stay_type: STAY_TYPE_FULL });
    submit('short', { stay_type: STAY_TYPE_SHORT });
    created.rows.push(createRow('lecturers', { name: `Lektor bez účtu ${stamp}`, stay_type: STAY_TYPE_FULL }, 'Test', { formId }).id);
    created.regs.push(insertRegistration({ first_name: 'Reg', last_name: 'Lektor', email: mail('registered').toUpperCase() }, { formId }));

    const admin = await devLogin('superadmin@test.local');
    const preview = async () => {
      const res = await api(admin, 'GET', `/api/admin/catalogs/lecturer-reminder?formId=${formId}`);
      assert.equal(res.status, 200);
      return res.json();
    };
    const has = (list, k) => list.some((p) => p.email === mail(k));
    let p = await preview();
    assert.ok(has(p.recipients, 'full'));
    assert.equal(p.recipients.find((x) => x.email === mail('full')).lang, 'en');
    assert.ok(!has(p.recipients, 'registered') && has(p.registered, 'registered'), 'přihláška se páruje bez ohledu na velikost písmen');
    assert.ok(![...p.recipients, ...p.registered, ...p.reminded, ...p.noEmail].some((x) => x.email === mail('short')), 'na otočku se nepočítá');
    assert.ok(p.noEmail.some((x) => x.name === `Lektor bez účtu ${stamp}`));
    assert.equal(p.simulation, true);

    const sent = await api(admin, 'POST', '/api/admin/catalogs/lecturer-reminder', { formId });
    const result = await sent.json();
    assert.equal(sent.status, 200, JSON.stringify(result));
    assert.equal(result.simulated, true);
    assert.equal(result.sent, p.recipients.length);
    created.campaigns.push(result.campaignId);
    const camp = db.prepare('SELECT kind, simulated FROM email_campaigns WHERE id = ?').get(result.campaignId);
    assert.deepEqual({ ...camp }, { kind: reminderCampaignKind(formId), simulated: 1 });
    const log = db.prepare('SELECT template_key, subject FROM email_logs WHERE campaign_id = ? AND recipient_email = ?').get(result.campaignId, mail('full'));
    assert.equal(log.template_key, REMINDER_TEMPLATE_KEYS.en, 'anglický lektor dostane anglickou šablonu');

    p = await preview();
    assert.ok(has(p.recipients, 'full'), 'simulace se do dedupu nepočítá');

    created.campaigns.push(recordEmailCampaign({
      kind: reminderCampaignKind(formId), templateKey: REMINDER_TEMPLATE_KEYS.cs, actor: 'Test', simulated: false,
      items: [{ recipientEmail: mail('full'), status: 'sent', simulated: false }],
    }).campaignId);
    created.campaigns.push(recordEmailCampaign({
      kind: reminderCampaignKind(formId + 100000), templateKey: REMINDER_TEMPLATE_KEYS.cs, actor: 'Test', simulated: false,
      items: [{ recipientEmail: mail('registered'), status: 'sent', simulated: false }],
    }).campaignId);
    p = await preview();
    assert.ok(!has(p.recipients, 'full') && has(p.reminded, 'full'), 'skutečně odeslaná upomínka se neopakuje');

    const noEmailUser = `reminder.user.${stamp}@test.local`;
    created.users.push(Number(db.prepare(`
      INSERT INTO users (email, name, role, status, columns, can_catalogs, can_email, access_admin, is_test, created_at)
      VALUES (?, 'Reminder Test', 'admin', 'active', '[]', 1, 0, 1, 1, datetime('now'))
    `).run(noEmailUser).lastInsertRowid));
    const limited = await devLogin(noEmailUser);
    assert.equal((await api(limited, 'GET', `/api/admin/catalogs/lecturer-reminder?formId=${formId}`)).status, 403);
    assert.equal((await api(limited, 'POST', '/api/admin/catalogs/lecturer-reminder', { formId })).status, 403);
    assert.equal((await api(null, 'GET', `/api/admin/catalogs/lecturer-reminder?formId=${formId}`)).status, 401);
    assert.equal((await api(null, 'POST', '/api/admin/catalogs/lecturer-reminder', { formId })).status, 401);
  } finally {
    for (const id of created.campaigns) { try { deleteEmailCampaign(id, 'Test cleanup'); } catch {} }
    for (const id of created.regs) { try { deleteRegistration(id); } catch {} }
    for (const sub of created.subs) {
      for (const w of sub.workshops || []) { try { deleteRow('workshops', w.id, 'Test cleanup', { formId }); } catch {} }
      try { deleteLecturerAccount(sub.account.id, { actor: 'Test cleanup' }); } catch {}
      try { deleteRow('lecturers', sub.lecturer.id, 'Test cleanup', { formId }); } catch {}
    }
    for (const id of created.rows) { try { deleteRow('lecturers', id, 'Test cleanup', { formId }); } catch {} }
    for (const id of created.users) { try { db.prepare('DELETE FROM users WHERE id = ?').run(id); } catch {} }
  }
});
