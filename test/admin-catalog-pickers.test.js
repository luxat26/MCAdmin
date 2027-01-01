import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { db } from '../src/db.js';
import { createForm, deleteForm, updateForm } from '../src/db/repos/forms.repo.js';
import { buildLecturerMagicLinkEmail, buildLecturerConfirmationEmail } from '../src/services/lecturer-email.service.js';
import {
  setPickerOptions, pickerInputHtml, readPickerValue, withoutFileKeys, pickerInputsError, clearedPickerKeys,
} from '../public/js/admin/windows/catalog-pickers.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const col = (key, extra = {}) => ({ key, type: 'text', locked: true, ...extra });
const DAYS = [
  { date: '2027-03-25', day: 'Čtvrtek' }, { date: '2027-03-26', day: 'Pátek' }, { date: '2027-03-27', day: 'Sobota' },
];
const SLOTS = [{ value: 'Pátek dopoledne', label: 'Pátek dopoledne' }, { value: 'Sobota dopoledne', label: 'Sobota dopoledne' }];

/** Minimální náhrada DOM prvku pro čtení výběrů (bez jsdom). */
function fakeInput(attrs = {}, { value = '', checked = false } = {}) {
  return { value, checked, dataset: { ...attrs } };
}
function fakePicker(picker, children, dataset = {}) {
  return {
    dataset: { picker, ...dataset },
    closest: () => null,
    querySelector(sel) {
      const stay = /\[data-stay="(\w+)"\]/.exec(sel);
      if (stay) return children.find((c) => c.dataset.stay === stay[1]) || null;
      if (sel === '[data-slot-note]') return children.find((c) => 'slotNote' in c.dataset) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'input[data-meal-day]') return children.filter((c) => c.dataset.mealDay);
      if (sel === 'input[type=checkbox]:checked') return children.filter((c) => c.dataset.slot && c.checked);
      return [];
    },
  };
}
const stayPicker = (from, fromPart, to, toPart, legacy = '') => fakePicker('stay', [
  fakeInput({ stay: 'from' }, { value: from }), fakeInput({ stay: 'fromPart' }, { value: fromPart }),
  fakeInput({ stay: 'to' }, { value: to }), fakeInput({ stay: 'toPart' }, { value: toPart }),
], { legacy });

