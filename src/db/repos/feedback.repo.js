import { db, tx } from '../../db.js';
import { nowLocal, fold } from '../../validate.js';

/** Allowed feedback ticket category identifiers. */
export const FEEDBACK_CATEGORIES = ['idea', 'bug', 'change'];

/** Human-readable Czech labels for feedback ticket categories. */
const FEEDBACK_CATEGORY_LABELS = {
  idea: '💡 Nápad',
  bug: '🐛 Chyba',
  change: '🔧 Úprava'
};

/** Allowed feedback ticket workflow statuses. */
export const FEEDBACK_STATUSES = ['new', 'in_progress', 'resolved', 'rejected'];

/** Human-readable Czech labels for feedback ticket statuses. */
const FEEDBACK_STATUS_LABELS = {
  new: '🆕 Nový',
  in_progress: '⏳ V řešení',
  resolved: '✅ Vyřešeno',
  rejected: '❌ Zamítnuto'
};

/** Maximum number of image attachments allowed per feedback ticket. */
const MAX_FEEDBACK_ATTACHMENTS = 3;

/** Maximum allowed length of a base64 image data URL (~1.5 MB binary). */
export const MAX_ATTACHMENT_DATA_URL_LENGTH = 2_100_000;

const DATA_URL_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function hydrateTicketRow(row, { includeAttachments = true } = {}) {
  if (!row) return null;
  const parsedAttachments = safeJsonParse(row.attachments_json, []);
  const attachments = Array.isArray(parsedAttachments) ? parsedAttachments : [];
  const parsedContext = safeJsonParse(row.context_json, {});
  const context = parsedContext && typeof parsedContext === 'object' && !Array.isArray(parsedContext) ? parsedContext : {};

  const ticket = {
    id: Number(row.id),
    user_id: row.user_id == null ? null : Number(row.user_id),
    author_email: row.author_email || '',
    author_name: row.author_name || '',
    category: row.category || 'idea',
    subject: row.subject || '',
    description: row.description || '',
    attachmentCount: attachments.length,
    context,
    status: row.status || 'new',
    admin_note: row.admin_note || '',
    resolved_by: row.resolved_by || '',
    created_at: row.created_at || '',
    updated_at: row.updated_at || ''
  };
  if (includeAttachments) {
    ticket.attachments = attachments;
  }
  return ticket;
}

/**
 * Validates and normalizes feedback ticket image attachments (max 3 base64 image data URLs).
 *
 * @param {Array<string | { name?: string, dataUrl?: string, mimeType?: string }>} [attachments=[]]
 * @returns {Array<{ name: string, mimeType: string, dataUrl: string }>}
 */
export function validateFeedbackAttachments(attachments = []) {
  if (!Array.isArray(attachments)) {
    throw new Error('Přílohy musí být předány jako pole obrázků.');
  }
  if (attachments.length > MAX_FEEDBACK_ATTACHMENTS) {
    throw new Error('K ticketu lze přiložit maximálně 3 obrázky.');
  }

  return attachments.map((item) => {
    const isObj = item !== null && typeof item === 'object';
    const rawDataUrl = typeof item === 'string' ? item : isObj ? item.dataUrl : '';
    const dataUrl = typeof rawDataUrl === 'string' ? rawDataUrl.trim() : '';

    if (dataUrl.length > MAX_ATTACHMENT_DATA_URL_LENGTH) {
      throw new Error('Obrázek překračuje maximální povolenou velikost (1,5 MB).');
    }

    const match = DATA_URL_IMAGE_RE.exec(dataUrl);
    if (!match) {
      throw new Error('Nepodporovaný formát obrázku (povoleny PNG, JPEG, WebP, GIF).');
    }

    const rawName = isObj && item.name != null ? String(item.name).trim() : '';
    const name = (rawName || 'screenshot.jpg').slice(0, 120);
    const mimeType = `image/${match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase()}`;

    return { name, mimeType, dataUrl };
  });
}

const ALLOWED_FEEDBACK_CONTEXT_KEYS = [
  'activeWindow', 'activeView', 'view', 'url', 'path',
  'viewport', 'resolution', 'screen', 'userAgent', 'ua', 'appVersion'
];

function sanitizeFeedbackContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return {};
  const out = {};
  for (const key of ALLOWED_FEEDBACK_CONTEXT_KEYS) {
    if (!Object.hasOwn(context, key)) continue;
    const val = context[key];
    if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') continue;
    const clean = String(val).trim().slice(0, 300);
    if (clean) out[key] = clean;
  }
  return out;
}

/**
 * Creates a new feedback ticket inside an atomic SQLite transaction.
 *
 * @param {{ userId?: number | null, authorEmail?: string, authorName?: string, category?: string, subject?: string, description?: string, attachments?: Array, context?: object }} [options={}]
 * @returns {object}
 */
