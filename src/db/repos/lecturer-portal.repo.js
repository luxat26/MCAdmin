// =============================================================================
//  Layer 1 Data Repository: Lektorský portál – účty lektorů, Magic-Link tokeny,
//  atomické odesílání/úpravy podkladů a přílohy v SQLite (issue #141, ADR-001, ADR-003).
// =============================================================================

import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { db, tx, audit, kvGet, kvSet } from '../../db.js';
import { fold, nowLocal } from '../../validate.js';
import { CatalogError } from '../../domain/catalog-values.js';
import { listRows, requireCatalog } from './catalogs.repo.js';
import { createRow, setRowArchived, updateRow } from './catalog-rows.repo.js';
import { listedAttachmentIds } from './catalog-attachments.repo.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SENSITIVE_KEYS = new Set(['email', 'token', 'token_hash', 'tokenHash']);
const ATTACHMENT_CLAIM_KEY = 'catalog_attachment_claim_key';
const ATTACHMENT_META_COLS = 'id, owner_slug, owner_row_id, filename, mime_type, size_bytes, created_at, shared_with_participants';

const MAX_ATTACHMENT_FILENAME = 200;

/** Zkrátí dlouhý název souboru; přípona zůstane. */
function clampFilename(filename) {
  const name = String(filename ?? '').trim();
  const chars = [...name];
  if (chars.length <= MAX_ATTACHMENT_FILENAME) return name;
  const ext = [...(/\.[^.\s]{1,10}$/.exec(name)?.[0] ?? '')];
  return chars.slice(0, MAX_ATTACHMENT_FILENAME - ext.length).join('') + ext.join('');
}

const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase();

function stripSensitiveFields(input) {
  if (!input || typeof input !== 'object') return {};
  const clean = {};
  for (const [k, v] of Object.entries(input)) if (!SENSITIVE_KEYS.has(k)) clean[k] = v;
  return clean;
}

const mapAccount = (r) => (r ? {
  id: r.id, formId: r.form_id, lecturerRowId: r.lecturer_row_id, email: r.email,
  tokenHash: r.token_hash, createdAt: r.created_at, updatedAt: r.updated_at,
} : null);

const mapAttachmentMeta = (r) => ({
  id: r.id, ownerSlug: r.owner_slug, ownerRowId: r.owner_row_id ?? null,
  filename: r.filename, mimeType: r.mime_type, sizeBytes: r.size_bytes, createdAt: r.created_at,
  sharedWithParticipants: Boolean(r.shared_with_participants),
});

const mapAttachment = (r) => (r ? { ...mapAttachmentMeta(r), dataBase64: r.data_base64 } : null);

function mergeLecturerIds(rawLecturers, lecturerRowId) {
  const list = Array.isArray(rawLecturers) ? rawLecturers : (rawLecturers ? [rawLecturers] : []);
  return [...new Set([...list.map(Number).filter((n) => Number.isInteger(n) && n > 0), lecturerRowId])];
}

function resolveTokenPair(tokenHash) {
  if (typeof tokenHash === 'string' && tokenHash.trim()) return { token: null, tokenHash: tokenHash.trim() };
  return generateLecturerToken();
}

function bindAttachment(attachmentId, ownerSlug, ownerRowId) {
  db.prepare(`
    UPDATE catalog_attachments SET owner_row_id = ?
    WHERE id = ? AND owner_slug = ? AND owner_row_id IS NULL
  `).run(ownerRowId, attachmentId, ownerSlug);
}

function bindLecturerAttachments(lecturerRowId, photoAttachmentId) {
  const id = Number(photoAttachmentId);
  if (Number.isInteger(id) && id > 0) bindAttachment(id, 'lecturers', lecturerRowId);
}

function bindWorkshopAttachments(workshopRowId, attachmentIds) {
  const parts = Array.isArray(attachmentIds) ? attachmentIds : String(attachmentIds ?? '').split(',');
  for (const part of parts) {
    const id = Number(String(part).trim());
    if (Number.isInteger(id) && id > 0) bindAttachment(id, 'workshops', workshopRowId);
  }
}