test('Výběry v editoru lektorů a workshopů (HTML)', async (t) => {
  setPickerOptions({ minDate: '2027-03-25', maxDate: '2027-03-27', days: DAYS, slotOptions: SLOTS });

  await t.test('doba pobytu = 2 kalendáře omezené na dny akce + část dne, uložená hodnota předvyplněná', () => {
    const html = pickerInputHtml(col('stay_duration'), 'čt 25. 3. 2027 večer – so 27. 3. 2027 dopoledne', 'f', 'data-k="stay_duration"');
    assert.match(html, /data-picker="stay"/);
    assert.equal((html.match(/type="date"/g) || []).length, 2);
    assert.match(html, /min="2027-03-25" max="2027-03-27" value="2027-03-25"/);
    assert.match(html, /value="2027-03-27"/);
    assert.match(html, /<option selected>večer<\/option>/);
    assert.doesNotMatch(html, /neumí přečíst/);
  });

  await t.test('nečitelný starý text u doby pobytu zůstane potichu zachovaný (bez vysvětlující poznámky)', () => {
    const html = pickerInputHtml(col('stay_duration'), 'přijedu v pátek', 'f', 'data-k="stay_duration"');
    assert.doesNotMatch(html, /catalog-info|Původní text/);
    assert.match(html, /data-legacy="přijedu v pátek"/);
  });

  await t.test('jídla = mřížka všech dnů akce × snídaně / oběd / večeře, vybrané zaškrtnuté', () => {
    const html = pickerInputHtml(col('meals'), 'Pátek (S, O)', 'f', 'data-k="meals"');
    assert.equal((html.match(/<tr>/g) || []).length, 3);
    assert.equal((html.match(/type="checkbox"/g) || []).length, 9);
    assert.match(html, /data-meal-day="Pátek" data-meal-type="S" checked/);
    assert.match(html, /data-meal-day="Pátek" data-meal-type="V" >/);
    assert.match(html, /Čtvrtek <span class="catalog-muted">25\. 3\.<\/span>/);
  });

  await t.test('jídla mimo dny akce se nezahodí (přidá se řádek), bez dat akce celý týden', () => {
    assert.match(pickerInputHtml(col('meals'), 'Neděle (V)', 'f', ''), /data-meal-day="Neděle" data-meal-type="V" checked/);
    setPickerOptions({ days: [], slotOptions: SLOTS });
    assert.equal((pickerInputHtml(col('meals'), '', 'f', '').match(/<tr>/g) || []).length, 7);
    setPickerOptions({ minDate: '2027-03-25', maxDate: '2027-03-27', days: DAYS, slotOptions: SLOTS });
  });

  await t.test('nečitelný text u jídel bez zaškrtnutí zůstane, bez vysvětlující poznámky', () => {
    const html = pickerInputHtml(col('meals'), 'jen obědy', 'f', '');
    assert.doesNotMatch(html, /catalog-info|Původní text/);
    assert.match(html, /data-legacy="jen obědy"/);
    assert.equal(readPickerValue(fakePicker('meals', [fakeInput({ mealDay: 'Pátek', mealType: 'O' })], { legacy: 'jen obědy' })), 'jen obědy');
    assert.equal(readPickerValue(fakePicker('meals', [fakeInput({ mealDay: 'Pátek', mealType: 'O' }, { checked: true })], { legacy: 'jen obědy' })), 'Pátek (O)');
  });

  await t.test('preferované časy poznají i anglický popisek', () => {
    setPickerOptions({ days: DAYS, slotOptions: [{ value: 'Pátek dopoledne', label: 'Pátek dopoledne', labelEn: 'Friday morning' }] });
    assert.match(pickerInputHtml(col('preferred_slots'), 'Friday morning', 'f', ''), /value="Pátek dopoledne" checked/);
    setPickerOptions({ minDate: '2027-03-25', maxDate: '2027-03-27', days: DAYS, slotOptions: SLOTS });
  });

  await t.test('preferované časy = zaškrtávání z možností portálu, neznámý zbytek v poznámce', () => {
    const html = pickerInputHtml(col('preferred_slots'), 'sobota dopoledne, raději ne večer', 'f', '');
    assert.match(html, /value="Sobota dopoledne" checked/);
    assert.match(html, /value="Pátek dopoledne" >/);
    assert.match(html, /data-slot-note[^>]*value="raději ne večer"/);
  });

  await t.test('bez možností portálu, u vlastních sloupců a ostatních polí zůstává běžný vstup', () => {
    assert.equal(pickerInputHtml(col('meals', { locked: false }), '', 'f', ''), null);
    assert.equal(pickerInputHtml(col('desired_capacity'), '25–30', 'f', ''), null);
    setPickerOptions({ days: DAYS, slotOptions: [] });
    assert.equal(pickerInputHtml(col('preferred_slots'), '', 'f', ''), null);
    setPickerOptions({ minDate: '2027-03-25', maxDate: '2027-03-27', days: DAYS, slotOptions: SLOTS });
  });

  await t.test('ID fotky je jen ke čtení', () => {
    assert.match(pickerInputHtml(col('photo_attachment_id', { type: 'number' }), 7, 'f', ''), /value="7" readonly/);
  });

  await t.test('Přílohy workshopu: názvy souborů ke stažení místo ID, ID souborů se při uložení neposílají', () => {
    const attachments = [
      { id: 5, filename: 'Program <b>.pdf', sizeBytes: 348160, mimeType: 'application/pdf' },
      { id: 9, filename: 'Cizí.pdf', sizeBytes: 10, mimeType: 'application/pdf' },
    ];
    const html = pickerInputHtml(col('attachment_ids'), '5, 6', 'f', 'data-k="attachment_ids"', { attachments });
    assert.match(html, /data-picker="attachments"/);
    assert.match(html, /data-value="5, 6"/);
    assert.match(html, /<a class="win-btn catalog-attachment-link" href="\/api\/admin\/catalogs\/attachments\/5" download title="Stáhnout soubor">📎 Program &lt;b&gt;\.pdf <span class="catalog-muted">340 KB<\/span><\/a>/);
    assert.doesNotMatch(html, /attachments\/6|attachments\/9|readonly/, 'neznámé ID a cizí soubor se nevypíšou');
    assert.equal(readPickerValue({ dataset: { picker: 'attachments', value: '5, 6' } }), '5, 6');
    const columns = [col('name'), col('attachment_ids'), col('photo_attachment_id')];
    assert.deepEqual(withoutFileKeys({ name: 'A', attachment_ids: '5', photo_attachment_id: '7' }, columns), { name: 'A' });
    assert.deepEqual(withoutFileKeys({ attachment_ids: 'x' }, [col('attachment_ids', { locked: false })]), { attachment_ids: 'x' }, 'vlastní sloupec se ukládá');

    assert.match(pickerInputHtml(col('attachment_ids'), '', 'f', 'data-k="attachment_ids"', { attachments }), /<span class="catalog-muted">—<\/span>/);
    assert.match(pickerInputHtml(col('attachment_ids'), '5', 'f', 'data-k="attachment_ids"'), /<span class="catalog-muted">—<\/span>/);
  });
});

