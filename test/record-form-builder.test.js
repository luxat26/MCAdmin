import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COLUMNS, GROUPS, FIELDS } from '../src/fields.js';
import {
  RECORD_FORM_TABS,
  buildRecordFormModel,
  renderRecordField,
  renderRecordForm,
  diffRecordValues,
} from '../public/js/admin/windows/record-form-builder.js';

const readSource = (...parts) => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8').replace(/\r\n/g, '\n');
const allKeys = COLUMNS.map((c) => c.key);
const countOf = (html, needle) => html.split(needle).length - 1;

test('every SSOT field is rendered exactly once, system columns never', () => {
  const { tabsHtml, panelsHtml, fieldKeys } = renderRecordForm({ columns: COLUMNS, allowedKeys: allKeys, groupLabels: GROUPS });
  assert.ok(tabsHtml.length > 0);
  assert.deepEqual([...fieldKeys].sort(), FIELDS.map((f) => f.key).sort());
  for (const f of FIELDS) {
    assert.equal(countOf(panelsHtml, `id="m_${f.key}"`), 1, `pole ${f.key} musí být v okně právě 1×`);
  }
  assert.equal(panelsHtml.includes('id="m_created_at"'), false);
  assert.equal(panelsHtml.includes('id="m_gdpr_consent"'), false);
  for (const key of ['street_number', 'ticket_type', 'is_team_or_workshop', 'team_role_desc', 'emergency_name', 'emergency_phone', 'referral']) {
    assert.ok(panelsHtml.includes(`id="m_${key}"`), `dříve chybějící pole ${key} je v okně`);
  }
});

test('every SSOT group has a tab, unknown groups and custom fields fall back to Ostatní', () => {
  const listed = RECORD_FORM_TABS.flatMap((t) => t.groups);
  for (const group of Object.keys(GROUPS)) assert.ok(listed.includes(group), `skupina ${group} má záložku`);

  const columns = [
    { key: 'first_name', label: 'Jméno', type: 'text', group: 'personal' },
    { key: 'shoe_size', label: 'Velikost bot', type: 'text', group: 'brand_new_group', isCustom: true },
    { key: 'note_x', label: 'Bez skupiny', type: 'text', isCustom: true },
  ];
  const model = buildRecordFormModel(columns, columns.map((c) => c.key));
  const other = model.find((m) => m.tab.id === 'other');
  assert.deepEqual(other.groups.map((g) => g.group), ['other', 'brand_new_group']);
  assert.deepEqual(other.groups.flatMap((g) => g.fields.map((f) => f.key)).sort(), ['note_x', 'shoe_size']);
});

test('columns outside allowedKeys are not rendered at all; empty tabs are skipped', () => {
  const { tabsHtml, panelsHtml, fieldKeys } = renderRecordForm({ columns: COLUMNS, allowedKeys: ['first_name', 'email'] });
  assert.deepEqual(fieldKeys, ['first_name', 'email']);
  assert.equal(panelsHtml.includes('m_payment_status'), false);
  assert.equal(countOf(tabsHtml, 'class="win-tab'), 1);
});

test('select keeps a stored value missing from the options and starts with an empty choice', () => {
  const col = { key: 'team_role', label: 'Tým', type: 'select', options: ['Žádný', 'Core team (-100%)'] };
  const kept = renderRecordField(col, 'Duchovní tým (-200 Kč)');
  assert.match(kept, /<option value="">\(Nevybráno\)<\/option>/);
  assert.match(kept, /<option value="Duchovní tým \(-200 Kč\)" selected>⚠ Duchovní tým \(-200 Kč\) \(mimo seznam\)<\/option>/);

  const known = renderRecordField(col, 'core team (-100%)');
  assert.match(known, /<option value="Core team \(-100%\)" selected>/);
  assert.equal(known.includes('mimo seznam'), false);
});

test('new registration has no preselected value in any select', () => {
  const { panelsHtml } = renderRecordForm({ columns: COLUMNS, allowedKeys: allKeys });
  const selects = panelsHtml.match(/<select[\s\S]*?<\/select>/g) || [];
  assert.ok(selects.length > 10);
  for (const s of selects) {
    assert.equal(countOf(s, ' selected'), 1, 'jediná vybraná volba je prázdná');
    assert.match(s, /<option value="" selected>\(Nevybráno\)<\/option>/);
  }
  assert.equal(/\srequired[\s>]/.test(panelsHtml), false, 'žádné HTML required – pole ve skryté záložce by tiše blokovalo odeslání');
});

test('required fields never get the HTML required attribute, read-only admins get disabled inputs', () => {
  const col = { key: 'first_name', label: 'Jméno', type: 'text', required: true };
  assert.equal(renderRecordField(col, '').includes('required'), false);
  assert.match(renderRecordField(col, 'Jan', { canEdit: false }), /disabled/);
  assert.match(renderRecordField({ key: 'photo_consent', type: 'bool', formLabel: 'Souhlas' }, 'Ano'), /value="Ano" checked/);
});

test('labels, options and values are HTML-escaped', () => {
  const col = { key: 'x', label: '<img src=x onerror=alert(1)>', type: 'select', options: ['"><script>'] };
  const html = renderRecordField(col, '<b>zlé</b>');
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<b>'), false);
  const text = renderRecordField({ key: 'y', label: 'Y', type: 'text' }, '" onfocus="alert(1)');
  assert.equal(text.includes('" onfocus="'), false);
});

test('diffRecordValues returns only changed fields', () => {
  assert.deepEqual(
    diffRecordValues({ phone: '1', team_role: 'Duchovní tým', accommodation: 'Ne' }, { phone: '2', team_role: 'Duchovní tým', accommodation: 'Ne' }),
    { phone: '2' },
  );
});

test('form-modal.js loads without top-level errors and keeps its window API', async () => {
  const mod = await import('../public/js/admin/windows/form-modal.js');
  for (const name of ['openNewRegistrationModal', 'openRecordEditModal', 'saveRecordForm', 'initModalFormTabs', 'openInternalNoteModal']) {
    assert.equal(typeof mod[name], 'function', `${name} je exportovaná`);
  }
});

test('contract: admin.html has no hand-written field inputs, form-modal uses the builder', () => {
  const html = readSource('public', 'admin.html');
  const start = html.indexOf('id="recordEditForm"');
  const end = html.indexOf('</form>', start);
  const formHtml = html.slice(start, end);
  const ids = [...formHtml.matchAll(/id="m_([a-z0-9_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['internal_note'], 'jen interní poznámka zůstává napevno v HTML');
  assert.ok(formHtml.includes('id="modalTabNotesMail"'));
  assert.ok(formHtml.includes('id="modal-sec-notes-mail"'));

  const formModal = readSource('public', 'js', 'admin', 'windows', 'form-modal.js');
  assert.match(formModal, /from '\.\/record-form-builder\.js'/);
  assert.match(formModal, /diffRecordValues\(/);
  assert.equal(formModal.includes('renderModalCustomFields'), false);

  const auth = readSource('src', 'auth.js');
  assert.match(auth, /groups: GROUPS/);
});
