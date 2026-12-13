import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Regrese: po refreshi Administrativy se registrace stahovaly souběžně se seznamem ročníků,
// tedy bez formId → server vrátil registrace všech ročníků, dokud uživatel na něco neklikl.
const src = fs.readFileSync('public/js/admin/windows/auth-session.js', 'utf8').replace(/\r\n/g, '\n');

const bodyOf = (startMarker, endMarker) => {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `chybí ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `chybí konec bloku ${startMarker}`);
  return src.slice(start, end);
};

test('openAdminWorkspace načte registrace až po seznamu ročníků', () => {
  const body = bodyOf('export async function openAdminWorkspace()', 'export async function reloadAdminDataIfLoaded()');
  const formsAt = body.indexOf('await loadAdminForms()');
  const regsAt = body.indexOf('await loadRegistrations()');
  assert.ok(formsAt >= 0, 'openAdminWorkspace musí čekat na loadAdminForms()');
  assert.ok(regsAt > formsAt, 'loadRegistrations() smí běžet až po dokončení loadAdminForms()');
});

test('prefetchBaseData načte registrace až po seznamu ročníků', () => {
  const body = bodyOf('const prefetchBaseData = () => {', 'return Promise.all(tasks);');
  assert.doesNotMatch(body, /tasks\.push\(loadRegistrations\(\)\)/, 'registrace nesmí startovat souběžně s ročníky');
  assert.match(body, /formsTask\.then\(\(\) => loadRegistrations\(\)\)/);
});
