import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  NO_CHIP_TEXT_COLUMNS,
  TEXT_FILTER_MODES,
  extractIsoDate,
  getColumnFilterKind,
  normalizeRangeEntry,
  isColumnFilterActive,
  matchesColumnFilter,
  buildColumnFilterMetadata,
} from '../src/domain/column-filters.js';
import { syncCustomFields, COLUMN_BY_KEY } from '../src/fields.js';
import { matchesViewFilters } from '../src/sheets.js';
import { insertRegistration, deleteRegistration } from '../src/db.js';
import {
  dateToDayIndex,
  dayIndexToDate,
  formatDateCz,
  formatDateShortCz,
  normalizeNumericRanges,
  computeNextSegmentGap,
  mountMultiRangeSlider,
} from '../public/js/admin/core/multi-range-slider.js';
import {
  getClientFilterKind,
  normalizeClientFiltersState,
  buildActiveFiltersPayload,
  formatClientFilterSummary,
  renderExpandedColumnFilterPanel,
} from '../public/js/admin/core/filter-controls.js';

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

test('Domain: src/domain/column-filters.js pure filtering and metadata', async (t) => {
  const fixedNow = new Date('2026-06-15T12:00:00Z');

  await t.test('extractIsoDate validates ISO dates, datetimes, Czech D.M.YYYY and rejects invalid calendar dates', () => {
    assert.equal(extractIsoDate('2026-03-10'), '2026-03-10');
    assert.equal(extractIsoDate('2026-03-10 14:25:30'), '2026-03-10');
    assert.equal(extractIsoDate('2026-03-10T08:15:00Z'), '2026-03-10');
    assert.equal(extractIsoDate('5.3.2026'), '2026-03-05');
    assert.equal(extractIsoDate('05. 12. 2025'), '2025-12-05');
    assert.equal(extractIsoDate('2026-02-30'), null);
    assert.equal(extractIsoDate('31.04.2026'), null);
    assert.equal(extractIsoDate(''), null);
    assert.equal(extractIsoDate(null), null);
  });

  await t.test('getColumnFilterKind resolves date_range, number_range, categorical, text and custom fields', () => {
    assert.equal(getColumnFilterKind('created_at'), 'date_range');
    assert.equal(getColumnFilterKind('birth_date'), 'date_range');
    assert.equal(getColumnFilterKind('total_price'), 'number_range');
    assert.equal(getColumnFilterKind('gender'), 'categorical');
    assert.equal(getColumnFilterKind('accommodation'), 'categorical');
    assert.equal(getColumnFilterKind('city'), 'text');
    assert.equal(getColumnFilterKind('email'), 'text');

    try {
      syncCustomFields([
        { key: 'custom_arrival_date', label: 'Příjezd', type: 'date' },
        { key: 'custom_score', label: 'Body', type: 'number' },
      ]);
      assert.equal(getColumnFilterKind('custom_arrival_date'), 'date_range');
      assert.equal(getColumnFilterKind('custom_score'), 'number_range');
    } finally {
      syncCustomFields([]);
    }
  });

  await t.test('normalizeRangeEntry fills single bound and orders from <= to', () => {
    assert.deepEqual(normalizeRangeEntry({ from: '2026-03-15', to: '2026-03-10' }, 'date_range'), {
      from: '2026-03-10',
      to: '2026-03-15',
    });
    assert.deepEqual(normalizeRangeEntry({ from: '10.3.2026' }, 'date_range'), {
      from: '2026-03-10',
      to: '2026-03-10',
    });
    assert.deepEqual(normalizeRangeEntry({ from: 25, to: 15 }, 'date_range', 'age'), {
      from: 15,
      to: 25,
    });
    assert.deepEqual(normalizeRangeEntry({ from: '1 700 Kč', to: '500' }, 'number_range'), {
      from: 500,
      to: 1700,
    });
    assert.equal(normalizeRangeEntry({ from: '', to: '' }, 'number_range'), null);
  });

  await t.test('isColumnFilterActive detects active vs inactive shapes', () => {
    assert.equal(isColumnFilterActive('city', null), false);
    assert.equal(isColumnFilterActive('city', {}), false);
    assert.equal(isColumnFilterActive('city', { text: '   ', values: [], ranges: [] }), false);
    assert.equal(isColumnFilterActive('city', { text: 'Brno' }), true);
    assert.equal(isColumnFilterActive('city', { values: ['Brno'] }), true);
    assert.equal(isColumnFilterActive('city', { mode: 'empty' }), true);
    assert.equal(isColumnFilterActive('city', { mode: 'not_empty' }), true);
    assert.equal(isColumnFilterActive('created_at', { ranges: [{ from: '2026-03-10', to: '2026-03-12' }] }), true);
    assert.equal(isColumnFilterActive('total_price', { includeEmpty: true }), true);
    assert.equal(isColumnFilterActive('gender', ['Žena']), true);
  });

  await t.test('matchesColumnFilter handles multi-range OR dates, birth_date age/date, total_price, and includeEmpty', () => {
    const r1 = { created_at: '2026-03-11 09:30:00', birth_date: '2008-05-01', total_price: '1 700 Kč' }; // age 18
    const r2 = { created_at: '2026-03-16 18:00:00', birth_date: '2000-08-01', total_price: '0 Kč' }; // age 25
    const r3 = { created_at: '2026-03-25 10:00:00', birth_date: '', total_price: '' };

    const multiDateFilter = {
      ranges: [
        { from: '2026-03-10', to: '2026-03-12' },
        { from: '2026-03-15', to: '2026-03-18' },
      ],
    };
    assert.equal(matchesColumnFilter(r1, 'created_at', multiDateFilter, fixedNow), true);
    assert.equal(matchesColumnFilter(r2, 'created_at', multiDateFilter, fixedNow), true);
    assert.equal(matchesColumnFilter(r3, 'created_at', multiDateFilter, fixedNow), false);

    // Age mode (15..18 OR 25..30)
    const ageFilter = {
      rangeMode: 'age',
      ranges: [{ from: 15, to: 18 }, { from: 25, to: 30 }],
      includeEmpty: false,
    };
    assert.equal(matchesColumnFilter(r1, 'birth_date', ageFilter, fixedNow), true);
    assert.equal(matchesColumnFilter(r2, 'birth_date', ageFilter, fixedNow), true);
    assert.equal(matchesColumnFilter(r3, 'birth_date', ageFilter, fixedNow), false);
    assert.equal(matchesColumnFilter(r3, 'birth_date', { ...ageFilter, includeEmpty: true }, fixedNow), true);

    // Number range + empty-only
    assert.equal(matchesColumnFilter(r1, 'total_price', { ranges: [{ from: 500, to: 1700 }] }), true);
    assert.equal(matchesColumnFilter(r2, 'total_price', { ranges: [{ from: 500, to: 1700 }] }), false);
    assert.equal(matchesColumnFilter(r3, 'total_price', { ranges: [], includeEmpty: true }), true);
    assert.equal(matchesColumnFilter(r1, 'total_price', { ranges: [], includeEmpty: true }), false);
  });

  await t.test('matchesColumnFilter handles smart text modes, comma-separated OR terms, chips and legacy formats', () => {
    assert.ok(TEXT_FILTER_MODES.includes('starts_with'));
    const rBrno = { city: 'Brno-Královo Pole', email: 'a@example.com', gender: 'Žena' };
    const rPraha = { city: 'Praha 4', email: 'b@example.com', gender: '' };
    const rEmpty = { city: '', email: 'c@example.com', gender: 'Muž' };

    // Comma-separated contains (OR + diacritic folding)
    const multiText = { mode: 'contains', text: 'kralovo, ostrava' };
    assert.equal(matchesColumnFilter(rBrno, 'city', multiText), true);
    assert.equal(matchesColumnFilter(rPraha, 'city', multiText), false);

    // not_contains (every term must be absent)
    const notContains = { mode: 'not_contains', text: 'brno, ostrava' };
    assert.equal(matchesColumnFilter(rBrno, 'city', notContains), false);
    assert.equal(matchesColumnFilter(rPraha, 'city', notContains), true);

    // starts_with
    assert.equal(matchesColumnFilter(rPraha, 'city', { mode: 'starts_with', text: 'prah' }), true);
    assert.equal(matchesColumnFilter(rBrno, 'city', { mode: 'starts_with', text: 'pole' }), false);

    // empty / not_empty
    assert.equal(matchesColumnFilter(rEmpty, 'city', { mode: 'empty' }), true);
    assert.equal(matchesColumnFilter(rBrno, 'city', { mode: 'empty' }), false);
    assert.equal(matchesColumnFilter(rBrno, 'city', { mode: 'not_empty' }), true);
    assert.equal(matchesColumnFilter(rEmpty, 'city', { mode: 'not_empty' }), false);

    // Categorical includeEmpty
    assert.equal(matchesColumnFilter(rPraha, 'gender', { values: ['Žena'], includeEmpty: true }), true);
    assert.equal(matchesColumnFilter(rEmpty, 'gender', { values: ['Žena'], includeEmpty: true }), false);

    // Legacy formats
    assert.equal(matchesColumnFilter(rBrno, 'gender', ['Žena']), true);
    assert.equal(matchesColumnFilter(rBrno, 'city', { op: 'contains', value: 'pole' }), true);
    assert.equal(matchesColumnFilter(rBrno, 'gender', { op: 'eq', value: 'Žena' }), true);
    assert.equal(matchesColumnFilter({ created_at: '2026-03-11 10:00:00' }, 'created_at', { op: 'between', from: '2026-03-10', to: '2026-03-12' }), true);
    assert.equal(matchesColumnFilter(rEmpty, 'city', { op: 'empty', value: true }), true);
  });

  await t.test('buildColumnFilterMetadata respects ADR-003, NO_CHIP_TEXT_COLUMNS and count >= 2 chip rule', () => {
    const sampleRows = [
      { created_at: '2026-03-10 10:00:00', birth_date: '2008-01-01', total_price: '1700', city: 'Brno', email: 'u1@a.cz', gender: 'Žena' },
      { created_at: '2026-03-15 12:00:00', birth_date: '2000-01-01', total_price: '800.5', city: 'Brno', email: 'u1@a.cz', gender: 'Muž' },
      { created_at: '2026-03-20 08:00:00', birth_date: '', total_price: '', city: 'Praha', email: 'u2@a.cz', gender: '' },
      { created_at: '2026-03-21 08:00:00', birth_date: '2010-01-01', total_price: '0', city: 'Ostrava', email: 'u3@a.cz', gender: 'Žena' },
      { created_at: '2026-03-22 08:00:00', birth_date: '2005-01-01', total_price: '1700', city: 'Ostrava', email: 'u4@a.cz', gender: 'Žena' },
    ];

    const restrictedMeta = buildColumnFilterMetadata(sampleRows, ['city', 'email', 'gender'], fixedNow);
    assert.deepEqual(Object.keys(restrictedMeta).sort(), ['city', 'email', 'gender']);
    assert.equal(restrictedMeta.birth_date, undefined);
    assert.equal(restrictedMeta.total_price, undefined);

    // Brno (2) and Ostrava (2) -> chips; Praha (1) excluded!
    assert.deepEqual(restrictedMeta.city.chips, [
      { value: 'Brno', count: 2 },
      { value: 'Ostrava', count: 2 },
    ]);
    assert.equal(restrictedMeta.city.distinctCount, 3);

    // NO_CHIP_TEXT_COLUMNS -> always empty chips
    assert.ok(NO_CHIP_TEXT_COLUMNS.has('email'));
    assert.deepEqual(restrictedMeta.email.chips, []);
    assert.equal(restrictedMeta.gender.emptyCount, 1);

    const fullMeta = buildColumnFilterMetadata(sampleRows, ['created_at', 'birth_date', 'total_price'], fixedNow);
    assert.equal(fullMeta.created_at.minDate, '2026-03-10');
    assert.equal(fullMeta.created_at.maxDate, '2026-03-22');
    assert.equal(fullMeta.birth_date.supportsAgeMode, true);
    assert.equal(fullMeta.birth_date.minAge, 16);
    assert.equal(fullMeta.birth_date.maxAge, 26);
    assert.equal(fullMeta.birth_date.emptyCount, 1);
    assert.equal(fullMeta.total_price.minNum, 0);
    assert.equal(fullMeta.total_price.maxNum, 1700);
    assert.equal(fullMeta.total_price.step, 0.1);
    assert.equal(fullMeta.total_price.unit, 'Kč');
  });
});