/** Vypočítá SHA-256 hex hash ze surového Magic-Link tokenu. @param {unknown} rawToken @returns {string} */
export function hashLecturerToken(rawToken) {
  const clean = typeof rawToken === 'string' ? rawToken.trim() : '';
  return clean ? crypto.createHash('sha256').update(clean, 'utf8').digest('hex') : '';
}

/** Vygeneruje nový kryptograficky náhodný Magic-Link token a jeho SHA-256 hash. @returns {{ token: string, tokenHash: string }} */
export function generateLecturerToken() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: hashLecturerToken(token) };
}

/** Vyhledá lektorský účet podle e-mailu v rámci ročníku (case-insensitive). */
export function findLecturerAccountByEmail(email, { formId } = {}) {
  const numFormId = Number(formId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new Error('findLecturerAccountByEmail vyžaduje platné formId.');
  }
  const clean = normalizeEmail(email);
  return clean
    ? mapAccount(db.prepare('SELECT * FROM lecturer_accounts WHERE form_id = ? AND lower(email) = lower(?)').get(numFormId, clean))
    : null;
}

/** Vyhledá lektorský účet podle SHA-256 hashe primárního nebo lookup tokenu. @param {string} tokenHash @param {{ now?: Date }} [options={}] @returns {ReturnType<typeof mapAccount>} */
export function findLecturerAccountByTokenHash(tokenHash, { now = new Date() } = {}) {
  const clean = typeof tokenHash === 'string' ? tokenHash.trim() : '';
  if (!clean) return null;
  const direct = db.prepare('SELECT * FROM lecturer_accounts WHERE token_hash = ?').get(clean);
  if (direct) return mapAccount(direct);
  const nowStr = nowLocal(now instanceof Date ? now : new Date(now));
  const viaLookup = db.prepare(`
    SELECT a.* FROM lecturer_accounts a
    JOIN lecturer_lookup_tokens t ON t.account_id = a.id
    WHERE t.token_hash = ? AND t.expires_at > ?
  `).get(clean, nowStr);
  return mapAccount(viaLookup);
}

/** Načte kompletní session lektora podle surového tokenu. @param {string} rawToken @param {{ now?: Date }} [options={}] @returns {{ account: object, lecturer: object, workshops: object[], attachments: object[] } | null} */
export function findLecturerSessionByToken(rawToken, options = {}) {
  const tokenHash = hashLecturerToken(rawToken);
  if (!tokenHash) return null;
  const account = findLecturerAccountByTokenHash(tokenHash, options);
  if (!account) return null;

  const formId = account.formId;
  const lecturersCatalog = requireCatalog('lecturers', { formId });
  const workshopsCatalog = requireCatalog('workshops', { formId });
  const lecturer = listRows(lecturersCatalog.id, { includeArchived: true }).find((r) => r.id === account.lecturerRowId) || null;
  if (!lecturer) return null;

  const workshops = listRows(workshopsCatalog.id, { includeArchived: true })
    .filter((w) => Array.isArray(w.data?.lecturers) && w.data.lecturers.includes(account.lecturerRowId));
  const lecturerAttachments = listCatalogAttachmentsByOwner({ ownerSlug: 'lecturers', ownerRowId: account.lecturerRowId });
  const workshopIds = workshops.map((w) => w.id);
  const workshopAttachments = workshopIds.length
    ? db.prepare(`SELECT ${ATTACHMENT_META_COLS} FROM catalog_attachments WHERE owner_slug = 'workshops' AND owner_row_id IN (${workshopIds.map(() => '?').join(',')}) ORDER BY id ASC`).all(...workshopIds).map(mapAttachmentMeta)
    : [];

  return { account, lecturer, workshops, attachments: [...lecturerAttachments, ...workshopAttachments] };
}