test('Výběry v editoru: čtení hodnot a kontrola', async (t) => {
  setPickerOptions({ minDate: '2027-03-25', maxDate: '2027-03-27', days: DAYS, slotOptions: SLOTS });

  await t.test('doba pobytu se uloží ve formátu portálu, prázdná smaže, nevyplněná nechá starý text', () => {
    assert.equal(readPickerValue(stayPicker('2027-03-25', 'večer', '2027-03-27', 'dopoledne')), 'čt 25. 3. 2027 večer – so 27. 3. 2027 dopoledne');
    assert.equal(readPickerValue(stayPicker('', '', '', '')), '');
    assert.equal(readPickerValue(stayPicker('', '', '', '', 'přijedu v pátek')), 'přijedu v pátek');
  });

  await t.test('jídla se uloží jako „Den (S, O)“ v pořadí snídaně, oběd, večeře', () => {
    const boxes = [
      fakeInput({ mealDay: 'Pátek', mealType: 'V' }, { checked: true }), fakeInput({ mealDay: 'Pátek', mealType: 'S' }, { checked: true }),
      fakeInput({ mealDay: 'Sobota', mealType: 'O' }, { checked: true }), fakeInput({ mealDay: 'Sobota', mealType: 'V' }),
    ];
    assert.equal(readPickerValue(fakePicker('meals', boxes)), 'Pátek (S, V), Sobota (O)');
    assert.equal(readPickerValue(fakePicker('meals', [])), '');
  });

  await t.test('preferované časy: zaškrtnuté + poznámka', () => {
    const el = fakePicker('slots', [
      fakeInput({ slot: '1' }, { value: 'Pátek dopoledne', checked: true }), fakeInput({ slot: '1' }, { value: 'Sobota dopoledne' }),
      fakeInput({ slotNote: '' }, { value: ' ne večer ' }),
    ]);
    assert.equal(readPickerValue(el), 'Pátek dopoledne, ne večer');
  });

  await t.test('obyčejný vstup výběr není', () => {
    assert.equal(readPickerValue({ dataset: {} }), undefined);
  });

  await t.test('neúplná nebo obrácená doba pobytu zastaví uložení s českou hláškou', () => {
    const root = (picker) => ({ querySelectorAll: () => [picker] });
    assert.equal(pickerInputsError(root(stayPicker('2027-03-25', '', '2027-03-26', ''))), '');
    assert.equal(pickerInputsError(root(stayPicker('', '', '', ''))), '');
    assert.match(pickerInputsError(root(stayPicker('2027-03-25', '', '', ''))), /příjezd i odjezd/);
    assert.match(pickerInputsError(root(stayPicker('2027-03-26', '', '2027-03-25', ''))), /odjezd nesmí být před příjezdem/);
    assert.match(pickerInputsError(root(stayPicker('2027-03-26', 'večer', '2027-03-26', 'dopoledne'))), /odjezd nesmí být před příjezdem/);
  });

  await t.test('„Celý MC“ smaže pobyt, ubytování a jídla, „Ne“ u stravy smaže jídla – jako portál', () => {
    const columns = ['stay_type', 'stay_duration', 'accommodation_wanted', 'meals_wanted', 'meals'].map((k) => col(k));
    assert.deepEqual([...clearedPickerKeys({ stay_type: 'Celý MC' }, columns)].sort(), ['accommodation_wanted', 'meals', 'meals_wanted', 'stay_duration']);
    assert.deepEqual([...clearedPickerKeys({ stay_type: 'Na otočku', meals_wanted: 'Ne' }, columns)], ['meals']);
    assert.deepEqual([...clearedPickerKeys({ stay_type: '' }, columns)], []);
    assert.deepEqual([...clearedPickerKeys({ stay_type: 'Celý MC' }, [col('name')])], []);
  });
});

