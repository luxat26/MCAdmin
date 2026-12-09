import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'https://mcadmin-web-production.up.railway.app';
const STATUS_LABELS = { new: '🆕 Nový', in_progress: '⏳ V řešení', resolved: '✅ Vyřešeno', rejected: '❌ Zamítnuto' };
const CATEGORY_LABELS = { idea: '💡 Nápad', bug: '🐛 Chyba', change: '🔧 Úprava' };

function loadEnvPreservingExisting() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const saved = {
    TICKETS_API_TOKEN: process.env.TICKETS_API_TOKEN,
    TICKETS_API_URL: process.env.TICKETS_API_URL
  };
  try {
    process.loadEnvFile(envPath);
  } catch {}
  if (saved.TICKETS_API_TOKEN !== undefined) process.env.TICKETS_API_TOKEN = saved.TICKETS_API_TOKEN;
  if (saved.TICKETS_API_URL !== undefined) process.env.TICKETS_API_URL = saved.TICKETS_API_URL;
}

function parseCliArgs(argv) {
  const positionals = [];
  const opts = { local: false, url: '', status: '', category: '', q: '', note: undefined, saveImages: false, noImages: false, json: false, all: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--local') opts.local = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--save-images') opts.saveImages = true;
    else if (arg === '--no-images') opts.noImages = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--url' && i + 1 < argv.length) opts.url = argv[++i];
    else if (arg === '--status' && i + 1 < argv.length) opts.status = argv[++i];
    else if (arg === '--category' && i + 1 < argv.length) opts.category = argv[++i];
    else if ((arg === '--q' || arg === '--search') && i + 1 < argv.length) opts.q = argv[++i];
    else if (arg === '--note' && i + 1 < argv.length) opts.note = argv[++i];
    else if (!arg.startsWith('--')) positionals.push(arg);
  }
  const command = positionals[0] || 'dump';
  return { command, id: positionals[1] ? Number(positionals[1]) : null, opts };
}

function saveTicketImages(ticket) {
  const atts = Array.isArray(ticket?.attachments) ? ticket.attachments : [];
  if (!atts.length) return [];
  const dir = path.join(ROOT, 'scratch', 'tickets');
  fs.mkdirSync(dir, { recursive: true });
  const savedPaths = [];
  atts.forEach((att, idx) => {
    const m = /^data:image\/([a-z0-9+]+);base64,([A-Za-z0-9+/=]+)$/i.exec(String(att?.dataUrl || '').trim());
    if (!m) return;
    const rawExt = m[1].toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    const filePath = path.join(dir, `ticket-${Number(ticket.id)}-${idx + 1}.${ext}`);
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
    savedPaths.push(filePath);
  });
  return savedPaths;
}

function formatContext(ctx) {
  if (!ctx || typeof ctx !== 'object') return 'N/A';
  const parts = [];
  if (ctx.activeWindow || ctx.activeView || ctx.view) parts.push(`Okno: ${ctx.activeWindow || ctx.activeView || ctx.view}`);
  if (ctx.url || ctx.path) parts.push(`Cesta: ${ctx.url || ctx.path}`);
  if (ctx.viewport || ctx.resolution || ctx.screen) parts.push(`Rozlišení: ${ctx.viewport || ctx.resolution || ctx.screen}`);
  if (ctx.userAgent || ctx.ua) parts.push(`UA: ${ctx.userAgent || ctx.ua}`);
  return parts.length ? parts.join(' | ') : 'N/A';
}

function formatTicketBlock(t, savedFiles = []) {
  const cat = CATEGORY_LABELS[t.category] || t.category;
  const st = STATUS_LABELS[t.status] || t.status;
  const author = t.author_name ? `${t.author_name} <${t.author_email}>` : t.author_email || 'Neznámý';
  const lines = [
    `### Ticket #${t.id}: ${t.subject}`,
    `- **Stav:** ${st} (\`${t.status}\`) | **Kategorie:** ${cat} (\`${t.category}\`)`,
    `- **Autor:** ${author} | **Vytvořeno:** ${t.created_at} | **Aktualizováno:** ${t.updated_at || '—'}`,
    `- **Kontext:** ${formatContext(t.context)}`,
    `- **Popis:**\n  ${String(t.description || '').replace(/\r?\n/g, '\n  ')}`,
    `- **Poznámka správce:** ${t.admin_note ? t.admin_note : '*(žádná)*'}${t.resolved_by ? ` (zapsal: ${t.resolved_by})` : ''}`,
    `- **Přílohy:** ${Number(t.attachmentCount ?? t.attachments?.length ?? 0)}`
  ];
  for (const fp of savedFiles) lines.push(`  - Uloženo: \`${fp}\``);
  return lines.join('\n');
}