test('Frontend Pure Helpers: multi-range-slider.js & filter-controls.js', () => {
  const idx = dateToDayIndex('2026-03-10');
  assert.ok(Number.isInteger(idx));
  assert.equal(dayIndexToDate(idx), '2026-03-10');
  assert.equal(dateToDayIndex('2026-02-30'), null);
  assert.equal(formatDateCz('2026-03-10'), '10.3.2026');
  assert.equal(formatDateShortCz('2026-03-10', false), '10.3.');

  const norm = normalizeNumericRanges([{ from: 25, to: 10 }, { from: -5, to: 150 }], 0, 100, 1);
  assert.deepEqual(norm, [{ from: 0, to: 100 }, { from: 10, to: 25 }]);

  assert.deepEqual(computeNextSegmentGap([], 0, 100, 1), { from: 0, to: 100 });
  assert.deepEqual(computeNextSegmentGap([{ from: 0, to: 30 }], 0, 100, 1), { from: 31, to: 100 });
  assert.deepEqual(computeNextSegmentGap([{ from: 20, to: 40 }], 0, 100, 1), { from: 41, to: 100 });
  assert.deepEqual(computeNextSegmentGap([{ from: 0, to: 100 }], 0, 100, 1), { from: 50, to: 100 });
  assert.deepEqual(computeNextSegmentGap([], 50, 50, 1), { from: 50, to: 50 });

  assert.equal(getClientFilterKind('birth_date', COLUMN_BY_KEY.birth_date, null), 'date_range');
  const normalized = normalizeClientFiltersState({
    created_at: { ranges: [{ from: '2026-03-10', to: '2026-03-12' }] },
    city: { mode: 'starts_with', text: 'Br', searchBox: 'ignored' },
    secret_col: { text: 'x' },
  }, (k) => k !== 'secret_col');
  assert.equal(normalized.secret_col, undefined);
  assert.equal(normalized.city.searchBox, undefined);
  assert.equal(
    formatClientFilterSummary('created_at', {
      ranges: [{ from: '2026-03-10', to: '2026-03-12' }, { from: '2026-03-15', to: '2026-03-18' }],
    }),
    '10.3.2026–12.3.2026 | 15.3.2026–18.3.2026'
  );
  assert.equal(
    formatClientFilterSummary('birth_date', { rangeMode: 'age', ranges: [{ from: 15, to: 18 }] }),
    'Věk: 15–18 let'
  );
  assert.equal(
    formatClientFilterSummary('total_price', { ranges: [{ from: 500, to: 1700 }] }),
    '500–1700 Kč'
  );
  assert.equal(
    formatClientFilterSummary('phone', { mode: 'starts_with', text: '70' }),
    'Začíná na „70“'
  );
  assert.equal(
    formatClientFilterSummary('allergies', { mode: 'not_empty' }),
    'Je vyplněno'
  );
  assert.equal(Object.keys(buildActiveFiltersPayload({ birth_date: { rangeMode: 'age', ranges: [] } })).length, 0);
});

