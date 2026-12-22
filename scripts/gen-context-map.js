import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LEGACY_MONOLITHS = new Set([]);

const LAYER_0_FILES = new Set(['src/config.js', 'src/fields.js', 'src/validate.js', 'src/stats.js']);
const LAYER_2_FILES = new Set(['src/auth.js', 'src/sheets.js', 'src/email.js', 'src/backup.js', 'src/exporters.js']);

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

function classifyBackendGroup(rel) {
  if (LAYER_0_FILES.has(rel) || rel.startsWith('src/domain/')) return 'L0';
  if (rel.startsWith('src/db/repos/')) return 'L1_REPOS';
  if (rel === 'src/db.js' || rel.startsWith('src/db/')) return 'L1_DATA';
  if (LAYER_2_FILES.has(rel) || rel.startsWith('src/services/')) return 'L2';
  if (rel === 'src/server.js' || rel.startsWith('src/routes/')) return 'L3';
  return 'OTHER';
}

function classifyFrontendGroup(rel) {
  if (rel.startsWith('public/js/admin/core/')) return 'WIN98_CORE';
  if (rel === 'public/js/admin.js' || rel.startsWith('public/js/admin/windows/')) return 'WIN98_WINDOWS';
  if (rel === 'public/js/form.js' || rel.startsWith('public/js/form/')) return 'FORM_STUDIO';
  if (rel.startsWith('public/js/')) return 'PUBLIC_SHARED';
  return 'HTML_CSS';
}

// Files sharing a folder are grouped as `dir/{a.js, b.js}` to keep the map under its byte budget.
function formatPathList(paths) {
  const groups = new Map();
  for (const rel of paths) {
    const key = LEGACY_MONOLITHS.has(rel) ? rel : path.posix.dirname(rel);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rel);
  }
  return [...groups.entries()].map(([key, rels]) => {
    if (LEGACY_MONOLITHS.has(key)) return `\`${key}\` ⚠️`;
    if (rels.length === 1) return `\`${rels[0]}\``;
    return `\`${key}/{${rels.map((rel) => path.posix.basename(rel)).join(', ')}}\``;
  }).join(', ');
}

function extractLandmarks(rootDir, rel) {
  const abs = path.join(rootDir, rel);
  if (!fs.existsSync(abs)) return [];
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  const items = [];

  if (rel === 'public/css/win98.css') {
    const raw = [];
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\/\*\s*([^*].*?)\s*\*\/$/);
      if (!m) continue;
      const clean = m[1]
        .replace(/^=+\s*|\s*=+$/g, '')
        .replace(/\s*\([^)]*\)/g, '')
        .replace(/\s+[–-]\s+.*$/, '')
        .split(',')[0]
        .trim();
      if (clean) raw.push({ line: i + 1, label: clean });
    }
    for (let j = 0; j < raw.length; j++) {
      const nextLine = j + 1 < raw.length ? raw[j + 1].line : lines.length + 1;
      const span = nextLine - raw[j].line;
      if (span >= 35 || j === raw.length - 1) {
        items.push(`L${raw[j].line} ${raw[j].label}`);
      }
    }
    return items;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (rel === 'public/admin.html') {
      const m = line.match(/<!--\s*={3,}\s*(.+?)\s*={3,}\s*-->/);
      if (m) {
        const snippet = [lines[i + 1] || '', lines[i + 2] || ''].join(' ');
        const winId = snippet.match(/class="[^"]*win-window[^"]*"[^>]*\bid="([^"]+)"/) || snippet.match(/\bid="([^"]+)"[^>]*class="[^"]*win-window/);
        const firstId = winId || snippet.match(/\bid="([^"]+)"/);
        const idHint = firstId ? ` (#${firstId[1]})` : '';
        const title = m[1]
          .replace(/\s*\([^)]*\)/g, '')
          .replace(/^(?:VIEW \d+|MODAL|FULLSCREEN WINDOW|PANEL [AB]|STANDALONE SERVICE WINDOW):\s*/i, '')
          .trim();
        items.push(`L${i + 1} ${title}${idHint}`);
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
 * Generates the compact, merge-friendly GPS map for .agents/CONTEXT_MAP.md.
 * @param {string} [rootDir=process.cwd()]
 * @returns {string}
 */
export function generateContextMap(rootDir = process.cwd()) {
  const srcFiles = collectFiles(rootDir, 'src', ['.js']);
  const backendGroups = { L0: [], L1_DATA: [], L1_REPOS: [], L2: [], L3: [], OTHER: [] };
  for (const rel of srcFiles) {
    backendGroups[classifyBackendGroup(rel)].push(rel);
  }

  const backendLines = [
    ['L0 Domain & Config', backendGroups.L0],
    ['L1 Data (`src/db`)', backendGroups.L1_DATA],
    ['L1 Repos (`src/db/repos`)', backendGroups.L1_REPOS],
    ['L2 Services', backendGroups.L2],
    ['L3 Routes & Server', backendGroups.L3],
    ['Ostatní (`src/`)', backendGroups.OTHER],
  ]
    .filter(([, list]) => list.length > 0)
    .map(([label, list]) => `- **${label}:** ${formatPathList(list)}`);

  const feFiles = [
    ...collectFiles(rootDir, 'public/js', ['.js']),
    ...collectFiles(rootDir, 'public', ['.html']).filter((f) => !f.includes('/', 'public/'.length)),
    ...collectFiles(rootDir, 'public/css', ['.css']),
  ];
  const frontendGroups = { WIN98_CORE: [], WIN98_WINDOWS: [], FORM_STUDIO: [], PUBLIC_SHARED: [], HTML_CSS: [] };
  for (const rel of feFiles) {
    frontendGroups[classifyFrontendGroup(rel)].push(rel);
  }

  const frontendLines = [
    ['Win98 Core', frontendGroups.WIN98_CORE],
    ['Win98 Windows', frontendGroups.WIN98_WINDOWS],
    ['Form Studio', frontendGroups.FORM_STUDIO],
    ['Veřejné UI & Sdílené', frontendGroups.PUBLIC_SHARED],
    ['HTML & CSS', frontendGroups.HTML_CSS],
  ]
    .filter(([, list]) => list.length > 0)
    .map(([label, list]) => `- **${label}:** ${formatPathList(list)}`);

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
    '<!-- AUTO-GENERATED by scripts/gen-context-map.js (npm run map). Do not edit manually. -->',
    '# 🧭 MCAdmin – Štíhlá GPS mapa kódu',
    '',
    '> Modulární limit: max 600 ř./modul (`⚠️` = starší monolit).',
    '',
    '## 1. Backend (`src/` – ADR-004: `L0 -> L1 -> L2 -> L3`)',
    '',
    ...backendLines,
    '',
    '## 2. Frontend (`public/` – ADR-005)',
    '',
    ...frontendLines,
    '',
    '## 3. Monolith Landmarks (`file:line`)',
    '',
    ...landmarkLines,
    '',
    '## 4. Rychlé vyhledávání & Testy (`test/`)',
    '',
    '- **Hledání symbolů:** `npm run find -- <dotaz>` (`--dir src|public|test`, `--exports`, `--limit 40`)',
    `- **Testovací sady:** celkem **${testCount}** sad v \`test/*.test.js\` · cíleně \`npm test -- test/<soubor>.test.js\``,
    '- **Plná verifikace:** `npm run check && npm test` (Windows PowerShell: `npm.cmd`)',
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
      console.error('❌ .agents/CONTEXT_MAP.md is out of date. Run "npm run map".');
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
