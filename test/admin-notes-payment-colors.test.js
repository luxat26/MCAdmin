import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import {
  db,
  tx,
  runMigrations,
  getAppliedMigrations,
  MIGRATIONS,
  insertRegistration,
  getRegistration,
  deleteRegistration,
  revertAuditAction,
} from '../src/db.js';
import {
  computePaymentColor,
  parsePriceNumber,
  parseTimestampMs,
} from '../src/domain/payment-status.js';
import {
  buildNoteHoverTooltipHtml,
  buildEmailHoverTooltipHtml,
} from '../public/js/admin/core/toast.js';

const PAYMENT_OVERDUE_MS = 14 * 24 * 60 * 60 * 1000; // default dueDays = 14

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie, 'Session cookie must be returned');
  return cookie;
}

test('Domain: computePaymentColor & parsePriceNumber', async (t) => {
  const nowMs = Date.parse('2026-05-20T12:00:00');

  await t.test('parsePriceNumber handles currency strings and edge values', () => {
    assert.equal(parsePriceNumber(0), 0);
    assert.equal(parsePriceNumber('0'), 0);
    assert.equal(parsePriceNumber('0 Kč'), 0);
    assert.equal(parsePriceNumber('0,00 Kč'), 0);
    assert.equal(parsePriceNumber('0 CZK'), 0);
    assert.equal(parsePriceNumber('1 700 Kč'), 1700);
    assert.equal(parsePriceNumber(''), null);
    assert.equal(parsePriceNumber(null), null);
    assert.equal(parsePriceNumber('abc'), null);
  });

  await t.test('parseTimestampMs handles empty, invalid, SQLite and ISO dates', () => {
    assert.equal(parseTimestampMs(''), null);
    assert.equal(parseTimestampMs(null), null);
    assert.equal(parseTimestampMs('not-a-date'), null);
    assert.ok(Number.isFinite(parseTimestampMs('2026-05-10 14:30:00')));
    assert.ok(Number.isFinite(parseTimestampMs('2026-05-10T14:30:00Z')));
  });

  await t.test('green for Zaplaceno (case-insensitive) or explicit 0 Kč', () => {
    assert.equal(
      computePaymentColor({ payment_status: 'Zaplaceno', total_price: '1700 Kč', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
    assert.equal(
      computePaymentColor({ payment_status: ' zaplaceno ', total_price: '1700', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '0 Kč', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: '0,00 Kč', created_at: '2026-04-01 10:00:00' }, nowMs),
      'green'
    );
  });

  await t.test('orange for unpaid within 7 days or missing/invalid created_at', () => {
    const twoDaysAgo = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString();
    const exactlySevenDaysAgo = new Date(nowMs - PAYMENT_OVERDUE_MS).toISOString();
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: twoDaysAgo }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Nedoplatek', total_price: '1700', created_at: twoDaysAgo }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: '', created_at: exactlySevenDaysAgo }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: '' }, nowMs),
      'orange'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: 'invalid-date' }, nowMs),
      'orange'
    );
  });

  await t.test('red for unpaid strictly older than 7 days (even with non-numeric total_price)', () => {
    const overSevenDays = new Date(nowMs - PAYMENT_OVERDUE_MS - 1000).toISOString();
    assert.equal(
      computePaymentColor({ payment_status: 'Čeká na platbu', total_price: '1700', created_at: overSevenDays }, nowMs),
      'red'
    );
    assert.equal(
      computePaymentColor({ payment_status: 'Nedoplatek', total_price: '1700', created_at: overSevenDays }, nowMs),
      'red'
    );
    assert.equal(
      computePaymentColor({ payment_status: '', total_price: 'zdarma', created_at: overSevenDays }, nowMs),
      'red'
    );
  });
});

test('Migration 006_internal_notes: idempotence and column presence', () => {
  const applied = getAppliedMigrations(db);
  assert.ok(applied.some((m) => m.name === '006_internal_notes'), '006_internal_notes must be recorded in schema_migrations');
  const cols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((c) => c.name));
  assert.ok(cols.has('internal_note'), 'registrations table must have internal_note column');

  // Re-running runMigrations on main DB is idempotent
  const newlyApplied = runMigrations(db, tx);
  assert.equal(newlyApplied.length, 0);

  // Fresh in-memory DB migration + re-calling up() directly is idempotent
  const memDb = new DatabaseSync(':memory:');
  const memTx = (fn) => fn();
  try {
    const first = runMigrations(memDb, memTx);
    assert.ok(first.some((m) => m.name === '006_internal_notes'));
    const mig006 = MIGRATIONS.find((m) => m.name === '006_internal_notes');
    assert.ok(mig006);
    assert.doesNotThrow(() => mig006.up(memDb));
  } finally {
    memDb.close();
  }
});

