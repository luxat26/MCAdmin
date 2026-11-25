import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCAN_DIRS = ['src', 'public', 'scripts', 'test'];
const EXTENSIONS = ['.js', '.html', '.css'];
const MAX_SNIPPET_LEN = 160;

function collectCodeFiles(rootDir, dirRel, acc = []) {
  const fullDir = path.join(rootDir, dirRel);
  if (!fs.existsSync(fullDir)) return acc;
  const entries = fs.readdirSync(fullDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const relPath = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) {
      collectCodeFiles(rootDir, relPath, acc);
    } else if (entry.isFile() && EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      acc.push(relPath);
    }
  }
  return acc;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDefinitionLine(ext, line, needle) {
  if (ext === '.js') {
    if (/^\s*export\s+(?:async\s+)?(?:function|const|let|var|class|default)\b/.test(line)) return true;
    if (/^\s*export\s*\{/.test(line)) return true;
    if (/^(?:async\s+)?function\s+[A-Za-z_$]/.test(line)) return true;
    if (/^(?:const|let)\s+[A-Za-z_$][\w$]*\s*=/.test(line)) return true;
    if (/\bwindow\.[A-Za-z_$][\w$]*\s*=/.test(line)) return true;
    if (/\b(?:router|app|[A-Za-z_$][\w$]*Router)\.(?:get|post|put|patch|delete|use)\s*\(/.test(line)) return true;
    return false;
  }
  if (ext === '.html') {
    for (const match of line.matchAll(/\bid="([^"]+)"/g)) {
      if (match[1].toLowerCase().includes(needle)) return true;
    }
    return false;
  }
  if (ext === '.css') {
    const braceIdx = line.indexOf('{');
    if (braceIdx === -1 || /^\s*\/\*/.test(line)) return false;
    return line.slice(0, braceIdx).toLowerCase().includes(needle);
  }
  return false;
}

function formatSnippet(line) {
  const trimmed = line.trim();
  return trimmed.length > MAX_SNIPPET_LEN ? `${trimmed.slice(0, MAX_SNIPPET_LEN - 3)}...` : trimmed;
}

function isDirectDeclaration(ext, line, needle) {
  const esc = escapeRegExp(needle);
  if (ext === '.js') {
    if (new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?(?:function|class)\\s+${esc}\\b`, 'i').test(line)) return true;
    if (new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${esc}\\b`, 'i').test(line)) return true;
    if (new RegExp(`\\bwindow\\.${esc}\\b\\s*=`, 'i').test(line)) return true;
    if (new RegExp(`\\.(?:get|post|put|patch|delete|use)\\s*\\(\\s*['"\`][^'"\`]*${esc}`, 'i').test(line)) return true;
    return false;
  }
  if (ext === '.html') {
    for (const match of line.matchAll(/\bid="([^"]+)"/g)) {
      if (match[1].toLowerCase() === needle) return true;
    }
    return false;
  }
  return false;
}

/**
 * Searches codebase definitions and references for a query string.
 * @param {string} rootDir
 * @param {string} query
 * @param {{ dir?: string, exportsOnly?: boolean, limit?: number }} [options]
 * @returns {{ definitions: Array<{file:string, line:number, text:string}>, references: Array<{file:string, line:number, text:string}>, totalDefinitions: number, totalReferences: number, shown: number }}
 */
export function findInCodebase(rootDir, query, { dir = '', exportsOnly = false, limit = 40 } = {}) {
  const rawQuery = String(query || '').trim();
  const needle = rawQuery.toLowerCase();
  if (!needle) {
    return { definitions: [], references: [], totalDefinitions: 0, totalReferences: 0, shown: 0 };
  }

  const cleanDir = String(dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const maxItems = Math.max(1, Number(limit) || 40);
  const wordRe = new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(needle)}([^A-Za-z0-9_$]|$)`, 'i');

  const files = SCAN_DIRS.flatMap((d) => collectCodeFiles(rootDir, d)).filter(
    (rel) => !cleanDir || rel === cleanDir || rel.startsWith(`${cleanDir}/`)
  );

  const directDefs = [];
  const exactDefs = [];
  const partialDefs = [];
  const references = [];

  for (const rel of files) {
    const ext = path.posix.extname(rel);
    const lines = fs.readFileSync(path.join(rootDir, rel), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.toLowerCase().includes(needle)) continue;
      const entry = { file: rel, line: i + 1, text: formatSnippet(line) };
      if (isDefinitionLine(ext, line, needle)) {
        if (isDirectDeclaration(ext, line, needle)) directDefs.push(entry);
        else if (wordRe.test(line)) exactDefs.push(entry);
        else partialDefs.push(entry);
      } else if (!exportsOnly) {
        references.push(entry);
      }
    }
  }

  const definitions = [...directDefs, ...exactDefs, ...partialDefs];
  const shownDefs = definitions.slice(0, maxItems);
  const remaining = Math.max(0, maxItems - shownDefs.length);
  const shownRefs = exportsOnly ? [] : references.slice(0, remaining);

  return {
    definitions: shownDefs,
    references: shownRefs,
    totalDefinitions: definitions.length,
    totalReferences: exportsOnly ? 0 : references.length,
    shown: shownDefs.length + shownRefs.length,
  };
}

function parseCliArgs(argv) {
  let dir = '';
  let exportsOnly = false;
  let limit = 40;
  const queryParts = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--exports') {
      exportsOnly = true;
    } else if (arg === '--dir' && i + 1 < argv.length) {
      dir = argv[++i];
    } else if (arg.startsWith('--dir=')) {
      dir = arg.slice(6);
    } else if (arg === '--limit' && i + 1 < argv.length) {
      limit = Math.max(1, Number(argv[++i]) || 40);
    } else if (arg.startsWith('--limit=')) {
      limit = Math.max(1, Number(arg.slice(8)) || 40);
    } else if (!arg.startsWith('--')) {
      queryParts.push(arg);
    }
  }

  return { query: queryParts.join(' ').trim(), dir, exportsOnly, limit };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { query, dir, exportsOnly, limit } = parseCliArgs(process.argv.slice(2));
  if (!query) {
    console.error('Použití: npm.cmd run find -- <dotaz> [--dir src|public|test] [--exports] [--limit 40]');
    process.exit(1);
  }

  const res = findInCodebase(process.cwd(), query, { dir, exportsOnly, limit });
  for (const item of res.definitions) {
    console.log(`[DEF] ${item.file}:${item.line}  ${item.text}`);
  }
  for (const item of res.references) {
    console.log(`[REF] ${item.file}:${item.line}  ${item.text}`);
  }
  console.log(`Nalezeno: ${res.totalDefinitions} definic, ${res.totalReferences} referencí (zobrazeno ${res.shown}).`);
}