test('Integration: matchesViewFilters() supports smart & multi-range filters', () => {
  const row = {
    id: 1,
    seq_id: 1,
    created_at: '2026-03-11 08:00:00',
    city: 'Brno',
    total_price: '1 700 Kč',
  };
  assert.equal(matchesViewFilters(row, {
    created_at: { ranges: [{ from: '2026-03-10', to: '2026-03-12' }] },
    city: { mode: 'starts_with', text: 'Br' },
    _payment_color: { values: ['green'] },
  }), true);
  assert.equal(matchesViewFilters(row, {
    total_price: { ranges: [{ from: 0, to: 500 }] },
  }), false);
});

test('Live HTTP API: /api/admin/column-values _meta (ADR-003) & /api/admin/registrations smart filters', async (t) => {
  const unauthRes = await fetch(`${BASE}/api/admin/column-values`);
  assert.equal(unauthRes.status, 401);

  const superCookie = await devLogin('superadmin@test.local');
  const pepikCookie = await devLogin('pepik@test.local');

  const ids = [];
  ids.push(insertRegistration(
    { first_name: 'SmartFilterA', last_name: 'Alpha', email: 'smart-a@test.local', city: 'Brno', birth_date: '2008-05-01', total_price: '1700', phone: '+420 777 111 222' },
    { createdAt: '2026-03-11 10:00:00' }
  ));
  ids.push(insertRegistration(
    { first_name: 'SmartFilterB', last_name: 'Beta', email: 'smart-b@test.local', city: 'Brno', birth_date: '1998-04-01', total_price: '800', phone: '+420 602 333 444' },
    { createdAt: '2026-03-16 14:00:00' }
  ));
  ids.push(insertRegistration(
    { first_name: 'SmartFilterC', last_name: 'Gamma', email: 'smart-c@test.local', city: 'Olomouc', birth_date: '', total_price: '', phone: '' },
    { createdAt: '2026-03-25 09:00:00' }
  ));

  t.after(() => {
    for (const id of ids) {
      try { deleteRegistration(id); } catch {}
    }
  });

  await t.test('column-values returns _meta for superadmin and obeys ADR-003 column blindness for pepik', async () => {
    const superRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: superCookie } });
    assert.equal(superRes.status, 200);
    const superData = await superRes.json();
    assert.ok(superData._meta, '_meta must be present');
    assert.equal(superData._meta.created_at?.kind, 'date_range');
    assert.equal(superData._meta.birth_date?.supportsAgeMode, true);
    assert.equal(superData._meta.total_price?.kind, 'number_range');
    assert.equal(superData._meta.total_price?.unit, 'Kč');
    assert.deepEqual(superData._meta.email?.chips, []);
    assert.ok(superData._meta.city?.chips.every((c) => c.count >= 2));

    const pepikRes = await fetch(`${BASE}/api/admin/column-values`, { headers: { Cookie: pepikCookie } });
    assert.equal(pepikRes.status, 200);
    const pepikData = await pepikRes.json();
    assert.ok(pepikData._meta, '_meta must be present for restricted admin');
    assert.equal(pepikData._meta.birth_date, undefined, 'Restricted admin must not receive birth_date _meta');
    assert.equal(pepikData._meta.total_price, undefined, 'Restricted admin must not receive total_price _meta');
    assert.equal(pepikData._meta.allergies, undefined, 'Restricted admin must not receive allergies _meta');
    assert.ok(pepikData._meta.email, 'Pepik has email permission so _meta.email is allowed');
  });

  await t.test('registrations filters work over HTTP for multi-range dates, age, price, text modes, and return nothing for disallowed columns', async () => {
    const idParam = ids.join(',');

    const dateRangesFilter = encodeURIComponent(JSON.stringify({
      created_at: { ranges: [{ from: '2026-03-10', to: '2026-03-12' }, { from: '2026-03-15', to: '2026-03-18' }] },
    }));
    const rDate = await fetch(`${BASE}/api/admin/registrations?ids=${idParam}&filters=${dateRangesFilter}`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(rDate.status, 200);
    const dDate = await rDate.json();
    assert.deepEqual(dDate.rows.map((r) => r.id).sort((a, b) => a - b), [ids[0], ids[1]].sort((a, b) => a - b));

    const priceEmptyFilter = encodeURIComponent(JSON.stringify({
      total_price: { ranges: [{ from: 1000, to: 2000 }], includeEmpty: true },
    }));
    const rPrice = await fetch(`${BASE}/api/admin/registrations?ids=${idParam}&filters=${priceEmptyFilter}`, {
      headers: { Cookie: superCookie },
    });
    const dPrice = await rPrice.json();
    assert.deepEqual(dPrice.rows.map((r) => r.id).sort((a, b) => a - b), [ids[0], ids[2]].sort((a, b) => a - b));

    const textModeFilter = encodeURIComponent(JSON.stringify({
      phone: { mode: 'starts_with', text: '+420 777' },
    }));
    const rPhone = await fetch(`${BASE}/api/admin/registrations?ids=${idParam}&filters=${textModeFilter}`, {
      headers: { Cookie: superCookie },
    });
    const dPhone = await rPhone.json();
    assert.deepEqual(dPhone.rows.map((r) => r.id), [ids[0]]);

    // Pepik cannot filter on disallowed total_price -> no result instead of a wider list (#344)
    const disallowedFilter = encodeURIComponent(JSON.stringify({
      total_price: { ranges: [{ from: 0, to: 100 }] },
    }));
    const rPepik = await fetch(`${BASE}/api/admin/registrations?ids=${idParam}&filters=${disallowedFilter}`, {
      headers: { Cookie: pepikCookie },
    });
    const dPepik = await rPepik.json();
    assert.equal(dPepik.rows.length, 0);
  });
});

