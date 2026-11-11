import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const SCAN_DIRS = ['src', 'public/js', 'scripts', 'test'];
const TEXT_SCAN_DIRS = ['src', 'public', 'scripts', 'test', '.agents'];

// Remaining legacy monoliths queued for modularization (src/db.js is now <600 lines and permanently guarded!)
const LEGACY_MONOLITHS = new Set([
  'public/js/admin.js',
  'public/js/form.js',
  'public/js/participant.js',
  'src/routes/admin.js',
  'src/sheets.js'
]);

const MAX_NEW_MODULE_LINES = 600;
const MAX_CHARTER_LINES = 160;
const CHARTER_ROLES = [
  'orchestrator',
  'spec-architect',
  'backend-agent',
  'frontend-agent',
  'integrations-agent',
  'qa-agent',
  'review-agent'
];
const CHARTER_SECTIONS = [
  '## 1. Poslání',
  '## 2. Rozsah oprávnění',
  '## 3. Povinné čtení',
  '## 4. Pracovní postup',
  '## 5. Normy a šablony',
  '## 6. Definition of Done',
  '## 7. Předávka',
  '## 8. Časté chyby'
];

// 4-Layer Architecture definitions (ADR-004)
const LAYER_0_FILES = new Set(['src/config.js', 'src/fields.js', 'src/validate.js', 'src/stats.js']);
const LAYER_2_FILES = new Set(['src/auth.js', 'src/sheets.js', 'src/email.js', 'src/backup.js', 'src/exporters.js']);

function collectFiles(dirRel, extensions, acc = []) {
  const fullDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(fullDir)) return acc;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const relPath = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) {
      collectFiles(relPath, extensions, acc);
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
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

console.log('🔍 Running MCAdmin Codebase & Architecture Fitness Functions...');

// 0. Check required living memory, governance & charter files exist
const requiredDocs = [
  'GEMINI.md',
  'TODOLIST.md',
  'CHANGELOG.md',
  '.agents/CONTEXT_MAP.md',
  '.agents/DECISIONS.md',
  '.agents/CODING_STANDARDS.md',
  '.agents/charters/README.md',
  ...CHARTER_ROLES.map((role) => `.agents/charters/${role}.md`),
  'src/AGENTS.md',
  'public/AGENTS.md'
];
for (const reqDoc of requiredDocs) {
  if (!fs.existsSync(path.join(ROOT, reqDoc))) {
    fail(`Missing mandatory governance/context/charter file: ${reqDoc}`);
  }
}

// 0b. Validate Role Charter structure & conciseness (.agents/charters/README.md §11)
for (const role of CHARTER_ROLES) {
  const charterRel = `.agents/charters/${role}.md`;
  const charterAbs = path.join(ROOT, charterRel);
  if (!fs.existsSync(charterAbs)) continue;

  const content = fs.readFileSync(charterAbs, 'utf8');
  const lineCount = content.split(/\r?\n/).length;
  if (lineCount > MAX_CHARTER_LINES) {
    fail(`Charter ${charterRel} has ${lineCount} lines (exceeds ${MAX_CHARTER_LINES}-line conciseness cap for flash workers).`);
  }

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    fail(`Charter ${charterRel} is missing YAML frontmatter (--- ... ---).`);
  } else {
    const fm = fmMatch[1];
    if (!new RegExp(`^name:\\s*${role}\\s*$`, 'm').test(fm)) {
      fail(`Charter ${charterRel} frontmatter must define "name: ${role}".`);
    }
    if (!/^description:\s*\S+/m.test(fm)) {
      fail(`Charter ${charterRel} frontmatter is missing "description".`);
    }
    if (!/^model:\s*\S+/m.test(fm)) {
      fail(`Charter ${charterRel} frontmatter is missing "model".`);
    }
  }

  let prevIdx = -1;
  for (const heading of CHARTER_SECTIONS) {
    const idx = content.indexOf(`\n${heading}`);
    if (idx === -1) {
      fail(`Charter ${charterRel} is missing mandatory section "${heading}".`);
    } else if (idx < prevIdx) {
      fail(`Charter ${charterRel} has section "${heading}" out of required order.`);
    } else {
      prevIdx = idx;
    }
  }
}

