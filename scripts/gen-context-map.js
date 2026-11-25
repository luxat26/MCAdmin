import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LEGACY_MONOLITHS = new Set([
  'src/sheets.js',
  'public/js/admin.js',
  'public/js/form.js',
]);

const MAX_EXPORTS = 6;

const LAYER_0_FILES =new Set(['src/config.js', 'src/fields.js', 'src/validate.js', 'src/stats.js']);
const LAYER_2_FILES = new Set(['src/auth.js', 'src/sheets.js', 'src/email.js', 'src/backup.js', 'src/exporters.js']);

const NON_JS_ROLES = {
  'public/admin.html': 'Win98 Admin UI (registrace, statistiky, pošta, servis, NFC kiosek)',
  'public/index.html': 'Form Studio UI (builder formulářů, ubytování)',
  'public/participant.html': 'Veřejný registrační formulář (/f/:slug)',
  'public/kiosk.html': 'Veřejný NFC kiosek & osobní karta (/kiosk)',
  'public/css/win98.css': 'Win98 admin styly, modaly, kiosek, filtry',
  'public/css/participant.css': 'Liquid Glass styly pro veřejný formulář',
  'public/css/kiosk.css': 'Liquid Glass styly pro NFC kiosek',
};

const JS_FALLBACK_ROLES = {
  'src/server.js': 'Express 5 vstupní bod, port 3000, routy & scheduler',
  'public/js/admin.js': 'Legacy Win98 Admin UI vstupní bod (registrace, modal, filtry)',
  'public/js/form.js': 'Legacy Form Studio UI vstupní bod',
};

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
  return acc.sort();
}

function classifyLayer(rel) {
  if (LAYER_0_FILES.has(rel) || rel.startsWith('src/domain/')) return 'L0';
  if (rel === 'src/db.js' || rel.startsWith('src/db/')) return 'L1';
  if (LAYER_2_FILES.has(rel) || rel.startsWith('src/services/')) return 'L2';
  if (rel === 'src/server.js' || rel.startsWith('src/routes/')) return 'L3';
  return 'L?';
}

function extractExports(content) {
  const names = [];
  const seen = new Set();
  const addName = (name) => {
    const clean = name.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    names.push(clean);
  };

  for (const m of content.matchAll(/^\s*export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    addName(m[1]);
  }
  for (const m of content.matchAll(/^\s*export\s*\{([\s\S]*?)\}/gm)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!cleaned) continue;
      const asMatch = cleaned.match(/^[^\s]+\s+as\s+([A-Za-z_$][\w$]*)$/);
      addName(asMatch ? asMatch[1] : cleaned);
    }
  }
  if (names.length === 0) {
    const reExports = [...content.matchAll(/^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    if (reExports.length > 0) return `re-export ${reExports.join(', ')}`;
    return '';
  }
  // Bez backticků a max 6 názvů: mapa musí zůstat pod stropem 24 KB (workflow-guardrails).
  const head = names.slice(0, MAX_EXPORTS).join(', ');
  return names.length > MAX_EXPORTS ? `${head} (+${names.length - MAX_EXPORTS})` : head;
}

function formatLineLabel(rel, lineCount) {
  return LEGACY_MONOLITHS.has(rel) ? `${lineCount} ⚠️` : String(lineCount);
}

function extractLandmarks(rootDir, rel) {
  const abs = path.join(rootDir, rel);
  if (!fs.existsSync(abs)) return [];
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const items = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (rel === 'public/admin.html') {
      const m = line.match(/<!--\s*={3,}\s*(.+?)\s*={3,}\s*-->/);
      if (m) {
        const snippet = [lines[i + 1] || '', lines[i + 2] || ''].join(' ');
        const winId = snippet.match(/class="[^"]*win-window[^"]*"[^>]*\bid="([^"]+)"/) || snippet.match(/\bid="([^"]+)"[^>]*class="[^"]*win-window/);
        const firstId = winId || snippet.match(/\bid="([^"]+)"/);
        const idHint = firstId ? ` (#${firstId[1]})` : '';
        const title = m[1].replace(/\s*\([^)]*\)/g, '').trim();
        items.push(`L${i + 1} ${title}${idHint}`);
      }
    } else if (rel === 'public/css/win98.css') {
      const m = line.match(/^\/\*\s*([^*].*?)\s*\*\/$/);
      if (m) {
        const clean = m[1].replace(/^=+\s*|\s*=+$/g, '').trim();
        if (clean) items.push(`L${i + 1} ${clean}`);
      }
    } else {
      const m = line.match(/^\/\/\s*[-=]{10,}\s*(.+?)\s*[-=]*$/);
      if (m) {
        const clean = m[1].replace(/[-=]+$/g, '').trim();
        if (clean) items.push(`L${i + 1} ${clean}`);
      }
    }
  }
  return items;
}