test('Static HTML/CSS/JS verification for AC5 toolbar & ?v=35 cache-busters', () => {
  const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
  assert.equal(adminHtml.includes('📑 Pohled:'), false, 'savedViewsSelect label must be removed');
  assert.equal(adminHtml.includes('🎯 Pohled:'), false, 'preset-views-bar label must be removed');
  assert.equal(adminHtml.includes('id="refreshBtn"'), false, 'refreshBtn must be removed');
  assert.ok(adminHtml.includes('id="exportBtnGroup"'), 'exportBtnGroup must exist');
  assert.ok(adminHtml.includes('id="exportMenuBtn"'), 'exportMenuBtn must exist');
  assert.ok(adminHtml.includes('id="exportDropdownMenu"'), 'exportDropdownMenu must exist');
  assert.ok(adminHtml.indexOf('id="toggleFastEditBtn"') < adminHtml.indexOf('id="exportBtnGroup"'), 'exportBtnGroup must follow toggleFastEditBtn');
  assert.ok(adminHtml.indexOf('class="preset-views-bar"') < adminHtml.indexOf('id="registrationsSwitchesBar"'), 'switches bar must be inside preset-views-bar');
  const cssVerMatch = adminHtml.match(/\/css\/win98\.css\?v=(\d+)/);
  assert.ok(cssVerMatch && Number(cssVerMatch[1]) >= 36);
  const coreVerMatch = adminHtml.match(/\/js\/admin\/core\/index\.js\?v=(\d+)/);
  assert.ok(coreVerMatch && Number(coreVerMatch[1]) >= 36);
  const adminJsVerMatch = adminHtml.match(/\/js\/admin\.js\?v=(\d+)/);
  assert.ok(adminJsVerMatch && Number(adminJsVerMatch[1]) >= 36);

  const indexHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
  const indexCssMatch = indexHtml.match(/\/css\/win98\.css\?v=(\d+)/);
  assert.ok(indexCssMatch && Number(indexCssMatch[1]) >= 35);

  const win98Css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8');
  for (const cls of ['.win-dropdown-wrap', '.win-dropdown-menu', '.win-multi-range', '.win-range-track', '.win-range-segment', '.win-range-thumb', '.win-filter-chip', '.win-checkbox-label--truncate', '.win-checkbox-text', '.win-checkbox-count']) {
    assert.ok(win98Css.includes(cls), `win98.css must include ${cls}`);
  }
  const winCheckboxBlock = win98Css.match(/\.win-checkbox\s*\{[^}]*\}/)?.[0] || '';
  assert.ok(winCheckboxBlock.includes('flex-shrink: 0'), '.win-checkbox must prevent shrinking');
  assert.ok(winCheckboxBlock.includes('min-width: 14px'), '.win-checkbox must enforce min-width: 14px');

  const adminJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin.js'), 'utf8');
  assert.equal(adminJs.includes("getElementById('refreshBtn')"), false, 'Dead refreshBtn reference must be removed');
  for (const fn of ['toggleExportMenu', 'closeExportMenu', 'onDraftColTextModeChange', 'onToggleDraftColEmpty', 'onToggleDraftRangeMode', 'onDraftRangeChange', 'onToggleDraftChipValue']) {
    assert.ok(adminJs.includes(`window.${fn} = ${fn}`), `admin.js must export window.${fn}`);
  }
});

