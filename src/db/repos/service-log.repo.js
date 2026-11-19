// =============================================================================
//  Layer 1 Data Repository: Internal Service Error & Trouble Logs (ADR-001, ADR-004)
// =============================================================================

import { db, tx } from '../../db.js';
import { nowLocal } from '../../validate.js';

const MAX_SERVICE_LOGS = 2000;
const MAX_MESSAGE_LEN = 1000;
const MAX_DETAILS_LEN = 8000;
const VALID_LEVELS = new Set(['error', 'warn', 'info']);
const VALID_SOURCES = new Set(['server', 'auth', 'sheets', 'email', 'client', 'db', 'system']);

/**
 * Redacts common secret patterns (OAuth secrets, bearer tokens, session cookies, passwords)
 * so copied error logs never leak credentials.
 * @param {unknown} input
 * @returns {string}
 */
export function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = typeof input === 'string' ? input : String(input);
  text = text.replace(/GOCSPX-[A-Za-z0-9_-]+/g, '[REDACTED_OAUTH_SECRET]');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  text = text.replace(/(mc_sid|mc_oauth_state)=([^;\s&]+)/gi, '$1=[REDACTED]');
  text = text.replace(
    /("(?:password|pass|smtp_pass|smtpPass|client_secret|clientSecret|private_key|privateKey|token|access_token|refresh_token|authorization|cookie)"\s*:\s*")([^"]*)(")/gi,
    '$1[REDACTED]$3'
  );
  text = text.replace(
    /((?:password|pass|smtp_pass|client_secret|token|access_token|refresh_token)=)([^&\s]+)/gi,
    '$1[REDACTED]'
  );
  return text;
}

/**
 * Normalizes and truncates structured or string details for storage in service_logs.
 * @param {unknown} details
 * @returns {string}
 */
function normalizeDetails(details) {
  if (details === null || details === undefined || details === '') return '';
  let raw = '';
  if (typeof details === 'string') {
    raw = details;
  } else if (details instanceof Error) {
    raw = details.stack || details.message || String(details);
  } else {
    try {
      raw = JSON.stringify(details, null, 2);
    } catch {
      raw = String(details);
    }
  }
  const clean = redactSensitiveText(raw).trim();
  if (clean.length <= MAX_DETAILS_LEN) return clean;
  return `${clean.slice(0, MAX_DETAILS_LEN)}\n... [zkráceno, původní délka ${clean.length} znaků]`;
}

/**
 * Inserts a new internal trouble/error log entry inside tx() and prunes old rows.
 * Never throws so diagnostic logging cannot break application control flow.
 *
 * @param {{
 *   level?: 'error'|'warn'|'info',
 *   source?: 'server'|'auth'|'sheets'|'email'|'client'|'db'|'system',
 *   method?: string,
 *   path?: string,
 *   statusCode?: number|null,
 *   actor?: string,
 *   message?: string,
 *   details?: unknown
 * }} [entry={}]
 * @returns {number|null} Inserted row ID or null on failure
 */
