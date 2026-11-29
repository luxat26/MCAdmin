import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { adminState } from '../public/js/admin/core/state.js';

// Stav tabulky žije v adminState (ADR-005), ne v lokálních proměnných admin.js.
const MIGRATED_STATE = [
  'currentUser', 'allMetaColumns', 'availableColumns', 'selectedColumns', 'currentRegistrations',
  'currentFormId', 'adminForms', 'currentPage', 'totalPages', 'currentPageSize', 'currentSort',
  'currentDir', 'savedViews', 'currentViewId', 'fastCellEditActive', 'selectedRegistrationIds',
  'onlySelectedFilterActive', 'columnFilters', 'draftSelectedColumns', 'draftColumnFilters',
  'columnDistinctValues', 'columnFilterMeta', 'expandedFilterColKey', 'lastTotalMatchedRows',
  'lastCheckedIndex',
];

// Fáze 4b (#158): kód tabulky se přesunul z admin.js do modulů oken – kontrola platí pro všechny.
const SOURCES = [
  'admin.js',
  'admin/windows/auth-session.js',
  'admin/windows/forms-manager.js',
  'admin/windows/registrations-grid.js',
  'admin/windows/registrations-selection.js',
  'admin/windows/fast-cell-edit.js',
  'admin/windows/column-filters-modal.js',
  'admin/windows/saved-views.js',
];
const adminJs = SOURCES
  .map((rel) => fs.readFileSync(path.join(process.cwd(), 'public', 'js', rel), 'utf8').replace(/\r\n/g, '\n'))
  .join('\n');

test('admin.js: stav tabulky je v adminState, ne v lokálních proměnných', async (t) => {
  await t.test('adminState definuje všechny migrované klíče', () => {
    for (const key of MIGRATED_STATE) {
      assert.ok(key in adminState, `adminState musí obsahovat klíč ${key}`);
    }
    assert.ok(adminState.selectedRegistrationIds instanceof Set);
  });

  await t.test('admin.js nedeklaruje migrované proměnné na úrovni modulu', () => {
    for (const key of MIGRATED_STATE) {
      const decl = new RegExp(`^(let|const|var)\\s+${key}\\b`, 'm');
      assert.equal(decl.test(adminJs), false, `${key} nesmí být lokální proměnná admin.js`);
    }
  });

  await t.test('admin.js nemá holé reference (včetně spreadu ...x) na migrované proměnné', () => {
    const offenders = [];
    const lines = adminJs.split('\n');
    for (const key of MIGRATED_STATE) {
      // Holý identifikátor: bez předchozí tečky (vlastnost), ale se spreadem `...x`.
      const bare = new RegExp(`(?<![\\w$])(?<!\\.)${key}(?![\\w$])|(?<=\\.\\.\\.)${key}(?![\\w$])`, 'g');
      // Klíč objektu (`{ key: ...` / `, key: ...` / začátek řádku) je v pořádku; ternár `a ? key : b` ne.
      const objectKey = new RegExp(`(^|[{,])\\s*${key}\\s*:`);
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        const isOnlyObjectKey = objectKey.test(code) && !new RegExp(`\\?[^:]*\\b${key}\\b`).test(code);
        if (!isOnlyObjectKey && bare.test(code)) offenders.push(`${i + 1}: ${key}`);
        bare.lastIndex = 0;
      });
    }
    assert.deepEqual(offenders, [], `Holé reference místo adminState.*: ${offenders.join(', ')}`);
  });
});
