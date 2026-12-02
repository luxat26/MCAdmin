import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const read = (...p) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8').replace(/\r\n/g, '\n');

const MODULES = ['payments.js', 'payments-sections.js', 'payments-assign.js'];
const sources = Object.fromEntries(MODULES.map((m) => [m, read('public', 'js', 'admin', 'windows', m)]));
const adminHtml = read('public', 'admin.html');
const winCss = read('public', 'css', 'win98.css');

test('#190 záložka Platby: HTML, oprávnění a napojení', async (t) => {
  await t.test('tlačítko záložky existuje a je ve výchozím stavu skryté', () => {
    assert.match(adminHtml, /<button class="win-tab super-only" data-view="payments" id="tabPayments" style="display:none;">💰 Platby<\/button>/);
    assert.match(adminHtml, /<div id="view-payments" class="view-panel" style="display:\s*none;/);
  });

  await t.test('dialog přiřazení platby je v admin.html', () => {
    assert.match(adminHtml, /id="paymentAssignModalBackdrop"/);
  });

  await t.test('Pošta: tlačítka proměnných plateb (zaplaceno, doplatek, přeplatek, výpis k)', () => {
    for (const v of ['paid_amount', 'amount_due', 'overpayment', 'payments_as_of']) {
      assert.match(adminHtml, new RegExp(`onclick="insertEmailVariable\\('${v}'\\)"`), v);
    }
    assert.match(adminHtml, /💵 Zaplaceno/);
    assert.match(adminHtml, /➖ Doplatek/);
    assert.match(adminHtml, /➕ Přeplatek/);
    assert.match(adminHtml, /📅 Výpis k/);
  });

  await t.test('viditelnost záložky řídí příznak canPayments (superadmin nebo oprávnění)', () => {
    const auth = read('public', 'js', 'admin', 'windows', 'auth-session.js');
    assert.match(auth, /canPayments: isSuper \|\| !!perms\.canPayments/);
    assert.match(auth, /data-view="payments"[\s\S]{0,200}flags\.canPayments/);
  });

  await t.test('initTabs načte modul Platby', () => {
    const adminJs = read('public', 'js', 'admin.js');
    assert.match(adminJs, /if \(view === 'payments'\) loadPaymentsModule\(\);/);
  });
});

test('#190 moduly Platby: pravidla projektu', async (t) => {
  for (const [name, src] of Object.entries(sources)) {
    await t.test(`${name}: < 600 řádků a bez blokujících dialogů`, () => {
      assert.ok(src.split('\n').length < 600);
      assert.equal(/\bconfirm\s*\(/.test(src), false, 'confirm() je zakázán');
      assert.equal(/\balert\s*\(/.test(src), false, 'alert() je zakázán');
      assert.equal(/\bfetch\s*\(\s*['"`]\/api\/admin/.test(src), false, 'použij apiFetch()');
      assert.equal(src.includes('\uFFFD'), false);
    });
  }

  await t.test('používají escapeHtml, apiFetch a openModal', () => {
    assert.match(sources['payments.js'], /escapeHtml/);
    assert.match(sources['payments.js'], /apiFetch/);
    assert.match(sources['payments-assign.js'], /openModal\(MODAL_ID\)/);
    assert.match(sources['payments-assign.js'], /closeModal\(MODAL_ID\)/);
  });

  await t.test('sdílené jádro se importuje z /js/shared/payment-matching.js', () => {
    for (const name of ['payments.js', 'payments-sections.js', 'payments-assign.js']) {
      assert.match(sources[name], /from '\/js\/shared\/payment-matching\.js'/, name);
    }
  });

  await t.test('dvoukrokové vrácení importu místo confirm()', () => {
    assert.match(sources['payments-sections.js'], /Opravdu vrátit\?/);
  });

  await t.test('e-mail info: mailEligible a templateKeys v payments-sections.js', () => {
    assert.match(sources['payments-sections.js'], /mailEligible/);
    assert.match(sources['payments-sections.js'], /templateKeys/);
    assert.match(sources['payments-sections.js'], /Poslední e-mail/);
    assert.match(sources['payments-sections.js'], /pay-row-muted/);
  });

  await t.test('styl přeškrtnutých (již mailovaných) řádků v win98.css', () => {
    assert.match(winCss, /\.pay-row-muted td \{ color: #808080; \}/);
  });
});

test('#190 API: GET /js/shared/payment-matching.js vrací sdílený modul', async () => {
  const res = await fetch(`${BASE}/js/shared/payment-matching.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /javascript/);
  const served = await res.text();
  assert.equal(served, fs.readFileSync(path.join(process.cwd(), 'src', 'domain', 'payment-matching.js'), 'utf8'));
  assert.equal(/^\s*import\b/m.test(served), false, 'L0 browser modul nesmí obsahovat import');
});