test('XSS & Edge-case Regression: data-* filter handlers and empty inline slider input', () => {
  const xssValue = "'-alert(1)-'<script>\"x";

  const textPanelHtml = renderExpandedColumnFilterPanel({
    key: 'city',
    colMeta: { key: 'city', type: 'text' },
    filterMeta: { kind: 'text', chips: [{ value: xssValue, count: 3 }] },
    curFilter: {},
  });
  assert.equal(textPanelHtml.includes('decodeURIComponent('), false, 'Text chip HTML must not use decodeURIComponent()');
  assert.equal(textPanelHtml.includes("'-alert(1)-'"), false, 'Text chip HTML must not contain unescaped apostrophe payload');
  assert.equal(textPanelHtml.includes('<script>'), false, 'Text chip HTML must not contain raw <script>');
  assert.ok(textPanelHtml.includes('data-filter-col="city"'));
  assert.ok(textPanelHtml.includes('data-filter-val="&#39;-alert(1)-&#39;&lt;script&gt;&quot;x"'));
  assert.ok(textPanelHtml.includes('onclick="onToggleDraftChipValue(this.dataset.filterCol, this.dataset.filterVal)"'));

  const catPanelHtml = renderExpandedColumnFilterPanel({
    key: 'gender',
    colMeta: { key: 'gender', type: 'select', options: [xssValue] },
    filterMeta: { kind: 'categorical', emptyCount: 0 },
    distinctList: [{ value: xssValue, count: 2 }],
    curFilter: {},
  });
  assert.equal(catPanelHtml.includes('decodeURIComponent('), false, 'Categorical HTML must not use decodeURIComponent()');
  assert.equal(catPanelHtml.includes("'-alert(1)-'"), false, 'Categorical HTML must not contain unescaped apostrophe payload');
  assert.equal(catPanelHtml.includes('<script>'), false, 'Categorical HTML must not contain raw <script>');
  assert.ok(catPanelHtml.includes('data-filter-col="gender"'));
  assert.ok(catPanelHtml.includes('data-filter-val="&#39;-alert(1)-&#39;&lt;script&gt;&quot;x"'));
  assert.ok(catPanelHtml.includes('onchange="onToggleDraftColValue(this.dataset.filterCol, this.dataset.filterVal, this.checked)"'));
  assert.ok(catPanelHtml.includes('win-checkbox-label--truncate'));
  assert.ok(catPanelHtml.includes('class="win-checkbox-text"'));
  assert.ok(catPanelHtml.includes('class="win-checkbox-count"'));

  const filterControlsJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'core', 'filter-controls.js'), 'utf8');
  const adminJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'column-filters-modal.js'), 'utf8');
  assert.equal(filterControlsJs.includes('decodeURIComponent('), false, 'filter-controls.js must not use decodeURIComponent in inline handlers');
  assert.equal(adminJs.includes('decodeURIComponent('), false, 'column-filters-modal.js must not use decodeURIComponent in inline filter handlers');
  assert.ok(adminJs.includes("onchange=\"onToggleDraftColValue('_email_history', this.dataset.emailHistoryFilter, this.checked)\""));
  assert.ok(adminJs.includes("onchange=\"onToggleDraftColValue('_live_mail_history', this.dataset.liveMailHistoryFilter, this.checked)\""));
  assert.ok(adminJs.includes('onchange="onToggleDraftColValue(this.dataset.filterCol, this.dataset.filterVal, this.checked)"'));
  assert.ok(adminJs.includes('data-email-history-filter="${escapeHtml(opt.value)}"'));
  assert.ok(adminJs.includes('data-live-mail-history-filter="${escapeHtml(opt.value)}"'));
  assert.ok(adminJs.includes('win-checkbox-label--truncate'));
  assert.ok(adminJs.includes('class="win-checkbox-text"'));
  assert.ok(adminJs.includes('class="win-checkbox-count"'));

  const sliderJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'core', 'multi-range-slider.js'), 'utf8');
  assert.ok(sliderJs.includes("rawStr !== '' ? Number(rawStr) : NaN"), 'multi-range-slider.js must guard empty inline number input');

  // Unit test with lightweight DOM mock: empty string in inline number input must NOT commit as 0
  const prevDoc = globalThis.document;
  const createdInputs = [];
  const makeMockBtn = (segIdx, edge) => {
    const handlers = {};
    return {
      dataset: { segIdx: String(segIdx), edge },
      addEventListener(ev, fn) { (handlers[ev] ||= []).push(fn); },
      trigger(ev) { (handlers[ev] || []).forEach((fn) => fn()); },
      replaceWith() {},
    };
  };
  let chipValBtns = [];
  const hostEl = {
    _html: '',
    set innerHTML(val) {
      this._html = val;
      chipValBtns = [makeMockBtn(0, 'from'), makeMockBtn(0, 'to')];
    },
    get innerHTML() { return this._html; },
    querySelector() { return null; },
    querySelectorAll(sel) {
      return sel === '.win-range-chip-val' ? chipValBtns : [];
    },
  };
  globalThis.document = {
    createElement(tag) {
      const handlers = {};
      const el = {
        tagName: tag.toUpperCase(),
        value: '',
        addEventListener(ev, fn) { (handlers[ev] ||= []).push(fn); },
        trigger(ev, arg = {}) { (handlers[ev] || []).forEach((fn) => fn(arg)); },
        focus() {},
      };
      createdInputs.push(el);
      return el;
    },
  };

  try {
    const emitted = [];
    mountMultiRangeSlider(hostEl, {
      mode: 'number',
      min: 0,
      max: 1000,
      step: 1,
      ranges: [{ from: 100, to: 500 }],
      onChange: (patch) => emitted.push(patch),
    });

    chipValBtns[0].trigger('click');
    assert.equal(createdInputs.length, 1);
    createdInputs[0].value = '';
    createdInputs[0].trigger('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });
    assert.equal(emitted.length, 0, 'Empty inline input must not emit a 0 range update');

    chipValBtns[0].trigger('click');
    assert.equal(createdInputs.length, 2);
    createdInputs[1].value = '250';
    createdInputs[1].trigger('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });
    assert.equal(emitted.length, 1);
    assert.deepEqual(emitted[0].ranges, [{ from: 250, to: 500 }]);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('XSS: dynamické klíče sloupců zůstávají mimo inline JavaScript a CSS selektory', () => {
  const hostileKey = `city\" onmouseover=\"alert(1)\" data-x=\"'`;
  const panelHtml = renderExpandedColumnFilterPanel({
    key: hostileKey,
    colMeta: { key: hostileKey, type: 'text' },
    filterMeta: { kind: 'text' },
    curFilter: {},
  });

  assert.ok(panelHtml.includes(`data-col-key="${hostileKey.replaceAll('"', '&quot;').replaceAll("'", '&#39;')}"`));
  assert.ok(panelHtml.includes('oninput="onDraftColTextChange(this.dataset.colKey, this.value)"'));
  assert.equal(panelHtml.includes(`onDraftColTextChange('${hostileKey}`), false);

  const gridJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'registrations-grid.js'), 'utf8');
  assert.ok(gridJs.includes('data-sort-key="${escapeHtml(c.key)}"'));
  assert.ok(gridJs.includes('onclick="changeSort(this.dataset.sortKey)"'));
  assert.ok(gridJs.includes('data-field="${escapeHtml(key)}"'));

  const modalJs = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'admin', 'windows', 'column-filters-modal.js'), 'utf8');
  assert.ok(modalJs.includes('toggleExpandColFilter(this.dataset.colKey)'));
  assert.ok(modalJs.includes('onToggleDraftColVisible(this.dataset.colKey, this.checked)'));
  assert.ok(modalJs.includes('removeSingleColumnFilter(this.dataset.colKey)'));
  assert.ok(modalJs.includes('CSS.escape(key)'));
  assert.equal(modalJs.includes('[data-col-filter-row="${key}"]'), false);
});