/**
 * Generates the compact machine-readable GPS map for .agents/CONTEXT_MAP.md.
 * @param {string} [rootDir=process.cwd()]
 * @returns {string}
 */
export function generateContextMap(rootDir = process.cwd()) {
  const srcFiles = collectFiles(rootDir, 'src', ['.js']);
  const layerOrder = { L0: 0, L1: 1, L2: 2, L3: 3, 'L?': 4 };
  srcFiles.sort((a, b) => (layerOrder[classifyLayer(a)] - layerOrder[classifyLayer(b)]) || a.localeCompare(b));

  const backendRows = srcFiles.map((rel) => {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const lineCount = content.split(/\r?\n/).length;
    const exportsSummary = extractExports(content) || JS_FALLBACK_ROLES[rel] || '—';
    return `| ${classifyLayer(rel)} | \`${rel}\` | ${formatLineLabel(rel, lineCount)} | ${exportsSummary} |`;
  });

  const feFiles = [
    ...collectFiles(rootDir, 'public/js', ['.js']),
    ...collectFiles(rootDir, 'public', ['.html']).filter((f) => !f.includes('/', 'public/'.length)),
    ...collectFiles(rootDir, 'public/css', ['.css']),
  ];
  const frontendRows = feFiles.map((rel) => {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const lineCount = content.split(/\r?\n/).length;
    const summary = rel.endsWith('.js')
      ? (extractExports(content) || JS_FALLBACK_ROLES[rel] || 'Klientský modul')
      : (NON_JS_ROLES[rel] || 'UI šablona / styl');
    return `| \`${rel}\` | ${formatLineLabel(rel, lineCount)} | ${summary} |`;
  });

  const landmarkFiles = [
    'public/admin.html',
    'public/css/win98.css',
    'public/js/admin.js',
    'public/js/form.js',
  ];
  const landmarkLines = landmarkFiles
    .map((rel) => [rel, extractLandmarks(rootDir, rel)])
    .filter(([, items]) => items.length > 0)
    .map(([rel, items]) => `- **\`${rel}\`**: ${items.join(' · ')}`);

  const testCount = collectFiles(rootDir, 'test', ['.test.js']).length;

  return [
    '<!-- AUTO-GENERATED by scripts/gen-context-map.js (npm.cmd run map). Do not edit manually. -->',
    '# 🧭 MCAdmin – Strojová GPS mapa kódu (`.agents/CONTEXT_MAP.md`)',
    '',
    '> Modulární limit: max 600 ř./modul (`⚠️` = starší monolit). Používej `L<řádek>` kotvy níže pro přímé `read_file`.',
    '',
    '## 1. Backend (`src/` – ADR-004)',
    '',
    '| Vrstva | Soubor | Řádky | Hlavní exporty |',
    '| :--- | :--- | ---: | :--- |',
    ...backendRows,
    '',
    '## 2. Frontend (`public/` – ADR-005)',
    '',
    '| Soubor | Řádky | Hlavní exporty / role |',
    '| :--- | ---: | :--- |',
    ...frontendRows,
    '',
    '## 3. Monolith Landmarks (`file:line`)',
    '',
    ...landmarkLines,
    '',
    '## 4. Test Suites (`test/`)',
    '',
    `Celkem **${testCount}** sad v \`test/*.test.js\` (název sady = oblast, např. \`catalogs-*.test.js\`).`,
    'Cílený běh: `npm.cmd test -- test/<soubor>.test.js` · Plná kontrola: `npm.cmd run check && npm.cmd test`',
    '',
  ].join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = process.cwd();
  const mapPath = path.join(rootDir, '.agents', 'CONTEXT_MAP.md');
  const generated = generateContextMap(rootDir);

  if (process.argv.includes('--check')) {
    const current = fs.existsSync(mapPath)
      ? fs.readFileSync(mapPath, 'utf8').replace(/\r\n/g, '\n').trim()
      : '';
    if (current !== generated.trim()) {
      console.error('❌ .agents/CONTEXT_MAP.md is out of date. Run "npm.cmd run map".');
      process.exit(1);
    }
    console.log('✅ .agents/CONTEXT_MAP.md is up to date.');
  } else {
    fs.writeFileSync(mapPath, generated, 'utf8');
    const lines = generated.split('\n').length;
    const bytes = Buffer.byteLength(generated, 'utf8');
    console.log(`🗺️ Generated .agents/CONTEXT_MAP.md (${lines} lines, ${bytes} B).`);
  }
}
