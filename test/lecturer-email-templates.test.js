// Upravitelné automatické e-maily lektorům + historie v Poště (issue #297). E-maily jen v simulaci.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../src/db.js';
import {
  DEFAULT_LECTURER_AUTO_TEMPLATES, EDIT_URL_PLACEHOLDER, LECTURER_AUTO_CAMPAIGN_KIND,
  buildLecturerSummaryEntries, lecturerAutoTemplateKey,
} from '../src/domain/lecturer-email-templates.js';
import { buildDefaultLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { findEmailTemplate, saveEmailTemplate } from '../src/db/repos/email-templates.repo.js';
import { deleteEmailCampaign } from '../src/db/repos/email-history.repo.js';
import {
  buildLecturerConfirmationEmail, buildLecturerMagicLinkEmail, sendLecturerConfirmationEmail, sendLecturerMagicLinkEmail,
} from '../src/services/lecturer-email.service.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const EDIT_URL = 'https://x.test/lektori?token=secret0123456789';

function schemaWithCustomField() {
  const schema = buildDefaultLecturerPortalSchema();
  schema.fields.push({
    entity: 'workshop', key: 'custom_q', type: 'select', visible: true, required: false,
    label: { cs: 'Vlastní otázka', en: 'Custom question' }, help: { cs: '', en: '' }, placeholder: { cs: '', en: '' },
    block: { cs: '', en: '' }, options: [{ value: 'a', label: { cs: 'Možnost A', en: 'Option A' }, desc: { cs: '', en: '' } }],
    maxLength: null, maxWords: null, order: 9999,
  });
  return schema;
}

test('#297 migrace 027: 6 systémových šablon s výchozími texty', () => {
  assert.equal(DEFAULT_LECTURER_AUTO_TEMPLATES.length, 6);
  for (const def of DEFAULT_LECTURER_AUTO_TEMPLATES) {
    const row = findEmailTemplate(def.key);
    assert.ok(row, `chybí šablona ${def.key}`);
    assert.equal(row.is_system, 1);
  }
  assert.equal(lecturerAutoTemplateKey('confirm', 'en'), 'lecturer_confirm_en');
  assert.equal(lecturerAutoTemplateKey('magicLink', 'xx'), 'lecturer_magic_link');
});

test('#297 rekapitulace podle Studia: vlastní otázka, popisky možností, bez fotky a příloh', () => {
  const schema = schemaWithCustomField();
  const cs = buildLecturerSummaryEntries(schema, 'workshop', { name: 'WS', custom_q: 'a', attachment_ids: '1,2', interaction_rate: 'High' }, { skipKeys: ['name'] });
  assert.deepEqual(cs.find(([l]) => l === 'Vlastní otázka'), ['Vlastní otázka', 'Možnost A']);
  assert.ok(cs.some(([, v]) => v === 'Vysoká (High)'));
  assert.ok(!cs.some(([l]) => /Přílohy|Název workshopu/.test(l)));
  const en = buildLecturerSummaryEntries(schema, 'workshop', { custom_q: 'a' }, { lang: 'en' });
  assert.deepEqual(en, [['Custom question', 'Option A']]);
  const lec = buildLecturerSummaryEntries(schema, 'lecturer', { name: 'Jan', photo_attachment_id: 5 });
  assert.deepEqual(lec, [['Jméno a příjmení', 'Jan']]);

  const mail = buildLecturerConfirmationEmail({
    lang: 'cs', schema, lecturer: { name: 'Jan' }, workshops: [{ data: { name: 'WS', custom_q: 'a' } }], editUrl: EDIT_URL,
  });
  assert.match(mail.text, /Vlastní otázka: Možnost A/);
  assert.match(mail.html, /Vlastní otázka/);
});

test('#297 upravená šablona se projeví v e-mailu, tlačítko místo adresy', () => {
  const key = lecturerAutoTemplateKey('confirm', 'cs');
  const original = findEmailTemplate(key);
  try {
    saveEmailTemplate({ id: original.id, key, name: original.name, subject: 'Díky, {{name}}!', body: 'Ahoj {{name}} z {{event_name}}.\n\n{{edit_url}}\n\n{{summary}}' });
    const mail = buildLecturerConfirmationEmail({ lang: 'cs', lecturer: { name: 'Jan' }, workshops: [{ data: { name: 'Můj WS' } }], editUrl: EDIT_URL, eventName: 'MC 2027' });
    assert.equal(mail.subject, 'Díky, Jan!');
    assert.match(mail.text, /Ahoj Jan z MC 2027\./);
    assert.match(mail.text, /Můj WS/);
    assert.ok(mail.html.includes(`href="${EDIT_URL}"`));
    assert.ok(mail.html.includes('Upravit moje podklady'));
    assert.ok(!mail.html.includes('{{summary}}'));
  } finally {
    saveEmailTemplate({ id: original.id, key, name: original.name, subject: original.subject, body: original.body });
  }
  // Prázdné jméno nenechá v předmětu „()“ ani v oslovení „, ,“.
  const magic = buildLecturerMagicLinkEmail({ lang: 'cs', lecturerName: '', editUrl: EDIT_URL });
  assert.doesNotMatch(`${magic.subject}${magic.text}`, /\(\s*\)|,\s*,/);
  const magicEn = buildLecturerMagicLinkEmail({ lang: 'en', lecturerName: '', editUrl: EDIT_URL });
  assert.match(magicEn.text, /^Hello,/);
  // Jméno s odřádkovanou adresou nevytvoří tlačítko.
  const sneaky = buildLecturerMagicLinkEmail({ lang: 'cs', lecturerName: 'Jan\nhttps://evil.test/x', editUrl: EDIT_URL });
  assert.ok(!sneaky.html.includes('Otevřít odkaz'));
});

test('#297 odeslání se zapíše do historie Pošty bez tokenu', async () => {
  const before = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM email_campaigns').get().id;
  await sendLecturerConfirmationEmail({ email: 'hist-lec@test.local', lang: 'cs', lecturer: { name: 'Hist Lektor' }, workshops: [], editUrl: EDIT_URL });
  await sendLecturerMagicLinkEmail({ email: 'hist-lec@test.local', lang: 'en', lecturerName: 'Hist Lektor', editUrl: EDIT_URL });
  const camps = db.prepare(`
    SELECT c.* FROM email_campaigns c
    WHERE c.id > ? AND c.kind = ? AND EXISTS (SELECT 1 FROM email_logs l WHERE l.campaign_id = c.id AND l.recipient_email = 'hist-lec@test.local')
    ORDER BY c.id
  `).all(before, LECTURER_AUTO_CAMPAIGN_KIND);
  try {
    assert.equal(camps.length, 2);
    assert.deepEqual(camps.map((c) => c.template_key), ['lecturer_confirm', 'lecturer_magic_link_en']);
    for (const c of camps) {
      assert.equal(c.simulated, 1);
      const log = db.prepare('SELECT * FROM email_logs WHERE campaign_id = ?').get(c.id);
      assert.equal(log.recipient_email, 'hist-lec@test.local');
      assert.equal(log.recipient_name, 'Hist Lektor');
      for (const text of [c.body, log.body, c.subject, log.subject]) assert.ok(!text.includes('secret0123456789'), 'token v historii');
      assert.ok(log.body.includes(EDIT_URL_PLACEHOLDER));
    }
  } finally {
    for (const c of camps) deleteEmailCampaign(c.id, 'test');
  }
});

test('#297 UI: šablony lektorů se nenabízejí v hromadné poště, historie má vlastní typ', () => {
  assert.match(read('public/js/admin/windows/email.js'), /startsWith\('lecturer_'\)/);
  assert.match(read('public/js/admin/windows/email-history.js'), /lecturer_auto/);
});

test('E-maily lektorům vypadají jako osobní zpráva: bez systémové hlavičky, patičky a barevných boxů', async () => {
  const { buildLecturerReminderEmail } = await import('../src/services/lecturer-email.service.js');
  const mails = [
    buildLecturerConfirmationEmail({ lang: 'cs', lecturer: { name: 'Jan' }, workshops: [{ archived: true, data: { name: 'WS' } }], editUrl: EDIT_URL, eventName: 'MC 2027' }),
    buildLecturerMagicLinkEmail({ lang: 'en', lecturerName: 'Jan', editUrl: EDIT_URL, eventName: 'MC 2027' }),
    buildLecturerReminderEmail({ template: { subject: 'S', body: 'Ahoj\n\nhttps://x.test/f/mc2027' }, vars: { registration_url: 'https://x.test/f/mc2027' }, eventName: 'MC 2027' }),
  ];
  for (const { html } of mails) {
    assert.doesNotMatch(html, /<h2|– Lektorský portál|– Lecturer Portal|automaticky vygenerován|generated automatically|poslali organizátoři|sent by the .* organisers/);
    assert.doesNotMatch(html, /#f4f4f4|#f0f4ff|#fafafa|#fff5f5/, 'žádné barevné pozadí boxů');
    assert.match(html, /href="https:\/\/x\.test\//, 'tlačítko zůstává');
  }
  assert.match(mails[0].html, /ZRUŠENO/);
});

test('#325 rekapitulace techniky přeloží zaškrtané volby v CS/EN a vlastní poznámku nechá beze změny', () => {
  const schema = buildDefaultLecturerPortalSchema();
  const noteField = schema.fields.find((f) => f.entity === 'workshop' && f.key === 'note');
  noteField.options.push({ value: 'Mic', label: { cs: 'Mikrofon', en: 'Microphone' }, desc: { cs: '', en: '' } });

  const enEntries = buildLecturerSummaryEntries(
    schema,
    'workshop',
    { note: ' projektor ; mic ; HDMI kabel ' },
    { lang: 'en' },
  );
  assert.deepEqual(enEntries, [['Equipment & technical needs', 'Projector; Microphone; HDMI kabel']]);

  const csEntries = buildLecturerSummaryEntries(
    schema,
    'workshop',
    { note: 'Projektor; Mic; HDMI kabel' },
    { lang: 'cs' },
  );
  assert.deepEqual(csEntries, [['Technika & vybavení', 'Projektor; Mikrofon; HDMI kabel']]);

  const mailEn = buildLecturerConfirmationEmail({
    lang: 'en',
    schema,
    lecturer: { name: 'Jane' },
    workshops: [{ data: { name: 'Talk', note: 'Projektor; HDMI' } }],
    editUrl: EDIT_URL,
  });
  assert.match(mailEn.text, /Equipment & technical needs: Projector; HDMI/);
});
