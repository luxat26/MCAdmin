import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const SCAN_DIRS = ['src', 'public/js', 'scripts', 'test'];

// Legacy monoliths scheduled for modularization in Phase 2 (exempt from the strict 600-line new-module cap)
const LEGACY_MONOLITHS = new Set([
  'public/js/admin.js',
  'public/js/form.js',
  'public/js/participant.js',
  'src/routes/admin.js',
  'src/sheets.js',
  'src/db.js'
]);

const MAX_NEW_MODULE_LINES = 600;

function collectJsFiles(dirRel, acc = []) {
  const fullDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(fullDir)) return acc;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const relPath = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(relPath, acc);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      acc.push(relPath);
    }
  }
  return acc;
}

let errors = 0;
let warnings = 0;

function fail(msg) {
  console.error(`❌ [FAIL] ${msg}`);
  errors++;
}

function warn(msg) {
  console.warn(`⚠️ [WARN] ${msg}`);
  warnings++;
}

console.log('🔍 Running MCAdmin Codebase & Architecture Guardrails...');

// 1. Collect and syntax-check all JS files
const jsFiles = SCAN_DIRS.flatMap(d => collectJsFiles(d));
for (const rel of jsFiles) {
  const abs = path.join(ROOT, rel);
  try {
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
  } catch (err) {
    fail(`Syntax error in ${rel}:\n${err.stderr?.toString() || err.message}`);
  }

  const content = fs.readFileSync(abs, 'utf8');
  const lineCount = content.split(/\r?\n/).length;

  if (!LEGACY_MONOLITHS.has(rel) && lineCount > MAX_NEW_MODULE_LINES) {
    fail(
      `Module ${rel} has ${lineCount} lines (exceeds limit of ${MAX_NEW_MODULE_LINES} lines for modular files). Split it into smaller focused modules.`
    );
  } else if (LEGACY_MONOLITHS.has(rel) && lineCount > 700) {
    warn(`Legacy monolith ${rel} (${lineCount} lines) - queued for modularization.`);
  }

  // Ensure raw SQLite transaction statements are only inside src/db.js or src/db/connection.js
  if (
    rel.startsWith('src/') &&
    rel !== 'src/db.js' &&
    rel !== 'src/db/connection.js' &&
    /\bdb\.exec\(\s*['"`]BEGIN\b/i.test(content)
  ) {
    fail(`${rel} uses raw BEGIN transaction instead of the re-entrant tx() helper.`);
  }
}

// 2. Check version synchronization between package.json and public/admin.html
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8');
  const expectedVerString = `Verze ${pkg.version}`;
  if (!adminHtml.includes(expectedVerString)) {
    fail(
      `Version mismatch: package.json is "${pkg.version}", but public/admin.html does not contain "${expectedVerString}" in the About dialog.`
    );
  }
} catch (err) {
  fail(`Could not verify version consistency: ${err.message}`);
}

if (errors > 0) {
  console.error(`\n💥 Guardrail check failed with ${errors} error(s) and ${warnings} warning(s).`);
  process.exit(1);
} else {
  console.log(`✅ All ${jsFiles.length} JS files passed syntax, version, and architectural guardrails (${warnings} legacy monolith warning(s)).`);
}