test('Napojení výběrů do dialogů číselníků a detailu workshopu', () => {
  const dialogs = read('public/js/admin/windows/catalog-dialogs.js');
  assert.match(dialogs, /const picker = pickerInputHtml\(column, value, id, k, \{ attachments: lookupDetail\(column\.catalogId\)\?\.attachments \}\);/);
  assert.match(dialogs, /const picked = readPickerValue\(el\);/);
  assert.match(dialogs, /clearedPickerKeys\(data, detail\.columns\)/);
  assert.match(dialogs, /wirePickers\(document\.getElementById\('catalogDialogBody'\)\)/);
  assert.match(dialogs, /workshops: 'Počet workshopů'/);
  assert.match(dialogs, /<span class="badge-tag badge-blue">\$\{Number\(u\.count\)\}<\/span>/);
  assert.doesNotMatch(dialogs, /Záznam se používá/);
  assert.match(dialogs, /async function saveCatalogRow[\s\S]*?assertCatalogInputsValid\(\);/);
  const board = read('public/js/admin/windows/workshop-board.js');
  assert.match(board, /const save = async \(\) => \{\n\s+assertCatalogInputsValid\(\);/);
  assert.match(board, /captureLecturers\(draft, lecturers, \{ applyClearing: true \}\);/);
  assert.match(dialogs, /if \(applyClearing\) for \(const key of clearedPickerKeys/);
  assert.match(read('public/js/admin/windows/catalogs.js'), /requestJson\(`\$\{API\}\/picker-options\?formId=\$\{formId\}`\)[\s\S]*setPickerOptions\(options\)/);
  assert.match(read('public/css/win98.css'), /\.catalog-form-row\[hidden\] \{ display: none; \}/);
});

test('API GET /api/admin/catalogs/picker-options: dny akce a preferované časy portálu', async () => {
  const stamp = Date.now();
  const email = `pickers.${stamp}@test.local`;
  const userId = Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Pickers Test', 'admin', 'active', '["first_name"]', 0, 1, 1, datetime('now'))
  `).run(email).lastInsertRowid);
  let formId = null;
  try {
    formId = createForm({ slug: `pick-${stamp}`, title: `Pick ${stamp}`, actor: 'Test (pickers)' });
    updateForm(formId, { eventStart: '2027-03-25', eventEnd: '2027-03-27' });
    const login = await fetch(`${BASE}/auth/dev/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify({ email }),
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const res = await fetch(`${BASE}/api/admin/catalogs/picker-options?formId=${formId}`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.minDate, '2027-03-25');
    assert.equal(body.maxDate, '2027-03-27');
    assert.deepEqual(body.days.map((d) => d.day), ['Čtvrtek', 'Pátek', 'Sobota']);
    assert.ok(body.slotOptions.some((o) => o.value === 'Sobota dopoledne' && o.label === 'Sobota dopoledne' && o.labelEn === 'Saturday morning'));

    const missing = await fetch(`${BASE}/api/admin/catalogs/picker-options?formId=999999`, { headers: { Cookie: cookie } });
    assert.equal(missing.status, 404);
    const anon = await fetch(`${BASE}/api/admin/catalogs/picker-options?formId=${formId}`);
    assert.notEqual(anon.status, 200);
  } finally {
    if (formId) { try { deleteForm(formId); } catch { /* úklid */ } }
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }
});

test('E-maily lektorům: tlačítko a krátký odkaz místo dlouhé adresy s tokenem', () => {
  const editUrl = 'https://mcadmin-production.up.railway.app/lektori?token=abcdef0123456789';
  const visibleText = (html) => html.replace(/<a [^>]*>/g, '<a>').replace(/<[^>]+>/g, ' ');
  for (const [lang, fallback] of [['cs', 'klikněte sem'], ['en', 'click here']]) {
    const magic = buildLecturerMagicLinkEmail({ lang, lecturerName: 'Jan', editUrl });
    const confirm = buildLecturerConfirmationEmail({ lang, lecturer: { name: 'Jan' }, workshops: [], editUrl });
    for (const { html, text } of [magic, confirm]) {
      assert.ok(html.includes(`href="${editUrl}"`), 'odkaz zůstává v href');
      assert.ok(!visibleText(html).includes('railway.app'), 'adresa není vidět v textu e-mailu');
      assert.ok(html.includes(`>${fallback}</a>`));
      assert.ok(text.includes(editUrl), 'textová verze e-mailu adresu potřebuje');
    }
  }
});

test('Kopírování odkazu na formulář jako klikací text (Studio i Správa formulářů)', () => {
  const copy = read('public/js/admin/core/copy-link.js');
  assert.match(copy, /'text\/html': new Blob\(\[html\]/);
  assert.match(copy, /'text\/plain': new Blob\(\[url\]/);
  assert.match(copy, /e\.clipboardData\.setData\('text\/html', html\);/);
  assert.match(read('public/index.html'), /onclick="copyStudioShareLink\(\)"[^>]*>\s*📋 Kopírovat odkaz/);
  const studio = read('public/js/form.js');
  assert.match(studio, /copyLinkWithLabel\(`\$\{window\.location\.origin\}\/lektori`, label\)/);
  assert.match(studio, /window\.copyStudioShareLink = copyStudioShareLink;/);
  const manager = read('public/js/admin/windows/forms-manager.js');
  assert.match(manager, /copyLinkWithLabel\(url, `📝 Přihláška – \$\{f\?\.title \|\| slug\}`\)/);
  assert.doesNotMatch(manager, /navigator\.clipboard\.writeText\(url\)/);
});
