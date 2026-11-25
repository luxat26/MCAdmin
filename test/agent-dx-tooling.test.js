import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findInCodebase } from '../scripts/find-symbol.js';
import compactTestReporter from '../scripts/compact-test-reporter.js';
import { checkJsSyntaxParallel } from '../scripts/check-codebase.js';

const ROOT = process.cwd();

async function collectReporterOutput(events) {
  async function* feed() {
    for (const ev of events) yield ev;
  }
  let output = '';
  for await (const chunk of compactTestReporter(feed())) {
    output += chunk;
  }
  return output;
}

describe('Agent DX Tooling (find-symbol, compact-test-reporter, dynamic test isolation, parallel check)', () => {
  it('findInCodebase locates JS definitions, Express routes, HTML IDs, and respects exportsOnly & dir', () => {
    const txRes = findInCodebase(ROOT, 'tx', { dir: 'src', exportsOnly: true, limit: 10 });
    assert.ok(txRes.definitions.length > 0, 'Must find tx definition');
    assert.equal(txRes.definitions[0].file, 'src/db.js');
    assert.equal(txRes.references.length, 0);
    assert.equal(txRes.totalReferences, 0);
    assert.ok(txRes.definitions.every((d) => d.file.startsWith('src/')));

    const routeRes = findInCodebase(ROOT, '/registrations', { dir: 'src/routes' });
    assert.ok(
      routeRes.definitions.some((d) => d.file === 'src/routes/admin.js' && d.text.includes('/registrations')),
      'Must find /registrations route definition in src/routes/admin.js'
    );

    const htmlRes = findInCodebase(ROOT, 'kioskAdminWindow', { dir: 'public' });
    assert.ok(
      htmlRes.definitions.some((d) => d.file === 'public/admin.html' && d.text.includes('id="kioskAdminWindow"')),
      'Must find kioskAdminWindow HTML ID definition'
    );
  });

  it('compactTestReporter emits 1-line PASS on success and skips suite rollup duplicates on failure', async () => {
    const passOut = await collectReporterOutput([
      { type: 'test:pass', data: { name: 'a', file: path.join(ROOT, 'test/a.test.js'), details: { type: 'test' } } },
      { type: 'test:pass', data: { name: 'b', file: path.join(ROOT, 'test/b.test.js'), details: { type: 'test' } } },
      { type: 'test:summary', data: { file: path.join(ROOT, 'test/a.test.js'), success: true, counts: { tests: 1, passed: 1, failed: 0 }, duration_ms: 100 } },
      { type: 'test:summary', data: { success: true, counts: { tests: 3, passed: 3, failed: 0, skipped: 0, todo: 0, cancelled: 0 }, duration_ms: 420 } },
    ]);
    assert.equal(passOut.trim(), '✅ PASS 3/3 tests (2 files, 0.42s)');

    const failOut = await collectReporterOutput([
      {
        type: 'test:fail',
        data: {
          name: 'leaf failure',
          file: path.join(ROOT, 'test/sample.test.js'),
          line: 12,
          details: { error: new Error('boom value mismatch') },
        },
      },
      {
        type: 'test:fail',
        data: {
          name: 'Suite wrapper',
          file: path.join(ROOT, 'test/sample.test.js'),
          line: 5,
          details: { error: { failureType: 'subtestsFailed', message: '1 subtest failed' } },
        },
      },
      {
        type: 'test:summary',
        data: { success: false, counts: { tests: 2, passed: 1, failed: 1, skipped: 0, todo: 0, cancelled: 0 }, duration_ms: 150 },
      },
    ]);
    assert.equal((failOut.match(/❌ FAIL/g) || []).length, 1);
    assert.ok(failOut.includes('test/sample.test.js:12 — leaf failure'));
    assert.ok(failOut.includes('boom value mismatch'));
    assert.ok(!failOut.includes('Suite wrapper'));
    assert.ok(failOut.includes('💥 FAIL 1 failed, 1/2 passed (1 files, 0.15s)'));
  });

  it('run-tests.js provides dynamic TEST_BASE_URL and PID-isolated DB_PATH when invoked through runner', () => {
    if (process.env.NODE_ENV !== 'test') return;
    const baseUrl = process.env.TEST_BASE_URL || '';
    const dbPath = process.env.DB_PATH || '';
    assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(baseUrl, 'http://127.0.0.1:3000');
    assert.match(dbPath, /test-runner-\d+\.db$/);
  });

  it('checkJsSyntaxParallel passes valid JS files and catches malformed syntax cleanly', async () => {
    const okErrors = await checkJsSyntaxParallel(ROOT, ['scripts/find-symbol.js', 'scripts/compact-test-reporter.js']);
    assert.deepEqual(okErrors, []);

    const tmpRel = path.posix.join('scratch', `tmp-bad-syntax-${process.pid}.js`);
    const tmpAbs = path.join(ROOT, tmpRel);
    fs.mkdirSync(path.dirname(tmpAbs), { recursive: true });
    fs.writeFileSync(tmpAbs, 'export function broken( { return 1; }\n', 'utf8');
    try {
      const badErrors = await checkJsSyntaxParallel(ROOT, [tmpRel]);
      assert.equal(badErrors.length, 1);
      assert.ok(badErrors[0].includes(tmpRel));
    } finally {
      try { fs.rmSync(tmpAbs, { force: true }); } catch {}
    }
  });
});
