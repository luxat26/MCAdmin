import test from 'node:test';
import assert from 'node:assert/strict';
import { db, allForms, getForm, getFormBySlug } from '../src/db.js';
import { FIELDS } from '../src/fields.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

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

  await t.test('Desktop icons a titulky oken jsou sjednocené (v1.9.0)', async () => {
    const fs = await import('node:fs');
    const indexHtml = fs.readFileSync('public/index.html', 'utf-8').replace(/\r\n/g, '\n');
    const adminHtml = fs.readFileSync('public/admin.html', 'utf-8').replace(/\r\n/g, '\n');
    const adminJs = ['public/js/admin.js', 'public/js/admin/windows/auth-session.js', 'public/js/admin/windows/forms-manager.js']
      .map((p) => fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')).join('\n');
    const formJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)]
      .map((p) => fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')).join('\n');

    // 1. Název ikony na ploše je v obou souborech "Formulář a studio"
    assert.ok(indexHtml.includes('<span>Formulář a studio</span>'), 'index.html musí mít ikonu Formulář a studio');
    assert.ok(adminHtml.includes('<span>Formulář a studio</span>'), 'admin.html musí mít ikonu Formulář a studio');
    assert.ok(!adminHtml.includes('id="desktopIconReg" style="text-decoration:none;" title="Přejít do studia registračního formuláře">\n        <div class="icon-img">📝</div>\n        <span>Registrace</span>'), 'admin.html nesmí mít starý název Registrace na ploše');

    // 2. Žádná ikona na ploše nemá natvrdo třídu "selected"
    assert.ok(!indexHtml.includes('class="desktop-icon selected"'), 'index.html nesmí mít hardcoded selected');
    assert.ok(!adminHtml.includes('class="desktop-icon selected"'), 'admin.html nesmí mít hardcoded selected');

    // 3. Form studio layout nemá rozbitý flex (tlačítko pro novou otázku existuje a je správně uzavřené)
    assert.ok(indexHtml.includes('➕ Nová otázka\n              </button>\n            </div>'), 'Tlačítko Nová otázka v index.html musí mít správně uzavřené obalující divy');
    assert.ok(indexHtml.includes('id="builderFieldsTable"'), 'builderFieldsTable musí existovat');

    // 4. Titulky oken na obou stranách zobrazují pouze čistý název modulu (bez jména uživatele)
    assert.ok(adminJs.includes("adminTitleEl.textContent = 'Administrativa'"), 'admin.js musí nastavovat čistý titulek Administrativa');
    assert.ok(adminJs.includes("titleEl.textContent = 'Databáze'"), 'admin.js musí nastavovat čistý titulek Databáze');
    assert.ok(formJs.includes("titleEl.textContent = 'Formulář a studio'"), 'form.js musí nastavovat čistý titulek Formulář a studio');
    assert.ok(formJs.includes("titleEl.textContent = 'Databáze'"), 'form.js musí nastavovat čistý titulek Databáze');
    assert.equal(adminJs.includes('Administrativa - ${'), false, 'admin.js nesmí přidávat jméno do titulku Administrativa');
    assert.equal(adminJs.includes('Databáze - ${'), false, 'admin.js nesmí přidávat jméno do titulku Databáze');
    assert.equal(formJs.includes('Formulář a studio - ${'), false, 'form.js nesmí přidávat jméno do titulku Formulář a studio');
    assert.equal(formJs.includes('Databáze - ${'), false, 'form.js nesmí přidávat jméno do titulku Databáze');
    assert.ok(adminHtml.includes('<span id="kioskAdminWindowTitle">NFC Kiosek</span>'), 'admin.html musí mít čistý titulek NFC Kiosek');

    // 5. Form Studio načítá form.js jako ES modul a zobrazuje okno uživatele + odhlášení na ploše
    const formVerMatch = indexHtml.match(/<script type="module" src="\/js\/form\.js\?v=(\d+)"><\/script>/);
    assert.ok(formVerMatch && Number(formVerMatch[1]) >= 33, 'index.html musí načítat form.js jako type="module" s ?v >= 33');
    assert.ok(indexHtml.includes('id="studioDesktopUserWindow"'), 'index.html musí mít #studioDesktopUserWindow');
    assert.ok(indexHtml.includes('id="studioDesktopUserBadge"'), 'index.html musí mít #studioDesktopUserBadge');
    assert.ok(indexHtml.includes('id="studioDesktopUserRole"'), 'index.html musí mít #studioDesktopUserRole');
    assert.ok(indexHtml.includes('href="/auth/logout?redirect=1" class="desktop-icon" id="studioDesktopIconLogout"'), 'index.html musí mít odkaz odhlášení #studioDesktopIconLogout');
  });

  await t.test('Rozvržení steps a detailní editor otázek s mazáním (v2.0.0)', async () => {
    const fs = await import('node:fs');
    const indexHtml = fs.readFileSync('public/index.html', 'utf-8').replace(/\r\n/g, '\n');
    const formJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)]
      .map((p) => fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')).join('\n');

    // 1. Volba "Jedna přehledná stránka pod sebou" byla zcela odstraněna
    assert.ok(!indexHtml.includes('Jedna přehledná stránka pod sebou'), 'Volba Jedna přehledná stránka nesmí nikde v HTML existovat');
    assert.ok(!indexHtml.includes('id="builderLayoutMode"'), 'id="builderLayoutMode" select byl odstraněn');
    assert.ok(!indexHtml.includes('id="pubNewFormLayout"'), 'id="pubNewFormLayout" select byl odstraněn');

    // 2. Modální dialog pro úpravu otázek existuje v HTML
    assert.ok(indexHtml.includes('id="editFieldModalBackdrop"'), 'Dialog editFieldModalBackdrop musí existovat');
    assert.ok(indexHtml.includes('id="editFieldLabel"'), 'editFieldLabel musí existovat');
    assert.ok(indexHtml.includes('id="editFieldGroup"'), 'editFieldGroup musí existovat');
    assert.ok(indexHtml.includes('id="editFieldType"'), 'editFieldType musí existovat');
    assert.ok(indexHtml.includes('id="editFieldOptions"'), 'editFieldOptions musí existovat');
    assert.ok(indexHtml.includes('id="editFieldDeleteBtn"'), 'editFieldDeleteBtn musí existovat');

    // 3. Tabulka má sloupec Akce s tlačítky ✏️ a 🗑️
    assert.ok(indexHtml.includes('>Akce</th>'), 'Hlavička tabulky musí mít sloupec Akce');
    assert.ok(formJs.includes('openEditFieldModal'), 'form.js musí obsahovat openEditFieldModal');
    assert.ok(formJs.includes('deleteFieldFromBuilder'), 'form.js musí obsahovat deleteFieldFromBuilder');

    // 4. API ověření: Dynamické přetížení vlastností pole (typ, sekce, možnosti výběru) v GET /api/forms/:slug
    const { updateForm, getForm } = await import('../src/db.js');
    const formBefore = getForm(1);
    const origCfg = formBefore.fieldsConfig || {};

    try {
      // Nastavíme testovací přetížení pro pole tshirt_size
      const testCfg = {
        ...origCfg,
        tshirt_size: {
          enabled: true,
          required: true,
          label: 'Testovací Tričko 2026',
          group: 'catering',
          type: 'select',
          options: ['Malé (S)', 'Střední (M)', 'Velké (L)'],
          placeholder: 'Zvolte si velikost',
        },
        allergies: {
          deleted: true,
          enabled: false,
        },
      };
      updateForm(1, { fieldsConfig: testCfg });

      const res = await fetch(`${BASE}/api/forms/hlavni-2026`);
      assert.equal(res.status, 200);
      const data = await res.json();

      // layout_mode je steps
      assert.equal(data.layout_mode, 'steps');

      // tshirt_size má přetížené vlastnosti
      const tshirt = data.fields.find((f) => f.key === 'tshirt_size');
      assert.ok(tshirt, 'tshirt_size musí být ve fields');
      assert.equal(tshirt.label, 'Testovací Tričko 2026');
      assert.equal(tshirt.group, 'catering');
      assert.deepEqual(tshirt.options, ['Malé (S)', 'Střední (M)', 'Velké (L)']);

      // allergies je smazané (deleted: true) -> nesmí být v aktivních fields
      const allergies = data.fields.find((f) => f.key === 'allergies');
      assert.equal(allergies, undefined, 'Smazané pole nesmí být v aktivních fields');
    } finally {
      // Úklid po testu: vrátíme původní konfiguraci
      updateForm(1, { fieldsConfig: origCfg });
    }
  });

  await t.test('Rozšířený editor možností, řazení kategorií a mapa ubytování (v2.1.0)', async (t2) => {
    const fs = await import('node:fs');
    const indexHtml = fs.readFileSync('public/index.html', 'utf-8').replace(/\r\n/g, '\n');
    const formJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)]
      .map((p) => fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')).join('\n');
    const win98Css = fs.readFileSync('public/css/win98.css', 'utf-8').replace(/\r\n/g, '\n');

    await t2.test('Editor možností má velký textarea (rows=6), monospace a živé počítadlo', () => {
      assert.ok(indexHtml.includes('id="editFieldOptionsCount"'), 'HTML musí obsahovat počítadlo #editFieldOptionsCount');
      assert.ok(indexHtml.includes('id="editFieldOptions" class="win-textarea" rows="6"'), 'Textarea musí mít rows="6"');
      assert.ok(indexHtml.includes('min-height: 140px; font-family: monospace;'), 'Textarea musí mít min-height 140px a monospace font');
      assert.ok(formJs.includes('updateOptionsCounter'), 'form.js musí obsahovat updateOptionsCounter');
      assert.ok(formJs.includes("rawOpts.includes('\\n') ? rawOpts.split('\\n') : rawOpts.split(',')"), 'form.js musí podporovat oddělení novým řádkem i čárkou');
    });

    await t2.test('Kategorie v zobrazení Všechna pole jsou řazeny striktně 1 -> 2 -> 3 -> 4 -> 5 -> 6', () => {
      assert.ok(formJs.includes('CATEGORY_ORDER'), 'form.js musí definovat CATEGORY_ORDER pro řazení skupin');
      assert.ok(formJs.includes('fields.sort'), 'form.js musí řadit pole dle CATEGORY_ORDER');

      // Simulace mapování kategorií
      const CATEGORY_ORDER = {
        personal: 10, address: 11, casd: 12, event: 13,
        accommodation: 20, logistics: 21,
        catering: 30,
        workshops: 40, groups: 41,
        finance: 50, discounts: 51, merch: 52, volunteer: 53,
        emergency: 60, other: 61,
      };

      const sortedFields = [...FIELDS].sort((a, b) => {
        const orderA = CATEGORY_ORDER[a.group] ?? 99;
        const orderB = CATEGORY_ORDER[b.group] ?? 99;
        return orderA - orderB;
      });

      // Ověříme, že ubytování (20) je až po osobních údajích (10-13) a před stravou (30)
      const personalIdx = sortedFields.findIndex((f) => f.group === 'personal');
      const accIdx = sortedFields.findIndex((f) => f.group === 'accommodation');
      const cateringIdx = sortedFields.findIndex((f) => f.group === 'catering');
      const wsIdx = sortedFields.findIndex((f) => f.group === 'workshops');
      const financeIdx = sortedFields.findIndex((f) => f.group === 'finance' || f.group === 'discounts');

      assert.ok(personalIdx < accIdx, 'Osobní údaje musí být před ubytováním');
      assert.ok(accIdx < cateringIdx, 'Ubytování musí být před stravou');
      assert.ok(cateringIdx < wsIdx, 'Strava musí být před workshopy');
      assert.ok(wsIdx < financeIdx, 'Workshopy musí být před financemi');
    });

    await t2.test('Interaktivní mapa ubytování je implementována v HTML, CSS a JS pro Form Studio', async () => {
      // 1. HTML prvky pro mapu v builderu i testovacím vyplnění
      assert.ok(indexHtml.includes('id="builderAccommodationBox"'), 'index.html musí mít #builderAccommodationBox');
      assert.ok(indexHtml.includes('id="builderAccommodationPickerRoot"'), 'index.html musí mít #builderAccommodationPickerRoot');
      assert.ok(indexHtml.includes('id="toggleBuilderMapBtn"'), 'index.html musí mít tlačítko #toggleBuilderMapBtn');
      assert.ok(formJs.includes('internalAccommodationPickerRoot'), 'form.js musí generovat a ovládat #internalAccommodationPickerRoot');

      // 2. CSS třídy pro retro Win98 vizualizaci pokojů a lůžek
      assert.ok(win98Css.includes('.acc-house-tile'), 'win98.css musí obsahovat .acc-house-tile');
      assert.ok(win98Css.includes('.acc-rooms-canvas'), 'win98.css musí obsahovat .acc-rooms-canvas');
      assert.ok(win98Css.includes('.acc-room-card'), 'win98.css musí obsahovat .acc-room-card');
      assert.ok(win98Css.includes('.acc-bed-arch'), 'win98.css musí obsahovat .acc-bed-arch');

      // 3. JS funkce pro interakci s lůžky a domy
      assert.ok(formJs.includes('loadInternalAccommodation'), 'form.js musí mít loadInternalAccommodation');
      assert.ok(formJs.includes('selectInternalBed'), 'form.js musí mít selectInternalBed');
      assert.ok(formJs.includes('toggleBuilderAccommodationMap'), 'form.js musí mít toggleBuilderAccommodationMap');

      // 4. Endpoint /api/forms/:slug/rooms vrací kompletní data pro mapu
      const res = await fetch(`${BASE}/api/forms/hlavni-2026/rooms`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(Array.isArray(data.houses), 'Odpověď musí obsahovat pole houses');
      assert.ok(data.houses.length >= 3, 'Musí existovat alespoň 3 ubytovací objekty');
      const matejcka = data.houses.find((h) => h.id === 'matejcka');
      assert.ok(matejcka, 'Objekt DM Matějčka musí existovat');
      assert.ok(matejcka.rooms.length > 0, 'Matějčka musí mít pokoje');
      assert.ok(matejcka.rooms[0].beds.length > 0, 'Pokoj musí mít lůžka');
    });
  });

  await t.test('Červené zvýraznění označeného pokoje a plynulá změna lůžka (v2.2.0)', async (t3) => {
    const fs = await import('node:fs');
    const formJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)]
      .map((p) => fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')).join('\n');
    const win98Css = fs.readFileSync('public/css/win98.css', 'utf-8').replace(/\r\n/g, '\n');

    await t3.test('CSS obsahuje definice pro červeně označený pokoj a lůžko', () => {
      assert.ok(win98Css.includes('.acc-room-card.card-selected-red'), 'win98.css musí obsahovat třídu .acc-room-card.card-selected-red');
      assert.ok(win98Css.includes('.acc-room-badge.badge-selected-red'), 'win98.css musí obsahovat .acc-room-badge.badge-selected-red');
      assert.ok(win98Css.includes('.acc-bed-arch.selected.selected-red'), 'win98.css musí obsahovat .acc-bed-arch.selected.selected-red');
      assert.ok(win98Css.includes('border: 2px solid #cc0000'), 'Označený pokoj musí mít červené orámování');
    });

    await t3.test('JS kód Form Studia aplikuje pravidlo červeného pokoje a pamatuje si původní lůžko účastníka', () => {
      assert.ok(formJs.includes('card-selected-red'), 'form.js musí přidávat třídu card-selected-red');
      assert.ok(formJs.includes('badge-selected-red'), 'form.js musí vykreslovat odznak badge-selected-red');
      assert.ok(formJs.includes('📍 Označený pokoj'), 'form.js musí mít štítek 📍 Označený pokoj');
      assert.ok(formJs.includes('editOriginalBed'), 'form.js musí sledovat editOriginalBed');
      assert.ok(formJs.includes('isOwnOriginalBed'), 'form.js musí umožnit návrat na původní lůžko');
    });
  });
});