test('API: Interní poznámky & barevné rozlišení plateb', async (t) => {
  const superCookie = await devLogin('superadmin@test.local');
  const pepikCookie = await devLogin('pepik@test.local');

  // Create a deterministic read-only admin (can_edit = 0, no payment_status)
  const roEmail = `readonly-notes-${Date.now()}@test.local`;
  db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_edit, access_admin, is_test, created_at)
    VALUES (?, 'Readonly Tester', 'admin', 'active', '["first_name","last_name","email"]', 0, 1, 1, datetime('now'))
  `).run(roEmail);
  const roCookie = await devLogin(roEmail);

  const now = Date.now();
  const fmtSql = (ms) => {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  const createdIds = [];
  const paidId = insertRegistration(
    { first_name: 'ColorGreen', last_name: 'Paid', email: 'green.paid@example.com', payment_status: 'Zaplaceno', total_price: '1700' },
    { createdAt: fmtSql(now - 10 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(paidId);

  const orangeId = insertRegistration(
    { first_name: 'ColorOrange', last_name: 'Fresh', email: 'orange.fresh@example.com', payment_status: 'Čeká na platbu', total_price: '1700' },
    { createdAt: fmtSql(now - 2 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(orangeId);

  const redId = insertRegistration(
    { first_name: 'ColorRed', last_name: 'Overdue', email: 'red.overdue@example.com', payment_status: 'Čeká na platbu', total_price: '1700' },
    { createdAt: fmtSql(now - 20 * 24 * 60 * 60 * 1000) }
  );
  createdIds.push(redId);

  t.after(() => {
    for (const id of createdIds) {
      try { deleteRegistration(id); } catch {}
    }
    try { db.prepare('DELETE FROM users WHERE email = ?').run(roEmail); } catch {}
  });

  await t.test('Security: 401 unauthenticated and 403 missing X-Requested-With on internal_note PATCH', async () => {
    const unauthPatch = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ field: 'internal_note', value: 'Neoprávněná poznámka' }),
    });
    assert.equal(unauthPatch.status, 401);

    const unauthVals = await fetch(`${BASE}/api/admin/column-values`);
    assert.equal(unauthVals.status, 401);

    const noCsrfPatch = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ field: 'internal_note', value: 'Bez CSRF hlavičky' }),
    });
    assert.equal(noCsrfPatch.status, 403);
  });

  await t.test('Superadmin saves internal_note, audited in audit_log, searchable, excluded from CSV and XLSX', async () => {
    const patchRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie,
      },
      body: JSON.stringify({ field: 'internal_note', value: 'Domluvena splátka s vedoucím' }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.value, 'Domluvena splátka s vedoucím');

    // Audit log entry exists
    const auditRow = db.prepare("SELECT * FROM audit_log WHERE registration_id = ? AND field = 'internal_note' ORDER BY id DESC LIMIT 1").get(paidId);
    assert.ok(auditRow, 'Audit entry for internal_note must exist');
    assert.equal(auditRow.new_value, 'Domluvena splátka s vedoucím');

    // Search q= finds registration by internal_note
    const searchRes = await fetch(`${BASE}/api/admin/registrations?ids=${createdIds.join(',')}&q=${encodeURIComponent('splátka')}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(searchRes.status, 200);
    const searchData = await searchRes.json();
    assert.deepEqual(searchData.rows.map((r) => r.id), [paidId]);

    // Restricted admin (pepik) sees internal_note globally, but does NOT get payment_color or email preview/count (ADR-003)
    const pepikListRes = await fetch(`${BASE}/api/admin/registrations?ids=${paidId}`, {
      headers: { Cookie: pepikCookie },
    });
    assert.equal(pepikListRes.status, 200);
    const pepikList = await pepikListRes.json();
    assert.equal(pepikList.rows.length, 1);
    assert.equal(pepikList.rows[0].internal_note, 'Domluvena splátka s vedoucím');
    assert.equal(pepikList.rows[0].payment_color, undefined);
    assert.equal(pepikList.rows[0].email_count, undefined);
    assert.equal(pepikList.rows[0].email_preview, undefined);

    const pepikDetailRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      headers: { Cookie: pepikCookie },
    });
    assert.equal(pepikDetailRes.status, 200);
    const pepikDetail = await pepikDetailRes.json();
    assert.equal(pepikDetail.internal_note, 'Domluvena splátka s vedoucím');
    assert.equal(pepikDetail.payment_color, undefined);

    // Superadmin detail gets both internal_note and payment_color
    const superDetailRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(superDetailRes.status, 200);
    const superDetail = await superDetailRes.json();
    assert.equal(superDetail.internal_note, 'Domluvena splátka s vedoucím');
    assert.equal(superDetail.payment_color, 'green');

    // Read-only admin (can_edit = 0) sees internal_note globally, but CANNOT edit it (403)
    const roPatchRes = await fetch(`${BASE}/api/admin/registrations/${paidId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: roCookie,
      },
      body: JSON.stringify({ field: 'internal_note', value: 'Pokus o přepsání' }),
    });
    assert.equal(roPatchRes.status, 403);

    // CSV export must NOT include internal_note even when explicitly requested
    const csvRes = await fetch(`${BASE}/api/admin/export?format=csv&ids=${paidId}&columns=first_name,internal_note`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(!csvText.includes('Domluvena splátka s vedoucím'), 'internal_note must never be exported to CSV');
    assert.ok(!csvText.includes('internal_note'), 'internal_note column must never be exported to CSV');

    // XLSX export must NOT include internal_note even when explicitly requested
    const xlsxRes = await fetch(`${BASE}/api/admin/export?format=xlsx&ids=${paidId}&columns=first_name,internal_note`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(xlsxRes.status, 200);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);
    const ws = wb.worksheets[0];
    assert.ok(ws, 'XLSX worksheet must exist');
    const allCells = [];
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        allCells.push(String(cell.value ?? ''));
      });
    });
    assert.ok(!allCells.some((v) => v.includes('Domluvena splátka s vedoucím')), 'internal_note value must never be exported to XLSX');
    assert.ok(!allCells.some((v) => v.includes('internal_note')), 'internal_note column must never be exported to XLSX');
  });

  await t.test('PATCH { data } (card modal), POST create with internal_note, and Time-Travel revertAuditAction', async () => {
    // Card modal PATCH { data: { internal_note } }
    const modalPatchRes = await fetch(`${BASE}/api/admin/registrations/${orangeId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie,
      },
      body: JSON.stringify({ data: { internal_note: 'Poznámka z karty účastníka' } }),
    });
    assert.equal(modalPatchRes.status, 200);
    assert.equal(getRegistration(orangeId).internal_note, 'Poznámka z karty účastníka');

    const noteAudit = db.prepare("SELECT * FROM audit_log WHERE registration_id = ? AND field = 'internal_note' ORDER BY id DESC LIMIT 1").get(orangeId);
    assert.ok(noteAudit);
    const revertResult = revertAuditAction(noteAudit.id, 'qa-agent@test.local');
    assert.equal(revertResult.type, 'update');
    assert.equal(revertResult.field, 'internal_note');
    assert.equal(getRegistration(orangeId).internal_note, '');

    // POST /api/admin/registrations with internal_note (cleaned up in finally)
    const createRes = await fetch(`${BASE}/api/admin/registrations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: superCookie,
      },
      body: JSON.stringify({
        first_name: 'Karel',
        last_name: 'Novotný',
        email: `karel.note.${Date.now()}@test.local`,
        internal_note: 'Poznámka při založení',
      }),
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    try {
      assert.equal(created.registration.internal_note, 'Poznámka při založení');
    } finally {
      try { deleteRegistration(created.id); } catch {}
    }
  });

  await t.test('Superadmin gets payment_color, filters by _payment_color, and ADR-003 hides it for restricted admin', async () => {
    const idsParam = createdIds.join(',');
    const allRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(allRes.status, 200);
    const allData = await allRes.json();
    const byId = Object.fromEntries(allData.rows.map((r) => [r.id, r]));
    assert.equal(byId[paidId].payment_color, 'green');
    assert.equal(byId[orangeId].payment_color, 'orange');
    assert.equal(byId[redId].payment_color, 'red');

    // Filter only red
    const filtersRed = encodeURIComponent(JSON.stringify({ _payment_color: { values: ['red'] } }));
    const redRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}&filters=${filtersRed}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(redRes.status, 200);
    const redData = await redRes.json();
    assert.deepEqual(redData.rows.map((r) => r.id), [redId]);

    // Filter green + orange
    const filtersGO = encodeURIComponent(JSON.stringify({ _payment_color: { values: ['green', 'orange'] } }));
    const goRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}&filters=${filtersGO}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(goRes.status, 200);
    const goData = await goRes.json();
    assert.deepEqual(goData.rows.map((r) => r.id).sort((a, b) => a - b), [paidId, orangeId].sort((a, b) => a - b));

    // Restricted admin without payment_status cannot filter by _payment_color (no result instead of a wider list, #344)
    const pepikFilterRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}&filters=${filtersRed}`, {
      headers: { Cookie: pepikCookie },
    });
    assert.equal(pepikFilterRes.status, 200);
    const pepikFilterData = await pepikFilterRes.json();
    assert.deepEqual(pepikFilterData.rows, []);
    const pepikPlainRes = await fetch(`${BASE}/api/admin/registrations?ids=${idsParam}`, { headers: { Cookie: pepikCookie } });
    const pepikPlainData = await pepikPlainRes.json();
    assert.equal(pepikPlainData.rows.length, 3);
    assert.ok(pepikPlainData.rows.every((r) => r.payment_color === undefined));

    // column-values exposes _payment_color for superadmin, hides it for pepik
    const superValsRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: superCookie } });
    const superVals = await superValsRes.json();
    assert.ok(Array.isArray(superVals._payment_color));
    assert.equal(superVals._payment_color.length, 3);

    const pepikValsRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: pepikCookie } });
    const pepikVals = await pepikValsRes.json();
    assert.equal(pepikVals._payment_color, undefined);
    // Verify pageSize=5 paginates, invalid pageSize falls back to 50, and pageSize=all returns all rows on 1 page
    const extraIds = [];
    try {
      for (let i = 1; i <= 3; i++) {
        extraIds.push(insertRegistration({
          first_name: `PageExtra${i}`,
          last_name: 'Tester',
          email: `page-extra-${i}-${Date.now()}@test.local`,
        }));
      }
      const sixIdsParam = [...createdIds, ...extraIds].join(',');

      const page5Res = await fetch(`${BASE}/api/admin/registrations?ids=${sixIdsParam}&page=1&pageSize=5`, {
        headers: { Cookie: superCookie },
      });
      assert.equal(page5Res.status, 200);
      const page5Data = await page5Res.json();
      assert.equal(page5Data.page, 1);
      assert.equal(page5Data.pages, 2);
      assert.equal(page5Data.pageSize, 5);
      assert.equal(page5Data.total, 6);
      assert.equal(page5Data.rows.length, 5);

      const page5SecondRes = await fetch(`${BASE}/api/admin/registrations?ids=${sixIdsParam}&page=2&pageSize=5`, {
        headers: { Cookie: superCookie },
      });
      assert.equal(page5SecondRes.status, 200);
      const page5SecondData = await page5SecondRes.json();
      assert.equal(page5SecondData.page, 2);
      assert.equal(page5SecondData.pages, 2);
      assert.equal(page5SecondData.rows.length, 1);

      const invalidPageSizeRes = await fetch(`${BASE}/api/admin/registrations?ids=${sixIdsParam}&pageSize=notanumber`, {
        headers: { Cookie: superCookie },
      });
      assert.equal(invalidPageSizeRes.status, 200);
      const invalidPageSizeData = await invalidPageSizeRes.json();
      assert.equal(invalidPageSizeData.pageSize, 50);
      assert.equal(invalidPageSizeData.pages, 1);
      assert.equal(invalidPageSizeData.rows.length, 6);

      const pageAllRes = await fetch(`${BASE}/api/admin/registrations?ids=${sixIdsParam}&pageSize=all`, {
        headers: { Cookie: superCookie },
      });
      assert.equal(pageAllRes.status, 200);
      const pageAllData = await pageAllRes.json();
      assert.equal(pageAllData.page, 1);
      assert.equal(pageAllData.pages, 1);
      assert.equal(pageAllData.total, 6);
      assert.equal(pageAllData.rows.length, 6);
    } finally {
      for (const id of extraIds) {
        try { deleteRegistration(id); } catch {}
      }
    }
  });

  await t.test('Unit: Win98 hover popover builders (buildNoteHoverTooltipHtml & buildEmailHoverTooltipHtml) with XSS protection', () => {
    const noteHtml = buildNoteHoverTooltipHtml('Pozor <script>alert(1)</script>\r\nDruhý řádek', true);
    assert.ok(noteHtml.includes('win-hover-tooltip-header'));
    assert.ok(noteHtml.includes('💬 Poznámka'));
    assert.ok(noteHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;<br>Druhý řádek'));
    assert.equal(noteHtml.includes('Kliknutím'), false);
    assert.equal(noteHtml.includes('win-hover-tooltip-footer'), false);
    assert.equal(noteHtml.includes('<script>'), false);

    const emptyNoteHtml = buildNoteHoverTooltipHtml('', false);
    assert.ok(emptyNoteHtml.includes('Bez poznámky.'));
    assert.equal(emptyNoteHtml.includes('Kliknutím'), false);

    const emptyEmailHtml = buildEmailHoverTooltipHtml({ email_count: 0, email_preview: [] });
    assert.ok(emptyEmailHtml.includes('✉️ Pošta (0)'));
    assert.ok(emptyEmailHtml.includes('Žádný odeslaný e-mail.'));
    assert.equal(emptyEmailHtml.includes('Kliknutím'), false);
    assert.equal(emptyEmailHtml.includes('win-hover-tooltip-footer'), false);

    const emailHtml = buildEmailHoverTooltipHtml({
      email_count: 5,
      email_preview: [
        { subject: 'Pokyn <img src=x>', sent_at: '22.11.2026', simulated: true },
      ],
    });
    assert.ok(emailHtml.includes('✉️ Pošta (5)'));
    assert.ok(emailHtml.includes('Pokyn &lt;img src=x&gt;'));
    assert.ok(emailHtml.includes('Simulace'));
    assert.ok(emailHtml.includes('… a dalších 4'));
  });

  await t.test('Static HTML/JS/CSS/Sync verification for AC1, AC2, AC3, AC4, Win98 Hover Popovers, Tab 7, PageSize All & Clean UI Copy', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    assert.ok(!html.includes('id="btnOpenCardToolbar"'), 'Detail button should be removed');
    assert.ok(!html.includes('id="btnMailFiltered"'), 'E-mail button in Registrace toolbar should be removed');
    assert.ok(html.includes('id="registrationsSwitchesBar"'), 'Switches bar should be present');
    assert.ok(html.includes('id="switchShowNotes"'), 'Notes switch should be present');
    assert.ok(html.includes('id="switchPaymentColors"'), 'Payment colors switch should be present');
    assert.equal(html.includes('id="internalNoteModalBackdrop"'), false, 'Obsolete quick internal note modal must be removed');
    assert.ok(html.includes('<option value="all">Vše</option>'), 'pageSizeSelect must include option value="all" Vše');
    assert.ok(html.includes('id="m_internal_note"'), 'Internal note textarea in participant modal Tab 7 should be present');
    assert.ok(html.includes('🛡️ Vynechat duplicity<'), 'Email duplicate checkbox should have clean concise label');
    assert.equal(html.includes('Zaškrtnutím vlevo zvolíte'), false, 'Column modal instructional banner must be removed');
    assert.equal(html.includes('globální v programu, nesynchronizuje se do Sheets'), false, 'Tab 7 note hint must be removed');
    assert.equal(html.includes('id="smtpPassHint"'), false, 'Verbose SMTP password hint box must be removed');
    assert.ok(html.includes('👁️ Sloupce a filtry'), 'Column modal title must be shortened');
    const cssVerMatch = html.match(/\/css\/win98\.css\?v=(\d+)/);
    assert.ok(cssVerMatch && Number(cssVerMatch[1]) >= 36, 'admin.html must bump win98.css cache-buster to at least v=36');
    const coreVerMatch = html.match(/\/js\/admin\/core\/index\.js\?v=(\d+)/);
    assert.ok(coreVerMatch && Number(coreVerMatch[1]) >= 36, 'admin.html must bump core/index.js cache-buster to at least v=36');
    const adminJsVerMatch = html.match(/\/js\/admin\.js\?v=(\d+)/);
    assert.ok(adminJsVerMatch && Number(adminJsVerMatch[1]) >= 36, 'admin.html must bump admin.js cache-buster to at least v=36');

    const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
    const indexCssMatch = indexHtml.match(/\/css\/win98\.css\?v=(\d+)/);
    assert.ok(indexCssMatch && Number(indexCssMatch[1]) >= 35, 'index.html must bump win98.css cache-buster to at least v=35');
    for (const label of ['Popisek pole:', 'Sekce:', 'Možnosti:', 'Placeholder:']) {
      assert.ok(indexHtml.includes(label), `index.html must contain simplified label ${label}`);
    }
    assert.equal(indexHtml.includes('(odstavec)'), false, 'index.html must remove verbose option hints');
    assert.equal(indexHtml.includes('Zadejte jednotlivé položky pod sebe'), false, 'index.html must remove verbose options helper');

    const adminJs = ['admin.js', 'admin/windows/registrations-grid.js', 'admin/windows/column-filters-modal.js']
      .map((rel) => fs.readFileSync(path.join(process.cwd(), 'public', 'js', rel), 'utf8')).join('\n');
    assert.ok(adminJs.includes("const TABLE_SWITCHES_STORAGE_KEY = 'mc_admin_switches_v1'"));
    assert.ok(adminJs.includes('const defaults = { showNotes: false, paymentColors: false, showEmails: false, showLiveMail: false }'));
    assert.ok(adminJs.includes('window.toggleTableSwitch = toggleTableSwitch'));
    assert.ok(adminJs.includes('window.openInternalNoteModal = openInternalNoteModal'));
    const formModalJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'form-modal.js'), 'utf8');
    assert.ok(formModalJs.includes("openRecordEditModal(recordId, 'modal-sec-notes-mail', { focusNote: true })"));
    assert.ok(adminJs.includes('showRegistrationHoverTooltip'));
    assert.ok(adminJs.includes('data-win-tooltip="note"'));
    assert.ok(adminJs.includes('data-win-tooltip="email"'));
    assert.equal(adminJs.includes('smtpPassHint'), false, 'Orphaned smtpPassHint reference must be removed from admin.js');
    for (const lbl of ['🟢 Zaplaceno', '🟠 Nezaplaceno (do splatnosti)', '🔴 Nezaplaceno (po splatnosti)']) {
      assert.ok(adminJs.includes(lbl), `admin.js PAYMENT_COLOR_OPTIONS must include ${lbl}`);
    }
    assert.equal(adminJs.includes('Zaškrtněte konkrétní hodnoty, které chcete v pohledu zobrazit'), false, 'Checklist instructional hint must be removed');
    assert.ok(!/class="note-col-cell"[\s\S]{0,250}title="/.test(adminJs), '.note-col-cell must not have native title attribute');
    assert.ok(!/class="email-count-badge[^"]*"[\s\S]{0,250}title="/.test(adminJs), '.email-count-badge must not have native title attribute');
    assert.ok(!/class="note-inline-btn"[^>]*title="/.test(adminJs), '.note-inline-btn must not have native title attribute');
    assert.ok(!/class="note-add-btn"[^>]*title="/.test(adminJs), '.note-add-btn must not have native title attribute');
    for (const deadFn of ['closeInternalNoteModal', 'clearInternalNoteTextarea', 'saveInternalNoteModal']) {
      assert.equal(adminJs.includes(deadFn), false, `Dead quick-note modal handler ${deadFn} must be removed`);
    }
    assert.ok(adminJs.includes('colFilterPaymentColorSection'));
    assert.ok(formModalJs.includes('data.internal_note = noteInput.value.trim()'));

    const win98Css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8');
    for (const cls of ['.win-switches-bar', '.note-inline-btn', '.note-add-btn', '.row-pay-green', '.row-pay-orange', '.row-pay-red', '.win-hover-tooltip']) {
      assert.ok(win98Css.includes(cls), `win98.css must style ${cls}`);
    }
    assert.equal(win98Css.includes('.win-hover-tooltip-footer'), false, 'Unused .win-hover-tooltip-footer CSS rule must be removed');

    for (const rel of [
      'src/sheets.js',
      'src/services/sheets-client.js',
      'src/services/sheets-views.js',
    ]) {
      const sheetsJs = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.ok(!sheetsJs.includes('internal_note'), `${rel} must never reference internal_note`);
    }
  });
});