/** Vrátí mapu `lecturerRowId -> email` pro zadaná ID řádků lektorů. @param {number[]} [rowIds=[]] @returns {Map<number, string>} */
export function listLecturerEmailsByRowIds(rowIds = []) {
  const ids = [...new Set((Array.isArray(rowIds) ? rowIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT lecturer_row_id, email FROM lecturer_accounts WHERE lecturer_row_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return new Map(rows.map((r) => [r.lecturer_row_id, r.email]));
}

/**
 * Vydá dočasný lookup Magic-Link token bez rotace primárního `lecturer_accounts.token_hash`.
 * Uvnitř tx() smaže expirované tokeny, ořízne počet na `maxPerAccount` a zapíše audit.
 * @param {number} accountId
 * @param {{ actor?: string, ttlMs?: number, maxPerAccount?: number, now?: Date }} [options={}]
 * @returns {{ id: number, account: object, token: string, tokenHash: string, expiresAt: string }}
 */
export function issueLecturerLookupToken(accountId, { actor = 'Lektorský portál', ttlMs = 7 * 86400_000, maxPerAccount = 5, now = new Date() } = {}) {
  return tx(() => {
    const existing = db.prepare('SELECT * FROM lecturer_accounts WHERE id = ?').get(Number(accountId));
    if (!existing) throw new CatalogError('Účet lektora nebyl nalezen.', 404);
    const nowDate = now instanceof Date ? now : new Date(now);
    const createdAt = nowLocal(nowDate);
    const expiresAt = nowLocal(new Date(nowDate.getTime() + ttlMs));
    db.prepare('DELETE FROM lecturer_lookup_tokens WHERE expires_at <= ?').run(createdAt);

    const { token, tokenHash } = generateLecturerToken();
    const id = Number(db.prepare(
      'INSERT INTO lecturer_lookup_tokens (account_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)'
    ).run(existing.id, tokenHash, expiresAt, createdAt).lastInsertRowid);

    const keepLimit = Math.max(1, Number(maxPerAccount) || 5);
    db.prepare(`
      DELETE FROM lecturer_lookup_tokens
      WHERE account_id = ? AND id NOT IN (
        SELECT id FROM lecturer_lookup_tokens
        WHERE account_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      )
    `).run(existing.id, existing.id, keepLimit);

    audit({
      actor, action: 'lecturer_lookup_link_issued', field: 'lecturer_accounts',
      newValue: JSON.stringify({ accountId: existing.id, lecturerRowId: existing.lecturer_row_id, lookupTokenId: id, expiresAt }),
      note: `Vydán nový odkaz lektora #${existing.lecturer_row_id}`,
    });
    return { id, account: mapAccount(existing), token, tokenHash, expiresAt };
  });
}

/**
 * Smaže konkrétní lookup token podle jeho ID uvnitř tx() (např. při selhání e-mailu).
 * @param {number} id
 * @returns {boolean}
 */
export function deleteLecturerLookupToken(id) {
  const numId = Number(id);
  return Number.isInteger(numId) && numId > 0
    ? tx(() => db.prepare('DELETE FROM lecturer_lookup_tokens WHERE id = ?').run(numId).changes > 0)
    : false;
}

/**
 * Rotuje Magic-Link token lektorského účtu uvnitř tx(), smaže jeho lookup tokeny a zapíše auditní záznam.
 * @param {number} accountId
 * @param {{ tokenHash?: string|null, actor?: string }} [options={}]
 * @returns {{ account: object, token: string|null, tokenHash: string }}
 */
export function rotateLecturerToken(accountId, { tokenHash = null, actor = 'Lektorský portál' } = {}) {
  return tx(() => {
    const existing = db.prepare('SELECT * FROM lecturer_accounts WHERE id = ?').get(Number(accountId));
    if (!existing) throw new CatalogError('Účet lektora nebyl nalezen.', 404);
    const { token, tokenHash: nextHash } = resolveTokenPair(tokenHash);
    db.prepare('UPDATE lecturer_accounts SET token_hash = ?, updated_at = ? WHERE id = ?').run(nextHash, nowLocal(), existing.id);
    db.prepare('DELETE FROM lecturer_lookup_tokens WHERE account_id = ?').run(existing.id);
    const updated = mapAccount(db.prepare('SELECT * FROM lecturer_accounts WHERE id = ?').get(existing.id));
    audit({
      actor, action: 'lecturer_token_rotated', field: 'lecturer_accounts',
      newValue: JSON.stringify({ accountId: existing.id, lecturerRowId: existing.lecturer_row_id }),
      note: `Rotace přístupového tokenu lektora #${existing.lecturer_row_id}`,
    });
    return { account: updated, token, tokenHash: nextHash };
  });
}

/**
 * Povýší platný dočasný lookup token na primární `lecturer_accounts.token_hash` uvnitř tx(),
 * smaže všechny ostatní lookup tokeny účtu a zapíše auditní záznam. Idempotentní pro již aktivní primární token.
 * @param {string} rawToken
 * @param {{ actor?: string, expectedFormId?: number|null, now?: Date }} [options={}]
 * @returns {boolean}
 */
export function promoteLecturerLookupToken(rawToken, { actor = 'Lektorský portál', expectedFormId = null, now = new Date() } = {}) {
  const tokenHash = hashLecturerToken(rawToken);
  if (!tokenHash) return false;
  return tx(() => {
    const direct = db.prepare('SELECT id, form_id FROM lecturer_accounts WHERE token_hash = ?').get(tokenHash);
    if (direct) return !expectedFormId || Number(direct.form_id) === Number(expectedFormId);

    const nowStr = nowLocal(now instanceof Date ? now : new Date(now));
    const hit = db.prepare(`
      SELECT t.id AS lookup_id, a.id AS account_id, a.form_id, a.lecturer_row_id
      FROM lecturer_lookup_tokens t
      JOIN lecturer_accounts a ON a.id = t.account_id
      WHERE t.token_hash = ? AND t.expires_at > ?
    `).get(tokenHash, nowStr);
    if (!hit) return false;
    if (expectedFormId && Number(hit.form_id) !== Number(expectedFormId)) return false;

    db.prepare('UPDATE lecturer_accounts SET token_hash = ?, updated_at = ? WHERE id = ?').run(tokenHash, nowStr, hit.account_id);
    db.prepare('DELETE FROM lecturer_lookup_tokens WHERE account_id = ?').run(hit.account_id);
    audit({
      actor, action: 'lecturer_lookup_token_promoted', field: 'lecturer_accounts',
      newValue: JSON.stringify({ accountId: hit.account_id, lecturerRowId: hit.lecturer_row_id, lookupTokenId: hit.lookup_id }),
      note: `Aktivován nový odkaz lektora #${hit.lecturer_row_id} (předchozí odkazy zneplatněny)`,
    });
    return true;
  });
}

/**
 * Atomicky založí lektorský účet, naváže/vytvoří lektora a 1..N workshopů v tx() (ADR-003).
 * @param {{ email: string, formId: number, tokenHash?: string|null, lecturer?: object, workshops?: object[], actor?: string|null }} [options={}]
 * @returns {{ account: object, token: string|null, tokenHash: string, lecturer: object, workshops: object[] }}
 */
export function createLecturerSubmission({ email, formId, tokenHash = null, lecturer = {}, workshops = [], actor = null } = {}) {
  const numFormId = Number(formId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new Error('createLecturerSubmission vyžaduje platné formId.');
  }
  return tx(() => {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail || !EMAIL_RE.test(normalizedEmail)) throw new CatalogError('Zadejte platný e-mail.', 400);
    if (findLecturerAccountByEmail(normalizedEmail, { formId: numFormId })) {
      throw new CatalogError('Pro tento e-mail již registrace lektora existuje. Použijte odkaz pro úpravu.', 409);
    }
    if (!Array.isArray(workshops) || workshops.length < 1) throw new CatalogError('Přidejte alespoň jeden workshop.', 400);

    const cleanLecturer = stripSensitiveFields(lecturer);
    const effectiveActor = actor || `Lektor (${normalizedEmail})`;
    const lecturersCatalog = requireCatalog('lecturers', { formId: numFormId });
    const targetFold = fold(String(cleanLecturer.name ?? '').trim());
    const existingRow = targetFold
      ? listRows(lecturersCatalog.id, { includeArchived: true }).find((r) => fold(String(r.data?.name ?? '').trim()) === targetFold)
      : null;

    let lecturerRow;
    if (existingRow) {
      if (db.prepare('SELECT id FROM lecturer_accounts WHERE lecturer_row_id = ?').get(existingRow.id)) {
        throw new CatalogError('Tento lektor již má zaregistrovaný účet.', 409);
      }
      lecturerRow = updateRow('lecturers', existingRow.id, cleanLecturer, effectiveActor, { formId: numFormId });
    } else {
      lecturerRow = createRow('lecturers', cleanLecturer, effectiveActor, { formId: numFormId });
    }

    const { token, tokenHash: finalTokenHash } = resolveTokenPair(tokenHash);
    const now = nowLocal();
    const accountId = Number(db.prepare(
      'INSERT INTO lecturer_accounts (form_id, lecturer_row_id, email, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(numFormId, lecturerRow.id, normalizedEmail, finalTokenHash, now, now).lastInsertRowid);
    const account = mapAccount(db.prepare('SELECT * FROM lecturer_accounts WHERE id = ?').get(accountId));

    const workshopRows = [];
    for (const wsInput of workshops) {
      const cleanWs = stripSensitiveFields(wsInput);
      const wsRow = createRow('workshops', { ...cleanWs, lecturers: mergeLecturerIds(cleanWs.lecturers, lecturerRow.id) }, effectiveActor, { formId: numFormId, allowedArchivedIds: [lecturerRow.id] });
      bindWorkshopAttachments(wsRow.id, wsRow.data?.attachment_ids);
      workshopRows.push(wsRow);
    }
    bindLecturerAttachments(lecturerRow.id, lecturerRow.data?.photo_attachment_id);

    const workshopIds = workshopRows.map((w) => w.id);
    audit({
      actor: effectiveActor, action: 'lecturer_portal_submit', field: 'lecturer_accounts',
      newValue: JSON.stringify({ accountId: account.id, lecturerRowId: lecturerRow.id, workshopIds }),
      note: `Odeslání lektorského portálu: ${lecturerRow.data?.name || lecturerRow.id} (${workshopIds.length} workshopů)`,
    });
    return { account, token, tokenHash: finalTokenHash, lecturer: lecturerRow, workshops: workshopRows };
  });
}

/**
 * Atomicky upraví profil lektora a jeho workshopy (úprava, archivace, přidání nového) v tx().
 * @param {{ formId?: number, lecturerRowId: number, lecturer?: object|null, workshops?: object[], actor?: string, updateWorkshopRow?: Function }} [options={}]
 * @returns {{ lecturer: object, workshops: object[] }}
 */
export function updateLecturerSubmission({
  formId, lecturerRowId, lecturer = null, workshops = [], actor = 'Lektorský portál', updateWorkshopRow = updateRow,
} = {}) {
  return tx(() => {
    const numLecturerId = Number(lecturerRowId);
    const resolvedFormId = Number(formId) > 0
      ? Number(formId)
      : Number(db.prepare('SELECT c.form_id FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE r.id = ?').get(numLecturerId)?.form_id);
    if (!Number.isInteger(resolvedFormId) || resolvedFormId <= 0) {
      throw new CatalogError('Lektor nebyl nalezen.', 404);
    }
    const lecturersCatalog = requireCatalog('lecturers', { formId: resolvedFormId });
    const workshopsCatalog = requireCatalog('workshops', { formId: resolvedFormId });
    const existingLecturer = listRows(lecturersCatalog.id, { includeArchived: true }).find((r) => r.id === numLecturerId);
    if (!existingLecturer) throw new CatalogError('Lektor nebyl nalezen.', 404);

    let updatedLecturer = existingLecturer;
    if (lecturer && typeof lecturer === 'object') {
      const cleanLecturer = stripSensitiveFields(lecturer);
      if (Object.keys(cleanLecturer).length > 0) updatedLecturer = updateRow('lecturers', numLecturerId, cleanLecturer, actor, { formId: resolvedFormId });
      bindLecturerAttachments(updatedLecturer.id, updatedLecturer.data?.photo_attachment_id);
    }

    const updatedWorkshopsList = [];
    for (const item of Array.isArray(workshops) ? workshops : []) {
      if (!item || typeof item !== 'object') continue;
      const { id: itemId, archived: archivedFlag } = item;
      const patch = stripSensitiveFields(item);
      delete patch.id;
      delete patch.archived;

      if (itemId) {
        const existingWs = listRows(workshopsCatalog.id, { includeArchived: true }).find((r) => r.id === Number(itemId));
        if (!existingWs) throw new CatalogError('Workshop nebyl nalezen.', 404);
        if (!Array.isArray(existingWs.data?.lecturers) || !existingWs.data.lecturers.includes(numLecturerId)) {
          throw new CatalogError('Nemáte oprávnění upravovat tento workshop.', 403);
        }
        if (Object.prototype.hasOwnProperty.call(patch, 'lecturers')) {
          patch.lecturers = mergeLecturerIds(patch.lecturers, numLecturerId);
        }
        let wsRow = Object.keys(patch).length > 0 ? updateWorkshopRow(workshopsCatalog.id, existingWs.id, patch, actor) : existingWs;
        if (typeof archivedFlag === 'boolean') wsRow = setRowArchived(workshopsCatalog.id, existingWs.id, archivedFlag, actor);
        bindWorkshopAttachments(wsRow.id, wsRow.data?.attachment_ids);
        updatedWorkshopsList.push(wsRow);
      } else {
        let wsRow = createRow('workshops', { ...patch, lecturers: mergeLecturerIds(patch.lecturers, numLecturerId) }, actor, { formId: resolvedFormId, allowedArchivedIds: [numLecturerId] });
        if (archivedFlag === true) wsRow = setRowArchived(workshopsCatalog.id, wsRow.id, true, actor);
        bindWorkshopAttachments(wsRow.id, wsRow.data?.attachment_ids);
        updatedWorkshopsList.push(wsRow);
      }
    }

    audit({
      actor, action: 'lecturer_portal_update', field: 'lecturer_accounts',
      newValue: JSON.stringify({ lecturerRowId: numLecturerId, workshopIds: updatedWorkshopsList.map((w) => w.id) }),
      note: `Aktualizace lektorského portálu: ${updatedLecturer.data?.name || numLecturerId}`,
    });
    return { lecturer: updatedLecturer, workshops: updatedWorkshopsList };
  });
}

/** Smaže účet lektora uvnitř tx(). @param {number} accountId @param {{ actor?: string }} [options={}] @returns {boolean} */
export function deleteLecturerAccount(accountId, { actor = 'Systém' } = {}) {
  return tx(() => {
    const numId = Number(accountId);
    if (!Number.isInteger(numId) || numId <= 0) return false;
    const existing = db.prepare('SELECT * FROM lecturer_accounts WHERE id = ?').get(numId);
    if (!existing) return false;
    const info = db.prepare('DELETE FROM lecturer_accounts WHERE id = ?').run(numId);
    if (info.changes > 0) {
      audit({
        actor, action: 'lecturer_account_deleted', field: 'lecturer_accounts',
        oldValue: JSON.stringify({ accountId: existing.id, lecturerRowId: existing.lecturer_row_id }),
        note: `Smazán účet lektora #${existing.lecturer_row_id}`,
      });
    }
    return info.changes > 0;
  });
}

/**
 * Uklidí staré nepřipojené (staged) přílohy a osiřelé přílohy po smazaných řádcích číselníků v tx().
 * @param {{ maxAgeMs?: number, now?: Date }} [options={}]
 * @returns {number} Počet smazaných příloh
 */
export function pruneStagedCatalogAttachments({ maxAgeMs = 86400_000, now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const cutoff = nowLocal(new Date(nowDate.getTime() - maxAgeMs));
  return tx(() => db.prepare(`
    DELETE FROM catalog_attachments
    WHERE (owner_row_id IS NULL AND created_at < ?)
       OR (owner_row_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM catalog_rows r WHERE r.id = catalog_attachments.owner_row_id))
  `).run(cutoff).changes);
}

/**
 * Uloží přílohu do `catalog_attachments` uvnitř tx() a vrátí metadata bez Base64 obsahu.
 * @param {{ ownerSlug?: string, ownerRowId?: number|null, filename: string, mimeType: string, dataBase64: string }} [options={}]
 * @returns {ReturnType<typeof mapAttachmentMeta>}
 */
export function createCatalogAttachment({ ownerSlug = '', ownerRowId = null, filename, mimeType, dataBase64 } = {}) {
  const cleanName = clampFilename(filename);
  const cleanMime = String(mimeType ?? '').trim();
  const cleanBase64 = String(dataBase64 ?? '').trim();
  if (!cleanName) throw new CatalogError('Chybí název souboru přílohy.', 400);
  if (!cleanMime) throw new CatalogError('Chybí MIME typ přílohy.', 400);
  if (!cleanBase64) throw new CatalogError('Obsah přílohy nesmí být prázdný.', 400);

  const sizeBytes = Buffer.from(cleanBase64, 'base64').byteLength;
  const cleanOwnerSlug = String(ownerSlug ?? '').trim();
  const cleanOwnerRowId = ownerRowId === null || ownerRowId === undefined || ownerRowId === '' ? null : Number(ownerRowId);
  const now = nowLocal();

  return tx(() => {
    if (cleanOwnerRowId === null) pruneStagedCatalogAttachments();
    const id = Number(db.prepare(
      'INSERT INTO catalog_attachments (owner_slug, owner_row_id, filename, mime_type, size_bytes, data_base64, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(cleanOwnerSlug, cleanOwnerRowId, cleanName, cleanMime, sizeBytes, cleanBase64, now).lastInsertRowid);
    return { id, ownerSlug: cleanOwnerSlug, ownerRowId: cleanOwnerRowId, filename: cleanName, mimeType: cleanMime, sizeBytes, createdAt: now, sharedWithParticipants: false };
  });
}

// Random per-database key, created on first use; it survives restarts, so drafts keep their uploads across a deploy.
const attachmentClaimKey = () => kvGet(ATTACHMENT_CLAIM_KEY) || tx(() => {
  const key = crypto.randomBytes(32).toString('hex');
  kvSet(ATTACHMENT_CLAIM_KEY, key);
  return key;
});

/**
 * Proof that the caller uploaded this staged attachment (HMAC bound to its id, target and upload time, #353).
 * @param {{ id: number, ownerSlug: string, createdAt: string }} attachment
 * @returns {string}
 */
export function signAttachmentClaim({ id, ownerSlug, createdAt }) {
  return crypto.createHmac('sha256', attachmentClaimKey()).update(JSON.stringify([id, ownerSlug, createdAt])).digest('base64url');
}

/** Constant-time check of a claim token. @param {{ id: number, ownerSlug: string, createdAt: string }} attachment @param {unknown} token @returns {boolean} */
export function verifyAttachmentClaim(attachment, token) {
  if (typeof token !== 'string') return false;
  const given = Buffer.from(token), expected = Buffer.from(signAttachmentClaim(attachment));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** Načte přílohu včetně `dataBase64` podle jejího ID. @param {number} id @returns {ReturnType<typeof mapAttachment> | null} */
export function findCatalogAttachmentById(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return null;
  return mapAttachment(db.prepare('SELECT * FROM catalog_attachments WHERE id = ?').get(numId) || null);
}

/** Vrátí metadata příloh daného vlastníka bez `dataBase64`. @param {{ ownerSlug: string, ownerRowId?: number|null }} [options={}] @returns {Array<ReturnType<typeof mapAttachmentMeta>>} */
export function listCatalogAttachmentsByOwner({ ownerSlug, ownerRowId = null } = {}) {
  const cleanSlug = String(ownerSlug ?? '').trim();
  if (ownerRowId === null || ownerRowId === undefined || ownerRowId === '') {
    return db.prepare(`SELECT ${ATTACHMENT_META_COLS} FROM catalog_attachments WHERE owner_slug = ? AND owner_row_id IS NULL ORDER BY id ASC`).all(cleanSlug).map(mapAttachmentMeta);
  }
  return db.prepare(`SELECT ${ATTACHMENT_META_COLS} FROM catalog_attachments WHERE owner_slug = ? AND owner_row_id = ? ORDER BY id ASC`).all(cleanSlug, Number(ownerRowId)).map(mapAttachmentMeta);
}

/** Metadata příloh všech řádků jedné tabulky číselníku (bez `dataBase64`). @param {{ ownerSlug: string, catalogId: number }} options @returns {Array<ReturnType<typeof mapAttachmentMeta>>} */
export function listCatalogAttachmentsByCatalog({ ownerSlug, catalogId }) {
  return db.prepare(`SELECT ${ATTACHMENT_META_COLS} FROM catalog_attachments WHERE owner_slug = ? AND owner_row_id IN (SELECT id FROM catalog_rows WHERE catalog_id = ?) ORDER BY id ASC`)
    .all(String(ownerSlug ?? ''), Number(catalogId)).map(mapAttachmentMeta);
}

const toRowIds = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

/**
 * Sdílení příloh workshopů s účastníky v Kiosku (#322): u příloh zadaných workshopů budou sdílené
 * právě `sharedIds`, ostatní ne. Cizí přílohy se nemění; každá změna jde do audit_log, vše v tx().
 * @param {{ workshopRowIds: number[], sharedIds: unknown[], actor: string }} options
 * @returns {number} Počet změněných příloh
 */
export function setWorkshopAttachmentsShared({ workshopRowIds = [], sharedIds = [], actor = 'Systém' } = {}) {
  const ids = toRowIds(workshopRowIds);
  if (!ids.length) return 0;
  const wanted = new Set(toRowIds(sharedIds));
  return tx(() => {
    const rows = db.prepare(`SELECT id, owner_row_id, filename, shared_with_participants FROM catalog_attachments WHERE owner_slug = 'workshops' AND owner_row_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const update = db.prepare('UPDATE catalog_attachments SET shared_with_participants = ? WHERE id = ?');
    let changed = 0;
    for (const r of rows) {
      const next = wanted.has(r.id) ? 1 : 0;
      if (Number(r.shared_with_participants) === next) continue;
      update.run(next, r.id);
      audit({
        actor, action: 'catalog_attachment_share', field: 'catalog_attachments',
        oldValue: JSON.stringify({ attachmentId: r.id, sharedWithParticipants: !next }),
        newValue: JSON.stringify({ attachmentId: r.id, sharedWithParticipants: Boolean(next) }),
        note: `${next ? 'Sdíleno' : 'Nesdíleno'} s účastníky: „${r.filename}“ (workshop #${r.owner_row_id})`,
      });
      changed++;
    }
    return changed;
  });
}

/**
 * Sdílené materiály workshopů pro kartu účastníka v Kiosku (jen metadata, bez obsahu).
 * Jen přílohy, které workshop pořád uvádí v `attachment_ids` (#354).
 * @param {number[]} workshopRowIds
 * @returns {Map<number, Array<{ id: number, filename: string, sizeBytes: number }>>}
 */
export function listSharedWorkshopMaterials(workshopRowIds) {
  const ids = toRowIds(workshopRowIds);
  const out = new Map();
  if (!ids.length) return out;
  const rows = db.prepare(`SELECT a.id, a.owner_row_id, a.filename, a.size_bytes, r.data FROM catalog_attachments a JOIN catalog_rows r ON r.id = a.owner_row_id WHERE a.owner_slug = 'workshops' AND a.shared_with_participants = 1 AND a.owner_row_id IN (${ids.map(() => '?').join(',')}) ORDER BY a.id ASC`).all(...ids);
  for (const r of rows) {
    if (!listedAttachmentIds('workshops', JSON.parse(r.data || '{}')).has(r.id)) continue;
    if (!out.has(r.owner_row_id)) out.set(r.owner_row_id, []);
    out.get(r.owner_row_id).push({ id: r.id, filename: r.filename, sizeBytes: r.size_bytes });
  }
  return out;
}

/** Smaže přílohu z `catalog_attachments` uvnitř tx(). @param {number} id @returns {boolean} */
export function deleteCatalogAttachment(id) {
  const numId = Number(id);
  return Number.isInteger(numId) && numId > 0 ? tx(() => db.prepare('DELETE FROM catalog_attachments WHERE id = ?').run(numId).changes > 0) : false;
}