export function createFeedbackTicket({
  userId = null,
  authorEmail = '',
  authorName = '',
  category = 'idea',
  subject = '',
  description = '',
  attachments = [],
  context = {}
} = {}) {
  const cleanSubject = String(subject ?? '').trim();
  if (cleanSubject.length < 2) {
    throw new Error('Vyplňte stručný předmět ticketu (alespoň 2 znaky).');
  }
  if (cleanSubject.length > 160) {
    throw new Error('Předmět ticketu může mít maximálně 160 znaků.');
  }

  const cleanDescription = String(description ?? '').trim();
  if (cleanDescription.length < 3) {
    throw new Error('Vyplňte popis zpětné vazby nebo požadavku.');
  }
  if (cleanDescription.length > 8000) {
    throw new Error('Popis ticketu může mít maximálně 8000 znaků.');
  }

  const safeCategory = FEEDBACK_CATEGORIES.includes(category) ? category : 'idea';
  const safeAttachments = validateFeedbackAttachments(attachments ?? []);
  const safeContext = sanitizeFeedbackContext(context);
  const safeEmail = String(authorEmail ?? '').trim();
  const safeName = String(authorName ?? '').trim();

  const newId = tx(() => {
    const now = nowLocal();
    const res = db
      .prepare(`
        INSERT INTO feedback_tickets (
          user_id, author_email, author_name, category, subject, description,
          attachments_json, context_json, status, admin_note, resolved_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', '', '', ?, ?)
      `)
      .run(
        userId == null ? null : Number(userId),
        safeEmail,
        safeName,
        safeCategory,
        cleanSubject,
        cleanDescription,
        JSON.stringify(safeAttachments),
        JSON.stringify(safeContext),
        now,
        now
      );
    return Number(res.lastInsertRowid);
  });

  return findFeedbackTicketById(newId);
}

/**
 * Finds a single feedback ticket by ID.
 *
 * @param {number} id
 * @param {{ includeAttachments?: boolean }} [options={}]
 * @returns {object | null}
 */
export function findFeedbackTicketById(id, { includeAttachments = true } = {}) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  const row = db.prepare('SELECT * FROM feedback_tickets WHERE id = ?').get(numId);
  return hydrateTicketRow(row, { includeAttachments });
}

/**
 * Lists all feedback tickets created by a given author email ordered from newest to oldest.
 *
 * @param {string} authorEmail
 * @returns {Array<object>}
 */
export function listMyFeedbackTickets(authorEmail) {
  const email = String(authorEmail ?? '').trim();
  if (!email) return [];
  const rows = db
    .prepare('SELECT * FROM feedback_tickets WHERE LOWER(author_email) = LOWER(?) ORDER BY id DESC')
    .all(email);
  return rows.map((row) => hydrateTicketRow(row, { includeAttachments: true }));
}

/**
 * Queries feedback tickets with optional status, category, and fulltext search filters,
 * along with global summary counts across all tickets.
 *
 * @param {{ status?: string, category?: string, search?: string, includeAttachments?: boolean }} [options={}]
 * @returns {{ rows: Array<object>, summary: { total: number, newCount: number, inProgressCount: number, resolvedCount: number, rejectedCount: number } }}
 */
