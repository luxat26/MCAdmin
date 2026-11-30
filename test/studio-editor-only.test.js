// Issue #170 (ticket #14) – Form Studio je jen editor formuláře:
// bez režimů Náhled / Podle ID, bez duplicitního okna Databáze, sjednocené UI bez inline stylů.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (...parts) => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8').replace(/\r\n/g, '\n');

test('Issue #170 – Form Studio jen editor', async (t) => {
  const indexHtml = read('public', 'index.html');
  const formJs = read('public', 'js', 'form.js');
  const studioJs = ['public/js/form.js', ...fs.readdirSync('public/js/form').map((n) => `public/js/form/${n}`)]
    .map((p) => read(p)).join('\n');
  const css = read('public', 'css', 'win98.css');

  await t.test('režimy Náhled / Podle ID a testovací formulář jsou pryč', () => {
    for (const id of ['modeBuilderBtn', 'modeFillBtn', 'modeEditBtn', 'editModeBar', 'editRecordIdInput', 'tabBar', 'regForm', 'dynamicFormBody', 'formIdHidden', 'submitBtn']) {
      assert.equal(indexHtml.includes(`id="${id}"`), false, `index.html nesmí obsahovat #${id}`);
    }
    assert.equal(fs.existsSync('public/js/form/test-fill-mode.js'), false, 'test-fill-mode.js musí být odstraněn');
    for (const sym of ['switchFormMode', 'loadRecordById', 'clearEditRecord', 'submitForm', 'renderInternalDynamicForm', 'currentMode', 'editModeId', 'applyRecordAccommodation', 'internalAccommodationPickerRoot']) {
      assert.equal(studioJs.includes(sym), false, `Form Studio JS nesmí obsahovat ${sym}`);
    }
    assert.ok(indexHtml.includes('id="builderModeView"'), 'editor #builderModeView zůstává');
  });

  await t.test('editor je vidět hned a uživatel bez práva upravovat šablonu jde do /admin', () => {
    assert.doesNotMatch(indexHtml, /id="builderModeView"[^>]*display:\s*none/, 'editor nesmí být po načtení skrytý');
    assert.match(formJs, /if \(!hasStudioManagePerm\(\)\)[\s\S]{0,300}showActionToast\([\s\S]{0,300}\/admin/, 'bez hasStudioManagePerm() přesměrovat na /admin s toastem');
    assert.ok(formJs.includes('renderFormBuilder'), 'boot musí vykreslit editor');
    const authSession = read('public', 'js', 'admin', 'windows', 'auth-session.js');
    assert.ok(authSession.includes("setVisibleFlex('desktopIconReg', flags.accessStudio && flags.canManageStudio)"), 'ikona studia na ploše jen s právem upravovat šablonu');
  });

  await t.test('duplicitní okno Databáze ve studiu je nahrazeno odkazem na /databases', () => {
    assert.equal(fs.existsSync('public/js/form/forms-history-modal.js'), false, 'forms-history-modal.js musí být odstraněn');
    for (const id of ['publicFormsModalBackdrop', 'publicCreateFormModalBackdrop', 'pubRenameFormBox', 'publicFormsTable']) {
      assert.equal(indexHtml.includes(`id="${id}"`), false, `index.html nesmí obsahovat #${id}`);
    }
    assert.ok(indexHtml.includes('href="/databases" class="desktop-icon" id="studioDesktopIconDatabases"'), 'ikona Databáze vede na /databases');
    const kbd = read('public', 'js', 'admin', 'core', 'keyboard-nav.js');
    assert.equal(/pubRenameForm|publicFormsTable|editRecordIdInput/.test(kbd), false, 'keyboard-nav.js nesmí odkazovat na odebrané prvky studia');
    const formsManager = read('public', 'js', 'admin', 'windows', 'forms-manager.js');
    assert.equal(formsManager.includes('&mode=builder'), false, 'odkaz z adminu do studia už nepředává ?mode=');
  });

  await t.test('sjednocené UI: jedna horní lišta, bez <style> a inline stylů v okně studia', () => {
    assert.equal(/<style[\s>]/.test(indexHtml), false, 'index.html nesmí mít vlastní <style> – styly patří do win98.css');
    assert.ok(/<body class="studio-page"/.test(indexHtml), 'body má třídu studio-page');
    const start = indexHtml.indexOf('id="appWindow"');
    const end = indexHtml.indexOf('<!-- Modal: Přidat vlastní otázku -->');
    assert.ok(start > 0 && end > start, 'okno studia je v index.html');
    const appWindow = indexHtml.slice(start, end);
    assert.equal(/\sstyle="/.test(appWindow), false, 'okno studia nesmí mít inline style=""');
    assert.equal((appWindow.match(/class="(?:[^"]*\s)?studio-topbar(?:\s[^"]*)?"/g) || []).length, 1, 'právě jedna horní lišta .studio-topbar');
    for (const id of ['formSelector', 'participantShareUrl', 'quickStatusToggleBtn']) {
      const topbar = appWindow.slice(appWindow.indexOf('studio-topbar'), appWindow.indexOf('id="builderModeView"'));
      assert.ok(topbar.includes(`id="${id}"`), `horní lišta obsahuje #${id}`);
    }
    assert.ok(css.includes('.studio-page .studio-topbar'), 'win98.css obsahuje styly horní lišty studia');
    assert.ok(css.includes('.studio-page .form-grid'), 'win98.css obsahuje mřížku editoru studia');
  });

  await t.test('/ už nepřesměrovává ?edit= / ?mode= do studia, ?form= ano', async () => {
    const formRes = await fetch(`${BASE}/?form=hlavni-2026`, { redirect: 'manual' });
    assert.equal(formRes.status, 302);
    assert.equal(formRes.headers.get('location'), '/studio?form=hlavni-2026');
    for (const qs of ['?edit=5', '?mode=fill']) {
      const res = await fetch(`${BASE}/${qs}`, { redirect: 'manual' });
      assert.equal(res.status, 200, `/${qs} musí vracet plochu (200)`);
      assert.ok((await res.text()).includes('id="desktopArea"'), `/${qs} musí vracet admin.html`);
    }
  });
});
