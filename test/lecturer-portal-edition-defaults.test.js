import test from 'node:test';
import assert from 'node:assert/strict';
import { pickStudioForm } from '../public/js/form/studio-shell.js';
import { renderPortalField } from '../public/js/lecturer/schema-fields.js';
import { buildDefaultLecturerPortalSchema } from '../src/domain/lecturer-portal-schema.js';
import { buildLecturerConfirmationEmail, buildLecturerMagicLinkEmail } from '../src/services/lecturer-email.service.js';

const forms = [
  { id: 1, slug: 'hlavni-2026', is_current_edition: false },
  { id: 175, slug: 'hlavni-2027', is_current_edition: true },
];

test('Studio bez ?form= otevře aktuální ročník, ne první formulář v seznamu', () => {
  assert.equal(pickStudioForm(forms, {})?.id, 175);
  assert.equal(pickStudioForm(forms, { wantedSlug: 'hlavni-2026' })?.id, 1, 'výslovný ?form= má přednost');
  assert.equal(pickStudioForm(forms, { keepId: 1 })?.id, 1, 'po obnovení seznamu zůstane zvolený ročník');
  assert.equal(pickStudioForm([{ id: 3, slug: 'x' }], {})?.id, 3, 'bez aktuálního ročníku první formulář');
  assert.equal(pickStudioForm([], {}), null);
});

test('Lektorský portál: jméno lektora nabízí automatické vyplnění prohlížeče', () => {
  const fields = buildDefaultLecturerPortalSchema().fields;
  const nameField = fields.find((f) => f.entity === 'lecturer' && f.key === 'name');
  const html = renderPortalField(nameField, '', { id: 'lec-lecturer-name', errKey: 'name', lang: 'cs' });
  assert.match(html, /autocomplete="name"/);
  assert.match(html, /name="name"/);

  const wsName = fields.find((f) => f.entity === 'workshop' && f.key === 'name');
  const wsHtml = renderPortalField(wsName, '', { id: 'lec-ws0-name', errKey: 'workshops.0.name', lang: 'cs' });
  assert.doesNotMatch(wsHtml, /autocomplete="name"/, 'název workshopu není jméno osoby');
});

test('E-maily lektorům nesou název ročníku místo napevno zapsaného MC 2026', () => {
  const conf = buildLecturerConfirmationEmail({ lang: 'cs', lecturer: { name: 'Jan' }, workshops: [], editUrl: 'https://x/lektori?token=a', eventName: 'Mission Camp 2027' });
  const magic = buildLecturerMagicLinkEmail({ lang: 'en', lecturerName: 'Jan', editUrl: 'https://x/lektori?token=a', eventName: 'Mission Camp 2027' });
  for (const mail of [conf, magic]) {
    assert.match(mail.subject, /Mission Camp 2027/);
    assert.ok(!`${mail.subject}${mail.text}${mail.html}`.includes('2026'), 'v e-mailu nesmí zůstat rok 2026');
  }
});