// 1. Check UTF-8 integrity (no replacement characters \uFFFD) across all source/doc files
const textFiles = TEXT_SCAN_DIRS.flatMap((d) => collectFiles(d, ['.js', '.html', '.css', '.md']));
for (const rel of ['GEMINI.md', 'TODOLIST.md', 'CHANGELOG.md', ...textFiles]) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  const content = fs.readFileSync(abs, 'utf8');
  if (content.includes('\uFFFD')) {
    fail(`Corrupted UTF-8 encoding (replacement character \\uFFFD found) in ${rel}. Always save files as UTF-8!`);
  }
}

// 2. Collect and check all JS files (syntax, line cap, layer dependencies, SQL/fetch rules)
const jsFiles = SCAN_DIRS.flatMap((d) => collectFiles(d, ['.js']));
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

  // ADR-001: Ensure raw SQLite transaction statements are only inside src/db.js or src/db/connection.js
  if (
    rel.startsWith('src/') &&
    rel !== 'src/db.js' &&
    rel !== 'src/db/connection.js' &&
    /\bdb\.exec\(\s*['"`]BEGIN\b/i.test(content)
  ) {
    fail(`${rel} uses raw BEGIN transaction instead of the re-entrant tx() helper (ADR-001).`);
  }

  // ADR-004: 4-Layer Architecture dependency direction check
  const importMatches = [...content.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  if (LAYER_0_FILES.has(rel)) {
    for (const imp of importMatches) {
      if (/(?:^|\/)(?:db|sheets|auth|email|routes)(?:\.js|\/|$)/.test(imp)) {
        fail(`Layer 0 file ${rel} must not import higher-layer module "${imp}" (ADR-004).`);
      }
    }
  } else if (rel === 'src/db.js' || rel.startsWith('src/db/')) {
    for (const imp of importMatches) {
      if (/(?:^|\/)(?:sheets|auth|email|routes)(?:\.js|\/|$)/.test(imp)) {
        fail(`Layer 1 Data file ${rel} must not import higher-layer service/route "${imp}" (ADR-004).`);
      }
    }
  } else if (LAYER_2_FILES.has(rel)) {
    for (const imp of importMatches) {
      if (/(?:^|\/)routes(?:\.js|\/|$)/.test(imp)) {
        fail(`Layer 2 Service file ${rel} must not import HTTP route module "${imp}" (ADR-004).`);
      }
    }
  }

  // ADR-004: Modular route files in src/routes/admin/*.routes.js must not contain raw db.prepare()
  if (rel.startsWith('src/routes/admin/') && rel.endsWith('.routes.js')) {
    if (/\bdb\.prepare\s*\(/.test(content)) {
      fail(`Modular route file ${rel} contains raw SQL db.prepare(). Move SQL queries into src/db.js or src/db/repos/ (ADR-004).`);
    }
  }

  // ADR-005: Modular frontend windows in public/js/admin/windows/*.js must use apiFetch instead of raw fetch('/api/admin...')
  if (rel.startsWith('public/js/admin/windows/') && /\bfetch\s*\(\s*['"`]\/api\/admin/.test(content)) {
    fail(`Frontend window module ${rel} calls raw fetch('/api/admin...'). Use apiFetch() from core/api.js instead (ADR-005).`);
  }
}

// 3. Check HTML files for duplicate static id="..." attributes (.agents/CODING_STANDARDS.md)
for (const htmlRel of ['public/admin.html', 'public/index.html', 'public/participant.html']) {
  const htmlAbs = path.join(ROOT, htmlRel);
  if (!fs.existsSync(htmlAbs)) continue;
  const htmlContent = fs.readFileSync(htmlAbs, 'utf8');
  const seenIds = new Map();
  const lines = htmlContent.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const match of lines[i].matchAll(/\bid="([^"]+)"/g)) {
      const idVal = match[1];
      if (seenIds.has(idVal)) {
        fail(`Duplicate HTML id="${idVal}" in ${htmlRel} (lines ${seenIds.get(idVal)} and ${i + 1}). All DOM IDs must be unique!`);
      } else {
        seenIds.set(idVal, i + 1);
      }
    }
  }
}

// 4. Check version synchronization between package.json and public/admin.html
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
  console.log(`✅ All ${jsFiles.length} JS files, ${CHARTER_ROLES.length} role charters & ${textFiles.length} source/doc files passed syntax, UTF-8, layer, HTML ID, version, and architectural fitness checks (${warnings} legacy monolith warning(s)).`);
}
