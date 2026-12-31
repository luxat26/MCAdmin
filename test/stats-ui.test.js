import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('public/js/admin/windows/stats.js', 'utf8');

test('#422 statistiky skryjí nedostupnou částku pomlčkou', () => {
  const declaration = source.match(/export const formatCzk = .*?;\n/);
  assert.ok(declaration, 'formatCzk musí zůstat samostatný exportovatelný helper');
  const context = { Number, String, Intl };
  vm.runInNewContext(`${declaration[0].replace('export ', '')}\nthis.formatCzk = formatCzk;`, context);
  assert.equal(context.formatCzk(null), '—');
  assert.equal(context.formatCzk(undefined), '—');
  assert.equal(context.formatCzk(0), '0 Kč');
});