export function insertServiceLog(entry = {}) {
  try {
    const level = VALID_LEVELS.has(String(entry.level || '').toLowerCase())
      ? String(entry.level).toLowerCase()
      : 'error';
    const source = VALID_SOURCES.has(String(entry.source || '').toLowerCase())
      ? String(entry.source).toLowerCase()
      : 'server';
    const method = String(entry.method || '').trim().toUpperCase().slice(0, 16);
    const reqPath = redactSensitiveText(String(entry.path || '').trim()).slice(0, 400);
    const statusNum = Number(entry.statusCode);
    const statusCode = Number.isInteger(statusNum) && statusNum >= 100 && statusNum <= 599 ? statusNum : null;
    const actor = redactSensitiveText(String(entry.actor || '').trim()).slice(0, 160);
    const rawMsg = redactSensitiveText(String(entry.message || 'Neznámá chyba aplikace').trim());
    const message = (rawMsg || 'Neznámá chyba aplikace').slice(0, MAX_MESSAGE_LEN);
    const details = normalizeDetails(entry.details);
    const ts = nowLocal();

    return tx(() => {
      const info = db
        .prepare(`
          INSERT INTO service_logs (ts, level, source, method, path, status_code, actor, message, details)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(ts, level, source, method, reqPath, statusCode, actor, message, details);

      const countRow = db.prepare('SELECT COUNT(*) AS n FROM service_logs').get();
      if (countRow && countRow.n > MAX_SERVICE_LOGS) {
        const overflow = countRow.n - MAX_SERVICE_LOGS;
        db.prepare(`
          DELETE FROM service_logs
          WHERE id IN (SELECT id FROM service_logs ORDER BY id ASC LIMIT ?)
        `).run(overflow);
      }
      return Number(info.lastInsertRowid);
    });
  } catch {
    return null;
  }
}

/**
 * Builds SQL WHERE clauses for filtering service_logs.
 * @param {{ level?: string, source?: string, search?: string }} filters
 * @returns {{ whereSql: string, args: unknown[] }}
 */
function buildWhereClause({ level = '', source = '', search = '' } = {}) {
  const where = [];
  const args = [];
  const lvl = String(level || '').trim().toLowerCase();
  if (lvl && lvl !== 'all' && VALID_LEVELS.has(lvl)) {
    where.push('level = ?');
    args.push(lvl);
  }
  const src = String(source || '').trim().toLowerCase();
  if (src && src !== 'all' && VALID_SOURCES.has(src)) {
    where.push('source = ?');
    args.push(src);
  }
  const q = String(search || '').trim();
  if (q) {
    const like = `%${q}%`;
    where.push('(message LIKE ? OR details LIKE ? OR path LIKE ? OR actor LIKE ? OR source LIKE ?)');
    args.push(like, like, like, like, like);
  }
  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    args
  };
}

/**
 * Paginated query of service_logs with summary KPI counts.
 * @param {{ page?: number, pageSize?: number, level?: string, source?: string, search?: string }} [filters={}]
 * @returns {{
 *   total: number,
 *   page: number,
 *   pages: number,
 *   pageSize: number,
 *   rows: object[],
 *   summary: { totalAll: number, errors: number, warnings: number, bySource: Record<string, number> }
 * }}
 */
export function queryServiceLogs({ page = 1, pageSize = 100, level = '', source = '', search = '' } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(250, Math.max(10, Number(pageSize) || 100));
  const { whereSql, args } = buildWhereClause({ level, source, search });

  const total = db.prepare(`SELECT COUNT(*) AS n FROM service_logs ${whereSql}`).get(...args).n;
  const rows = db
    .prepare(`SELECT * FROM service_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, safePageSize, (safePage - 1) * safePageSize);

  const totalAll = db.prepare('SELECT COUNT(*) AS n FROM service_logs').get().n;
  const errors = db.prepare("SELECT COUNT(*) AS n FROM service_logs WHERE level = 'error'").get().n;
  const warnings = db.prepare("SELECT COUNT(*) AS n FROM service_logs WHERE level = 'warn'").get().n;
  const sourceRows = db.prepare('SELECT source, COUNT(*) AS n FROM service_logs GROUP BY source').all();
  const bySource = {};
  for (const r of sourceRows) {
    bySource[r.source] = r.n;
  }

  return {
    total,
    page: safePage,
    pages: Math.max(1, Math.ceil(total / safePageSize)),
    pageSize: safePageSize,
    rows,
    summary: { totalAll, errors, warnings, bySource }
  };
}

/**
 * Formats recent service_logs into a compact, copy-paste-ready Markdown/text report
 * designed for sharing directly with developers or AI assistants for troubleshooting.
 *
 * @param {{ limit?: number, level?: string, source?: string, search?: string, appVersion?: string, baseUrl?: string }} [options={}]
 * @returns {{ count: number, text: string }}
 */
export function formatServiceLogsForCopy({
  limit = 50,
  level = '',
  source = '',
  search = '',
  appVersion = '',
  baseUrl = ''
} = {}) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const { whereSql, args } = buildWhereClause({ level, source, search });
  const rows = db
    .prepare(`SELECT * FROM service_logs ${whereSql} ORDER BY id DESC LIMIT ?`)
    .all(...args, safeLimit);

  const headerLines = [
    '=== MCAdmin Servisní Error Log ===',
    `Vygenerováno: ${nowLocal()}`,
    appVersion ? `Verze aplikace: ${appVersion}` : null,
    baseUrl ? `Prostředí / URL: ${baseUrl}` : null,
    `Filtr: level=${level || 'all'}, source=${source || 'all'}${search ? `, q="${search}"` : ''}`,
    `Počet záznamů v exportu: ${rows.length}`,
    ''
  ].filter((line) => line !== null);

  if (!rows.length) {
    headerLines.push('(Žádné záznamy neodpovídají zvolenému filtru.)');
    return { count: 0, text: headerLines.join('\n') };
  }

  const blocks = rows.map((r) => {
    const reqPart = [r.method, r.path].filter(Boolean).join(' ');
    const statusPart = r.status_code ? `HTTP ${r.status_code}` : '';
    const meta = [
      `#${r.id}`,
      r.ts,
      String(r.level || 'error').toUpperCase(),
      `[${r.source || 'server'}]`,
      reqPart || null,
      statusPart || null,
      r.actor ? `actor=${r.actor}` : null
    ]
      .filter(Boolean)
      .join(' | ');

    const lines = [meta, `Zpráva: ${r.message}`];
    if (r.details) {
      lines.push('Detaily:');
      lines.push(r.details);
    }
    lines.push('---');
    return lines.join('\n');
  });

  return {
    count: rows.length,
    text: `${headerLines.join('\n')}\n${blocks.join('\n')}`
  };
}

/**
 * Deletes all rows from service_logs inside tx().
 * @returns {{ cleared: boolean, deletedCount: number }}
 */
export function clearServiceLogs() {
  const deletedCount = tx(() => {
    const info = db.prepare('DELETE FROM service_logs').run();
    return Number(info.changes || 0);
  });
  return { cleared: true, deletedCount };
}
