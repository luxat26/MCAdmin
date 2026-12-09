import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { generateContextMap } from './gen-context-map.js';

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const SCAN_DIRS = ['src', 'public/js', 'scripts', 'test'];
const TEXT_SCAN_DIRS = ['src', 'public', 'scripts', 'test', '.agents'];

// Legacy monoliths queued for modularization (src/db.js, src/routes/admin.js, public/js/admin.js and public/js/form.js are now <600 lines and permanently guarded!)
export const LEGACY_MONOLITHS = new Set([]);

const MAX_NEW_MODULE_LINES = 600;
const MAX_CHARTER_LINES = 110;
const MAX_TODOLIST_LINES = 80;
const MAX_GEMINI_LINES = 90;
const CHARTER_ROLES = [
  'orchestrator',
  'spec-architect',
  'backend-agent',
  'frontend-agent',
  'integrations-agent',
  'verify-agent'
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

function classifyBackendLayer(rel) {
  if (!rel.startsWith('src/')) return null;
  if (LAYER_0_FILES.has(rel) || rel.startsWith('src/domain/')) return 0;
  if (rel === 'src/db.js' || rel.startsWith('src/db/')) return 1;
  if (LAYER_2_FILES.has(rel) || rel.startsWith('src/services/')) return 2;
  if (rel === 'src/server.js' || rel.startsWith('src/routes/')) return 3;
  return -1; // Unclassified file in src/
}

// Canonical symbols documented in governance norms that MUST exist in the real codebase
const REQUIRED_EXPORTED_SYMBOLS = [
  { file: 'src/db.js', symbols: ['tx', 'db', 'runMigrations', 'revertAuditAction', 'rollbackAuditTo'] },
  { file: 'src/db/migrations.js', symbols: ['MIGRATIONS', 'runMigrations', 'getAppliedMigrations', 'syncRegistrationColumns'] },
  { file: 'src/db/repos/audit.repo.js', symbols: ['queryAuditLogs', 'deleteAuditEntry', 'clearAllAuditLogs'] },
  { file: 'src/auth.js', symbols: ['permissions', 'publicUser', 'requireActive', 'requireAjax', 'devLoginEnabled'] },
  { file: 'src/routes/admin/middleware.js', symbols: ['requireAuth', 'requirePermission', 'requireSuperadmin'] },
  { file: 'public/js/admin/core/api.js', symbols: ['escapeHtml', 'apiFetch', 'fmtDate'] },
  { file: 'public/js/admin/core/toast.js', symbols: ['showActionToast', 'clearActionToast'] },
  { file: 'public/js/admin/core/state.js', symbols: ['adminState', 'updateAdminState', 'resetViewSelectionState'] }
];

// Banned phantom symbols or broken links that must never drift back into governance docs
const BANNED_DOC_PATTERNS = [
  { pattern: /\bfilterAllowedColumns\b/, reason: 'non-existent function filterAllowedColumns (use req.perms.columns)' },
  { pattern: /\bcan_accommodation\b|\bcanAccommodation\b/, reason: 'non-existent permission key can_accommodation/canAccommodation' },
  { pattern: /\.\.\/\.agents\/charters\//, reason: 'broken relative path ../.agents/charters/ inside .agents/' }
];

function collectFiles(rootDir, dirRel, extensions, acc = []) {
  const fullDir = path.join(rootDir, dirRel);
  if (!fs.existsSync(fullDir)) return acc;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const relPath = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, relPath, extensions, acc);
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      acc.push(relPath);
    }
  }
  return acc;
}

/**
 * Runs all in-memory architectural, governance, UTF-8, layer, line-cap, HTML ID and version checks.
 * @param {string} [rootDir=process.cwd()]
 * @returns {{ errors: string[], warnings: string[], jsFiles: string[], textFiles: string[] }}
 */
/**
 * CLAUDE.md and GEMINI.md are the same bootloader for two agents and must stay identical.
 * @returns {string | null} error message, or null when they match (line endings ignored)
 */