async function apiRequest(baseUrl, token, reqPath, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${token}`, 'X-Requested-With': 'fetch' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return data;
}

async function main() {
  loadEnvPreservingExisting();
  const { command, id, opts } = parseCliArgs(process.argv.slice(2));
  const token = String(process.env.TICKETS_API_TOKEN || '').trim();
  if (!token) {
    console.error('❌ Chybí TICKETS_API_TOKEN. Nastavte proměnnou TICKETS_API_TOKEN v .env nebo prostředí (min. 16 znaků).');
    process.exit(1);
  }
  const baseUrl = (opts.local ? 'http://localhost:3000' : (opts.url || process.env.TICKETS_API_URL || DEFAULT_URL)).replace(/\/$/, '');

  if (command === 'dump' || command === 'list') {
    const qs = new URLSearchParams({ includeAttachments: '0' });
    const effStatus = opts.status || (opts.all ? 'all' : 'open');
    if (effStatus && effStatus !== 'all') qs.set('status', effStatus);
    if (opts.category) qs.set('category', opts.category);
    if (opts.q) qs.set('q', opts.q);
    const data = await apiRequest(baseUrl, token, `/api/admin/feedback?${qs.toString()}`);
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const wantImages = command === 'dump' || opts.saveImages;
    const savedByTicket = new Map();

    if (wantImages) {
      for (const t of rows) {
        if (Number(t.attachmentCount || 0) > 0) {
          const detail = await apiRequest(baseUrl, token, `/api/admin/feedback/${Number(t.id)}`);
          savedByTicket.set(Number(t.id), saveTicketImages(detail.ticket));
        }
      }
    }

    if (opts.json) {
      console.log(JSON.stringify({ ...data, savedImages: Object.fromEntries(savedByTicket) }, null, 2));
      return;
    }

    const s = data.summary || {};
    console.log(`📊 Souhrn (${baseUrl}): Celkem ${s.total || 0} | Nové ${s.newCount || 0} | V řešení ${s.inProgressCount || 0} | Vyřešeno ${s.resolvedCount || 0} | Zamítnuto ${s.rejectedCount || 0}\n`);
    if (!rows.length) {
      console.log('(Žádné tickety neodpovídají filtru.)');
      return;
    }
    console.log(rows.map((t) => formatTicketBlock(t, savedByTicket.get(Number(t.id)) || [])).join('\n\n'));
    return;
  }

  if (command === 'get') {
    if (!Number.isInteger(id) || id <= 0) {
      console.error('❌ Použití: npm.cmd run tickets -- get <id> [--no-images]');
      process.exit(1);
    }
    const data = await apiRequest(baseUrl, token, `/api/admin/feedback/${id}`);
    const savedFiles = opts.noImages ? [] : saveTicketImages(data.ticket);
    if (opts.json) {
      console.log(JSON.stringify({ ...data, savedImages: savedFiles }, null, 2));
      return;
    }
    console.log(data.aiPrompt || formatTicketBlock(data.ticket, savedFiles));
    if (savedFiles.length) {
      console.log('\n🖼️ Uložené přílohy:');
      savedFiles.forEach((fp) => console.log(`- ${fp}`));
    }
    return;
  }

  if (command === 'update') {
    if (!Number.isInteger(id) || id <= 0) {
      console.error('❌ Použití: npm.cmd run tickets -- update <id> [--status new|in_progress|resolved|rejected] [--note "..."]');
      process.exit(1);
    }
    const payload = {};
    if (opts.status) payload.status = opts.status;
    if (opts.note !== undefined) payload.adminNote = opts.note;
    if (!Object.keys(payload).length) {
      console.error('❌ Zadejte alespoň --status nebo --note.');
      process.exit(1);
    }
    const data = await apiRequest(baseUrl, token, `/api/admin/feedback/${id}`, { method: 'PATCH', body: payload });
    const t = data.ticket;
    console.log(`✅ Ticket #${t.id} aktualizován: status=${t.status}${t.admin_note ? ` | poznámka="${t.admin_note}"` : ''}`);
    return;
  }

  console.error(`❌ Neznámý příkaz "${command}". Dostupné: dump, list, get <id>, update <id>`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`❌ Chyba: ${err.message}`);
  process.exit(1);
});