export function queryFeedbackTickets({ status = 'all', category = 'all', search = '', includeAttachments = true } = {}) {
  const counts = db
    .prepare('SELECT status, COUNT(*) AS cnt FROM feedback_tickets GROUP BY status')
    .all();

  const summary = {
    total: 0,
    newCount: 0,
    inProgressCount: 0,
    resolvedCount: 0,
    rejectedCount: 0
  };
  for (const c of counts) {
    const n = Number(c.cnt || 0);
    summary.total += n;
    if (c.status === 'new') summary.newCount = n;
    else if (c.status === 'in_progress') summary.inProgressCount = n;
    else if (c.status === 'resolved') summary.resolvedCount = n;
    else if (c.status === 'rejected') summary.rejectedCount = n;
  }

  const where = [];
  const args = [];
  if (status === 'open') {
    where.push("status IN ('new', 'in_progress')");
  } else if (status && status !== 'all') {
    where.push('status = ?');
    args.push(String(status));
  }
  if (category && category !== 'all') {
    where.push('category = ?');
    args.push(String(category));
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rawRows = db
    .prepare(`SELECT * FROM feedback_tickets ${whereSql} ORDER BY id DESC`)
    .all(...args);

  let rows = rawRows.map((row) => hydrateTicketRow(row, { includeAttachments }));

  const qFolded = fold(String(search ?? '').trim());
  if (qFolded) {
    rows = rows.filter((t) => {
      const haystack = fold(
        `#${t.id} ${t.subject} ${t.description} ${t.author_name} ${t.author_email} ${t.admin_note}`
      );
      return haystack.includes(qFolded);
    });
  }

  return { rows, summary };
}

/**
 * Updates ticket status, admin note, and resolver actor inside an atomic transaction.
 *
 * @param {number} id
 * @param {{ status?: string, adminNote?: string, resolvedBy?: string }} [options={}]
 * @returns {object | null}
 */
export function updateFeedbackTicket(id, { status, adminNote, resolvedBy = '' } = {}) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;

  const updated = tx(() => {
    const existing = db.prepare('SELECT * FROM feedback_tickets WHERE id = ?').get(numId);
    if (!existing) return false;

    let nextStatus = existing.status;
    if (status !== undefined) {
      if (!FEEDBACK_STATUSES.includes(status)) {
        throw new Error('Neplatný stav ticketu.');
      }
      nextStatus = status;
    }

    const nextAdminNote = adminNote !== undefined
      ? String(adminNote ?? '').slice(0, 4000)
      : existing.admin_note;

    const nextResolvedBy = resolvedBy !== undefined ? String(resolvedBy ?? '') : existing.resolved_by;

    db.prepare(`
      UPDATE feedback_tickets
      SET status = ?, admin_note = ?, resolved_by = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, nextAdminNote, nextResolvedBy, nowLocal(), numId);

    return true;
  });

  if (!updated) return null;
  return findFeedbackTicketById(numId);
}

/**
 * Deletes a feedback ticket by ID inside an atomic transaction.
 *
 * @param {number} id
 * @returns {boolean}
 */
export function deleteFeedbackTicket(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return false;
  return tx(() => {
    const res = db.prepare('DELETE FROM feedback_tickets WHERE id = ?').run(numId);
    return Boolean(res.changes > 0);
  });
}

/**
 * Formats a feedback ticket into a structured Markdown prompt ready to paste into an AI assistant.
 *
 * @param {object} ticket
 * @param {{ appVersion?: string }} [options={}]
 * @returns {string}
 */
export function formatFeedbackTicketForAi(ticket, { appVersion = '' } = {}) {
  if (!ticket) return '';
  const categoryLabel = FEEDBACK_CATEGORY_LABELS[ticket.category] || ticket.category || 'idea';
  const statusLabel = FEEDBACK_STATUS_LABELS[ticket.status] || ticket.status || 'new';
  const ctx = ticket.context && typeof ticket.context === 'object' ? ticket.context : {};
  const version = appVersion || ctx.appVersion || 'N/A';

  const lines = [
    `# 🎫 Feedback Ticket #${ticket.id}: ${ticket.subject}`,
    '',
    `- **Kategorie:** ${categoryLabel} (\`${ticket.category}\`)`,
    `- **Stav:** ${statusLabel} (\`${ticket.status}\`)`,
    `- **Autor:** ${ticket.author_name || 'Neznámý'} <${ticket.author_email || ''}>`,
    `- **Vytvořeno:** ${ticket.created_at}`,
    `- **Verze aplikace:** ${version}`,
    '',
    '## 📝 Popis od uživatele',
    ticket.description || ''
  ];

  if (ticket.admin_note) {
    lines.push('', '## 🛠️ Poznámka / zadání správce', ticket.admin_note);
  }

  const activeView = ctx.activeWindow || ctx.activeView || ctx.view || 'N/A';
  const pageUrl = ctx.url || ctx.path || 'N/A';
  const viewport = ctx.viewport || ctx.resolution || ctx.screen || 'N/A';
  const userAgent = ctx.userAgent || ctx.ua || 'N/A';

  lines.push(
    '',
    '## 🖥️ Technický kontext',
    `- **Aktivní okno / pohled:** ${activeView}`,
    `- **URL / cesta:** ${pageUrl}`,
    `- **Rozlišení okna:** ${viewport}`,
    `- **User-Agent:** ${userAgent}`
  );

  const count = ticket.attachmentCount ?? (Array.isArray(ticket.attachments) ? ticket.attachments.length : 0);
  lines.push('', `## 🖼️ Přílohy (${count})`);
  if (count > 0) {
    if (Array.isArray(ticket.attachments)) {
      for (const att of ticket.attachments) {
        lines.push(`- ${att.name || 'screenshot.jpg'} (${att.mimeType || 'image'})`);
      }
    }
    lines.push('(Obrázky jsou přiloženy v Servisu -> Tickety; lze je jedním klikem zkopírovat do schránky a vložit do chatu.)');
  } else {
    lines.push('(Žádné přílohy)');
  }

  return lines.join('\n');
}