export function checkBootloaderTwins(rootDir = process.cwd()) {
  const read = (rel) => {
    const abs = path.join(rootDir, rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : null;
  };
  const claude = read('CLAUDE.md');
  const gemini = read('GEMINI.md');
  if (claude === null || gemini === null) return 'Both CLAUDE.md and GEMINI.md must exist.';
  if (claude !== gemini) return 'CLAUDE.md and GEMINI.md must be identical (totožné). Copy the edited one over the other.';
  return null;
}

export function runFastGuardrailChecks(rootDir = process.cwd()) {
  const errors = [];
  const warnings = [];
  const fail = (msg) => errors.push(msg);
  const warn = (msg) => warnings.push(msg);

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
    if (!fs.existsSync(path.join(rootDir, reqDoc))) {
      fail(`Missing mandatory governance/context/charter file: ${reqDoc}`);
    }
  }

  // 0b. Validate Role Charter structure & conciseness (.agents/charters/README.md §11)
  for (const role of CHARTER_ROLES) {
    const charterRel = `.agents/charters/${role}.md`;
    const charterAbs = path.join(rootDir, charterRel);
    if (!fs.existsSync(charterAbs)) continue;

    const content = fs.readFileSync(charterAbs, 'utf8');
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > MAX_CHARTER_LINES) {
      fail(`Charter ${charterRel} has ${lineCount} lines (exceeds ${MAX_CHARTER_LINES}-line conciseness cap for isolated workers).`);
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

  // 0b2. Enforce Hot Handover & Bootloader line budgets
  for (const [docRel, maxLines] of [['TODOLIST.md', MAX_TODOLIST_LINES], ['GEMINI.md', MAX_GEMINI_LINES]]) {
    const abs = path.join(rootDir, docRel);
    if (!fs.existsSync(abs)) continue;
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
    if (lines > maxLines) {
      fail(`${docRel} has ${lines} lines (exceeds ${maxLines}-line budget for token-efficient new-chat handovers).`);
    }
  }

  // 0b3. CLAUDE.md and GEMINI.md must stay identical
  {
    const twinError = checkBootloaderTwins(rootDir);
    if (twinError) fail(twinError);
  }

  // 0c. Check norm-to-code symbol consistency & guard against phantom symbols in governance docs
  const govDocFiles = ['GEMINI.md', 'src/AGENTS.md', 'public/AGENTS.md', ...collectFiles(rootDir, '.agents', ['.md'])];
  for (const docRel of govDocFiles) {
    const docAbs = path.join(rootDir, docRel);
    if (!fs.existsSync(docAbs)) continue;
    const docContent = fs.readFileSync(docAbs, 'utf8');
    for (const { pattern, reason } of BANNED_DOC_PATTERNS) {
      if (pattern.test(docContent)) {
        fail(`Governance doc ${docRel} references ${reason}. Keep norms synchronized with actual code!`);
      }
    }
  }

  for (const { file, symbols } of REQUIRED_EXPORTED_SYMBOLS) {
    const abs = path.join(rootDir, file);
    if (!fs.existsSync(abs)) {
      fail(`Canonical module ${file} referenced by norms does not exist.`);
      continue;
    }
    const srcContent = fs.readFileSync(abs, 'utf8');
    for (const sym of symbols) {
      const expRe = new RegExp(`\\bexport\\s+(?:async\\s+)?(?:function|const|let|class)\\s+${sym}\\b|\\bexport\\s*\\{[^}]*\\b${sym}\\b`);
      if (!expRe.test(srcContent)) {
        fail(`Canonical symbol "${sym}" documented in norms is not exported by ${file}.`);
      }
    }
  }

  // 0d. Check .agents/CONTEXT_MAP.md freshness against generated GPS map
  {
    const mapAbs = path.join(rootDir, '.agents/CONTEXT_MAP.md');
    if (fs.existsSync(mapAbs)) {
      const actualMap = fs.readFileSync(mapAbs, 'utf8').replace(/\r\n/g, '\n').trim();
      const expectedMap = generateContextMap(rootDir).replace(/\r\n/g, '\n').trim();
      if (actualMap !== expectedMap) {
        fail('CONTEXT_MAP.md is out of date. Run "npm.cmd run map" to regenerate.');
      }
    }
  }

  // 1. Check UTF-8 integrity (no replacement characters \uFFFD) across all source/doc files
  const textFiles = TEXT_SCAN_DIRS.flatMap((d) => collectFiles(rootDir, d, ['.js', '.html', '.css', '.md']));
  for (const rel of ['GEMINI.md', 'TODOLIST.md', 'CHANGELOG.md', ...textFiles]) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, 'utf8');
    if (content.includes('\uFFFD')) {
      fail(`Corrupted UTF-8 encoding (replacement character \\uFFFD found) in ${rel}. Always save files as UTF-8!`);
    }
  }

  // 2. Collect and check all JS files (line cap, layer classification & dependencies, SQL/fetch rules)
  const jsFiles = SCAN_DIRS.flatMap((d) => collectFiles(rootDir, d, ['.js']));
  for (const rel of jsFiles) {
    const abs = path.join(rootDir, rel);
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

    // ADR-004: Every file in src/ must belong to a known layer (0..3) and respect dependency direction
    const layer = classifyBackendLayer(rel);
    if (layer === -1) {
      fail(
        `Unclassified backend module ${rel} (ADR-004). Place it in src/domain/, src/db/, src/services/, or src/routes/, or register it in scripts/check-codebase.js.`
      );
    }

    const importMatches = [...content.matchAll(/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    if (layer === 0) {
      for (const imp of importMatches) {
        if (/(?:^|\/)(?:db|sheets|auth|email|backup|exporters|services|routes)(?:\.js|\/|$)/.test(imp)) {
          fail(`Layer 0 file ${rel} must not import higher-layer module "${imp}" (ADR-004).`);
        }
      }
    } else if (layer === 1) {
      for (const imp of importMatches) {
        if (/(?:^|\/)(?:sheets|auth|email|backup|exporters|services|routes)(?:\.js|\/|$)/.test(imp)) {
          fail(`Layer 1 Data file ${rel} must not import higher-layer service/route "${imp}" (ADR-004).`);
        }
      }
    } else if (layer === 2) {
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
  for (const htmlRel of ['public/admin.html', 'public/index.html', 'public/participant.html', 'public/kiosk.html']) {
    const htmlAbs = path.join(rootDir, htmlRel);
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
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const adminHtml = fs.readFileSync(path.join(rootDir, 'public/admin.html'), 'utf8');
    const expectedVerString = `Verze ${pkg.version}`;
    if (!adminHtml.includes(expectedVerString)) {
      fail(
        `Version mismatch: package.json is "${pkg.version}", but public/admin.html does not contain "${expectedVerString}" in the About dialog.`
      );
    }
  } catch (err) {
    fail(`Could not verify version consistency: ${err.message}`);
  }

  return { errors, warnings, jsFiles, textFiles };
}

/**
 * Checks JavaScript syntax for the given relative files in parallel using node --check.
 * @param {string} rootDir
 * @param {string[]} jsFiles
 * @returns {Promise<string[]>}
 */
export async function checkJsSyntaxParallel(rootDir, jsFiles) {
  if (!Array.isArray(jsFiles) || jsFiles.length === 0) return [];
  const concurrency = Math.min(16, Math.max(4, os.availableParallelism?.() || 8));
  const syntaxErrors = new Array(jsFiles.length).fill(null);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < jsFiles.length) {
      const idx = nextIdx++;
      const rel = jsFiles[idx];
      const abs = path.join(rootDir, rel);
      try {
        await execFileAsync(process.execPath, ['--check', abs], { encoding: 'utf8' });
      } catch (err) {
        const detail = (err.stderr || err.message || '').toString().trim();
        syntaxErrors[idx] = `Syntax error in ${rel}:\n${detail}`;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, jsFiles.length) }, () => worker()));
  return syntaxErrors.filter(Boolean);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  console.log('🔍 Running MCAdmin Codebase & Architecture Fitness Functions...');
  const { errors: fastErrors, warnings, jsFiles, textFiles } = runFastGuardrailChecks(ROOT);
  const syntaxErrors = await checkJsSyntaxParallel(ROOT, jsFiles);
  const allErrors = [...fastErrors, ...syntaxErrors];

  for (const w of warnings) {
    console.warn(`⚠️ [WARN] ${w}`);
  }
  for (const e of allErrors) {
    console.error(`❌ [FAIL] ${e}`);
  }

  if (allErrors.length > 0) {
    console.error(`\n💥 Guardrail check failed with ${allErrors.length} error(s) and ${warnings.length} warning(s).`);
    process.exit(1);
  } else {
    console.log(`✅ All ${jsFiles.length} JS files, ${CHARTER_ROLES.length} role charters & ${textFiles.length} source/doc files passed syntax, UTF-8, layer, symbol-drift, HTML ID, version, and architectural fitness checks (${warnings.length} legacy monolith warning(s)).`);
  }
}
