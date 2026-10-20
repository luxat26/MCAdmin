import test from 'node:test';
import assert from 'node:assert/strict';
import { db, allForms, getForm, getFormBySlug } from '../src/db.js';
import { FIELDS } from '../src/fields.js';

const BASE = 'http://127.0.0.1:3000';

test('Form Studio & Vyčištěné formuláře (v1.8.0)', async (t) => {
  await t.test('V databázi existuje právě 1 hlavní formulář Mission Camp 2026', () => {
    const forms = allForms();
    assert.equal(forms.length, 1, 'Musí existovat právě 1 aktivní formulář');
    assert.equal(forms[0].id, 1);
    assert.equal(forms[0].title, 'Mission Camp 2026');
    assert.equal(forms[0].slug, 'hlavni-2026');
    assert.equal(forms[0].layout_mode, 'steps');
  });

  await t.test('Sloupce organization a jak_sis_to_uzil jsou vyřazeny ze systému', () => {
    // 1. V FIELDS nesmí být organization ani jak_sis_to_uzil
    const hasOrg = FIELDS.some((f) => f.key === 'organization');
    const hasJak = FIELDS.some((f) => f.key === 'jak_sis_to_uzil');
    assert.equal(hasOrg, false, 'organization nesmí být v FIELDS');
    assert.equal(hasJak, false, 'jak_sis_to_uzil nesmí být v FIELDS');

    // 2. V custom_fields nesmí být jak_sis_to_uzil
    const customInDb = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get('jak_sis_to_uzil');
    assert.equal(customInDb, undefined, 'jak_sis_to_uzil nesmí být v custom_fields');

    // 3. Veřejný endpoint nevrací organization ani jak_sis_to_uzil
    const form = getFormBySlug('hlavni-2026');
    assert.ok(form);
    const fieldsCfg = form.fieldsConfig || {};
    assert.equal(fieldsCfg.organization, undefined);
    assert.equal(fieldsCfg.jak_sis_to_uzil, undefined);
  });

  await t.test('GET /api/forms/:slug vrací všech 61 aktivních MC 2026 polí', async () => {
    const res = await fetch(`${BASE}/api/forms/hlavni-2026`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.title, 'Mission Camp 2026');
    assert.equal(data.fields.length, 61, 'Musí mít přesně 61 platných polí pro MC 2026');

    // Ověříme klíčová pole
    const keys = data.fields.map((f) => f.key);
    assert.ok(keys.includes('church_association'));
    assert.ok(keys.includes('accommodation_house'));
    assert.ok(keys.includes('lunch_friday'));
    assert.ok(keys.includes('ws_block1'));
    assert.ok(keys.includes('team_role'));
    assert.ok(keys.includes('hall_donation'));
    assert.ok(!keys.includes('organization'));
    assert.ok(!keys.includes('jak_sis_to_uzil'));
  });
});
