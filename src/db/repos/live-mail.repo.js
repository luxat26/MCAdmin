// =============================================================================
//  Layer 1 Data Repository: Live Mail Templates, Campaigns & Participant Inbox
// =============================================================================

import { db, tx, audit } from '../../db.js';
import { nowLocal } from '../../validate.js';

/**
 * Lists all Live Mail templates ordered by ID ascending.
 * @returns {Array<object>}
 */
export function allLiveMailTemplates() {
  return db.prepare('SELECT * FROM live_mail_templates ORDER BY id ASC').all();
}

/**
 * Fetches a single Live Mail template by numeric ID or string key.
 * @param {number|string} idOrKey
 * @returns {object|undefined}
 */
export function getLiveMailTemplate(idOrKey) {
  if (typeof idOrKey === 'number' || /^\d+$/.test(String(idOrKey))) {
    return db.prepare('SELECT * FROM live_mail_templates WHERE id = ?').get(Number(idOrKey));
  }
  return db.prepare('SELECT * FROM live_mail_templates WHERE key = ?').get(String(idOrKey || ''));
}

/**
 * Creates or updates a Live Mail template inside tx().
 * @param {{ id?: number, key?: string, name: string, subject: string, body?: string }} params
 * @returns {object}
 */
export function saveLiveMailTemplate({ id, key, name, subject, body = '' }) {
  return tx(() => {
    const now = nowLocal();
    const cleanName = String(name || '').trim();
    const cleanSubject = String(subject || '').trim();
    const cleanBody = String(body || '');
    if (id) {
      const existing = getLiveMailTemplate(Number(id));
      if (!existing) {
        const err = new Error('Šablona nebyla nalezena.');
        err.status = 404;
        throw err;
      }
      db.prepare(`
        UPDATE live_mail_templates
        SET name = ?, subject = ?, body = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanName, cleanSubject, cleanBody, now, Number(id));
      return getLiveMailTemplate(Number(id));
    }

    const baseKey = String(key || '').trim() || `live_tpl_${Date.now().toString(36)}`;
    let safeKey = baseKey;
    if (getLiveMailTemplate(safeKey)) {
      safeKey = `${baseKey}_${Date.now().toString(36)}`;
    }
    const info = db.prepare(`
      INSERT INTO live_mail_templates (key, name, subject, body, is_system, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `).run(safeKey, cleanName, cleanSubject, cleanBody, now, now);
    return getLiveMailTemplate(Number(info.lastInsertRowid));
  });
}

/**
 * Deletes a non-system Live Mail template inside tx().
 * @param {number} id
 * @returns {object}
 */
export function deleteLiveMailTemplate(id) {
  return tx(() => {
    const tpl = getLiveMailTemplate(Number(id));
    if (!tpl) {
      const err = new Error('Šablona nebyla nalezena.');
      err.status = 404;
      throw err;
    }
    if (tpl.is_system) {
      const err = new Error('Systémové šablony nelze smazat.');
      err.status = 400;
      throw err;
    }
    db.prepare('DELETE FROM live_mail_templates WHERE id = ?').run(Number(id));
    return tpl;
  });
}

/**
 * Returns distinct non-empty NFC UIDs for the given registration IDs (for SSE push).
 * @param {number[]} registrationIds
 * @returns {string[]}
 */
function getLiveMailRegistrationUids(registrationIds = []) {
  const ids = [...new Set(registrationIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT DISTINCT nfc_uid FROM registrations WHERE id IN (${placeholders}) AND trim(nfc_uid) != ''`)
    .all(...ids);
  return rows.map((r) => String(r.nfc_uid || '').trim()).filter(Boolean);
}

function syncLegacyKioskMessageColumn(registrationIds = []) {
  const ids = [...new Set(registrationIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return;
  const latestStmt = db.prepare(
    'SELECT subject, body FROM live_mail_messages WHERE registration_id = ? ORDER BY id DESC LIMIT 1'
  );
  const currentStmt = db.prepare('SELECT kiosk_message FROM registrations WHERE id = ?');
  const updateStmt = db.prepare('UPDATE registrations SET kiosk_message = ? WHERE id = ?');

  for (const regId of ids) {
    const cur = currentStmt.get(regId);
    if (!cur) continue;
    const latest = latestStmt.get(regId);
    const nextVal = latest ? String(latest.body || latest.subject || '').trim().slice(0, 500) : '';
    if (String(cur.kiosk_message ?? '') !== nextVal) {
      updateStmt.run(nextVal, regId);
    }
  }
}

/** Atomically records a Live Mail campaign and its per-recipient messages inside tx(). */
export function recordLiveMailCampaign({
  kind = 'bulk',
  templateKey = '',
  templateName = '',
  subject = '',
  body = '',
  actor = '',
  items = [],
} = {}) {
  return tx(() => {
    const now = nowLocal();
    const campRes = db.prepare(
      'INSERT INTO live_mail_campaigns (kind, template_key, template_name, subject, body, actor, recipient_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(String(kind || 'bulk'), String(templateKey || ''), String(templateName || ''), String(subject || ''), String(body || ''), String(actor || ''), items.length, now);

    const campaignId = Number(campRes.lastInsertRowid);
    const insMsg = db.prepare(
      'INSERT INTO live_mail_messages (campaign_id, registration_id, recipient_name, subject, body, template_key, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );

    const regIdSet = new Set();
    for (const item of items) {
      const regId = item.registrationId ? Number(item.registrationId) : null;
      if (regId) regIdSet.add(regId);
      insMsg.run(
        campaignId, regId, String(item.recipientName || ''), String(item.subject || subject || ''),
        String(item.body || ''), String(item.templateKey ?? templateKey ?? ''), String(item.sentAt || now)
      );
    }

    const affectedRegistrationIds = Array.from(regIdSet);
    syncLegacyKioskMessageColumn(affectedRegistrationIds);
    return { campaignId, sentCount: items.length, affectedRegistrationIds, affectedUids: getLiveMailRegistrationUids(affectedRegistrationIds) };
  });
}

/** Saves or clears a quick 1:1 message from the NFC Kiosk admin window inside tx(). `allowRepeat` stores even the text the card already shows. */
export function upsertKioskSingleMessage({ registrationId, message = '', actor = 'Admin', allowRepeat = false }) {
  const numId = Number(registrationId);
  if (!numId) return { updated: false, affectedUids: [] };

  return tx(() => {
    const cleanMsg = String(message ?? '').trim().slice(0, 500);
    if (cleanMsg) {
      const latest = db.prepare('SELECT id, body FROM live_mail_messages WHERE registration_id = ? ORDER BY id DESC LIMIT 1').get(numId);
      if (!allowRepeat && latest && String(latest.body || '').trim() === cleanMsg) {
        return { updated: false, affectedUids: getLiveMailRegistrationUids([numId]) };
      }

      const reg = db.prepare('SELECT id, seq_id, first_name, last_name FROM registrations WHERE id = ?').get(numId);
      const recName = reg ? `${reg.first_name || ''} ${reg.last_name || ''}`.trim() || `#${reg.seq_id || numId}` : `#${numId}`;
      const now = nowLocal();
      const subj = 'Osobní vzkaz od organizátorů';

      const campRes = db.prepare(
        "INSERT INTO live_mail_campaigns (kind, template_key, template_name, subject, body, actor, recipient_count, created_at) VALUES ('kiosk_single', '', '', ?, ?, ?, 1, ?)"
      ).run(subj, cleanMsg, String(actor || 'Admin'), now);
      db.prepare(
        "INSERT INTO live_mail_messages (campaign_id, registration_id, recipient_name, subject, body, template_key, sent_at) VALUES (?, ?, ?, ?, ?, '', ?)"
      ).run(Number(campRes.lastInsertRowid), numId, recName, subj, cleanMsg, now);

      syncLegacyKioskMessageColumn([numId]);
      return { updated: true, affectedUids: getLiveMailRegistrationUids([numId]) };
    }

    const singleRows = db.prepare(`
      SELECT m.id, m.campaign_id FROM live_mail_messages m
      JOIN live_mail_campaigns c ON c.id = m.campaign_id
      WHERE m.registration_id = ? AND c.kind = 'kiosk_single'
    `).all(numId);

    if (singleRows.length > 0) {
      const delMsg = db.prepare('DELETE FROM live_mail_messages WHERE id = ?');
      const campIds = new Set();
      for (const row of singleRows) {
        delMsg.run(Number(row.id));
        campIds.add(Number(row.campaign_id));
      }
      const cntStmt = db.prepare('SELECT COUNT(*) AS cnt FROM live_mail_messages WHERE campaign_id = ?');
      const delCamp = db.prepare('DELETE FROM live_mail_campaigns WHERE id = ?');
      for (const cid of campIds) {
        if ((cntStmt.get(cid)?.cnt || 0) === 0) delCamp.run(cid);
      }
    }

    syncLegacyKioskMessageColumn([numId]);
    return { updated: singleRows.length > 0, affectedUids: getLiveMailRegistrationUids([numId]) };
  });
}

/**
 * Returns public Live Mail inbox messages for a single participant card, newest first (no actor/PII).
 * @param {number} registrationId
 * @returns {Array<{ id: number, subject: string, body: string, sent_at: string, is_read: boolean }>}
 */
export function getPublicLiveMessagesForRegistration(registrationId) {
  const numId = Number(registrationId);
  if (!numId) return [];
  return db
    .prepare('SELECT id, subject, body, sent_at, read_at FROM live_mail_messages WHERE registration_id = ? ORDER BY id DESC')
    .all(numId)
    .map((r) => ({
      id: Number(r.id),
      subject: r.subject || '',
      body: r.body || '',
      sent_at: r.sent_at || '',
      is_read: Boolean(String(r.read_at || '').trim()),
    }));
}

/**
 * Marks all unread Live Mail messages for an NFC UID as read inside tx(), preserving existing read_at timestamps.
 * @param {string} uid
 * @returns {{ found: boolean, registrationId: number|null, updatedCount: number, campaignIds: number[], readAt: string }}
 */
export function markLiveMessagesReadByUid(uid) {
  return tx(() => {
    const cleanUid = String(uid ?? '').trim();
    if (!cleanUid) return { found: false, registrationId: null, updatedCount: 0, campaignIds: [], readAt: '' };
    const reg = db
      .prepare("SELECT id FROM registrations WHERE LOWER(nfc_uid) = LOWER(?) AND nfc_uid != '' LIMIT 1")
      .get(cleanUid);
    if (!reg) return { found: false, registrationId: null, updatedCount: 0, campaignIds: [], readAt: '' };

    const regId = Number(reg.id);
    const unreadRows = db
      .prepare("SELECT id, campaign_id FROM live_mail_messages WHERE registration_id = ? AND trim(read_at) = ''")
      .all(regId);
    if (unreadRows.length === 0) {
      return { found: true, registrationId: regId, updatedCount: 0, campaignIds: [], readAt: '' };
    }

    const now = nowLocal();
    db.prepare("UPDATE live_mail_messages SET read_at = ? WHERE registration_id = ? AND trim(read_at) = ''").run(now, regId);
    const campaignIds = [...new Set(unreadRows.map((r) => Number(r.campaign_id)).filter(Boolean))];
    return { found: true, registrationId: regId, updatedCount: unreadRows.length, campaignIds, readAt: now };
  });
}

/**
 * Returns a Map<registrationId, { count, preview }> for all Live Mail messages.
 * @returns {Map<number, { count: number, preview: Array<{ id: number, subject: string, body: string, template_name: string, sent_at: string }> }>}
 */
export function getRegistrationLiveMailSummaries() {
  const rows = db.prepare(`
    SELECT m.id, m.registration_id, m.subject, m.body, m.template_key, m.sent_at, c.template_name
    FROM live_mail_messages m
    LEFT JOIN live_mail_campaigns c ON c.id = m.campaign_id
    WHERE m.registration_id IS NOT NULL
    ORDER BY m.id DESC
  `).all();

  const map = new Map();
  for (const r of rows) {
    const regId = Number(r.registration_id);
    if (!regId) continue;
    let entry = map.get(regId);
    if (!entry) {
      entry = { count: 0, preview: [] };
      map.set(regId, entry);
    }
    entry.count++;
    if (entry.preview.length < 5) {
      entry.preview.push({
        id: Number(r.id),
        subject: r.subject || '',
        body: r.body || '',
        template_name: r.template_name || '',
        sent_at: r.sent_at || '',
      });
    }
  }
  return map;
}

/**
 * Returns the full Live Mail history for a single participant, newest first.
 * @param {number} registrationId
 * @returns {Array<object>}
 */
export function getRegistrationLiveMailHistory(registrationId) {
  return db.prepare(`
    SELECT m.*, c.kind, c.template_name, c.actor
    FROM live_mail_messages m
    LEFT JOIN live_mail_campaigns c ON c.id = m.campaign_id
    WHERE m.registration_id = ?
    ORDER BY m.id DESC
  `).all(Number(registrationId));
}

/**
 * Lists recorded Live Mail campaigns ordered newest first.
 * @param {{ limit?: number }} [options={}]
 * @returns {Array<object>}
 */
export function listLiveMailCampaigns({ limit = 200 } = {}) {
  return db.prepare(`
    SELECT c.*, (
      SELECT COUNT(*) FROM live_mail_messages m
      WHERE m.campaign_id = c.id AND trim(m.read_at) != ''
    ) AS read_count
    FROM live_mail_campaigns c
    ORDER BY c.id DESC
    LIMIT ?
  `).all(Math.min(500, Math.max(1, Number(limit) || 200))).map((r) => ({
    ...r,
    read_count: Number(r.read_count || 0),
  }));
}

/**
 * Returns Live Mail campaign metadata and recipient rows, or null if not found.
 * @param {number} campaignId
 * @returns {{ campaign: object, recipients: Array<object> } | null}
 */
export function getLiveMailCampaignDetail(campaignId) {
  const numId = Number(campaignId);
  if (!numId) return null;
  const campaign = db.prepare('SELECT * FROM live_mail_campaigns WHERE id = ?').get(numId);
  if (!campaign) return null;

  const recipients = db.prepare(`
    SELECT m.*, r.seq_id AS reg_seq_id, r.nfc_uid AS reg_nfc_uid, r.first_name AS reg_first_name, r.last_name AS reg_last_name
    FROM live_mail_messages m
    LEFT JOIN registrations r ON r.id = m.registration_id
    WHERE m.campaign_id = ?
    ORDER BY m.id ASC
  `).all(numId).map(({ reg_nfc_uid, ...rest }) => ({
    ...rest,
    read_at: rest.read_at || '',
    has_nfc: Boolean(String(reg_nfc_uid || '').trim()),
    is_read: Boolean(String(rest.read_at || '').trim()),
  }));

  return {
    campaign: { ...campaign, read_count: recipients.filter((r) => r.is_read).length },
    recipients,
  };
}

/**
 * Deletes a Live Mail campaign (cascades to messages), updates legacy column & audit log inside tx().
 * @param {number} campaignId
 * @param {string} [actor='admin']
 * @returns {{ deleted: boolean, affectedUids: string[] }}
 */
export function deleteLiveMailCampaign(campaignId, actor = 'admin') {
  const numId = Number(campaignId);
  if (!numId) return { deleted: false, affectedUids: [] };
  return tx(() => {
    const existing = db.prepare('SELECT id, subject, recipient_count FROM live_mail_campaigns WHERE id = ?').get(numId);
    if (!existing) return { deleted: false, affectedUids: [] };

    const regIds = db
      .prepare('SELECT DISTINCT registration_id FROM live_mail_messages WHERE campaign_id = ? AND registration_id IS NOT NULL')
      .all(numId)
      .map((r) => Number(r.registration_id))
      .filter(Boolean);
    const affectedUids = getLiveMailRegistrationUids(regIds);

    db.prepare('DELETE FROM live_mail_campaigns WHERE id = ?').run(numId);
    syncLegacyKioskMessageColumn(regIds);
    audit({
      actor,
      action: 'live_mail_history_delete',
      note: `Smazána Live Mail kampaň #${numId} („${existing.subject}“, ${existing.recipient_count} příjemců)`,
    });
    return { deleted: true, affectedUids };
  });
}

/**
 * Deletes a single Live Mail message inside tx(), updates/cleans parent campaign, legacy column & audit log.
 * @param {number} messageId
 * @param {string} [actor='admin']
 * @returns {{ deleted: boolean, registrationId: number|null, affectedUids: string[] }}
 */
export function deleteLiveMailMessage(messageId, actor = 'admin') {
  const numId = Number(messageId);
  if (!numId) return { deleted: false, registrationId: null, affectedUids: [] };
  return tx(() => {
    const existing = db.prepare('SELECT id, campaign_id, registration_id, subject FROM live_mail_messages WHERE id = ?').get(numId);
    if (!existing) return { deleted: false, registrationId: null, affectedUids: [] };

    const regId = existing.registration_id ? Number(existing.registration_id) : null;
    const affectedUids = regId ? getLiveMailRegistrationUids([regId]) : [];

    db.prepare('DELETE FROM live_mail_messages WHERE id = ?').run(numId);

    const remaining = db
      .prepare('SELECT COUNT(*) AS cnt FROM live_mail_messages WHERE campaign_id = ?')
      .get(Number(existing.campaign_id))?.cnt || 0;
    if (remaining === 0) {
      db.prepare('DELETE FROM live_mail_campaigns WHERE id = ?').run(Number(existing.campaign_id));
    } else {
      db.prepare('UPDATE live_mail_campaigns SET recipient_count = ? WHERE id = ?').run(remaining, Number(existing.campaign_id));
    }

    if (regId) syncLegacyKioskMessageColumn([regId]);
    audit({
      actor,
      action: 'live_mail_message_delete',
      registrationId: regId,
      note: `Smazána Live Mail zpráva #${numId} („${existing.subject}“)`
    });

    return { deleted: true, registrationId: regId, affectedUids };
  });
}

/**
 * Returns a Set of registration IDs that already received the specified Live template/subject.
 * `literalOnly` ignores personalised subjects, so the result cannot reveal their hidden values (ADR-003).
 * @param {{ templateKey?: string, subject?: string, literalOnly?: boolean }} [params={}]
 * @returns {Set<number>}
 */
export function getAlreadySentLiveRegistrationIds({ templateKey = '', subject = '', literalOnly = false } = {}) {
  const key = String(templateKey || '').trim();
  const subj = String(subject || '').trim().toLowerCase();

  let rows = [];
  if (key && key !== 'custom' && key !== 'general_info') {
    rows = db.prepare(`
      SELECT DISTINCT registration_id
      FROM live_mail_messages
      WHERE registration_id IS NOT NULL AND template_key = ?
    `).all(key);
  } else if (subj) {
    rows = db.prepare(`
      SELECT DISTINCT registration_id
      FROM live_mail_messages
      WHERE registration_id IS NOT NULL AND lower(trim(subject)) = ?1
        AND (?2 = 0 OR campaign_id IN (SELECT id FROM live_mail_campaigns WHERE kind = 'bulk' AND lower(trim(subject)) = ?1))
    `).all(subj, literalOnly ? 1 : 0);
  }

  return new Set(rows.map((r) => Number(r.registration_id)).filter(Boolean));
}

/**
 * Returns lookup maps of already-sent registration IDs grouped by template key and normalized subject.
 * @returns {{ byTemplate: Record<string, number[]>, bySubject: Record<string, number[]> }}
 */
export function getSentLiveRegistrationMap() {
  const rows = db.prepare(`
    SELECT DISTINCT registration_id, template_key, lower(trim(subject)) AS norm_subject
    FROM live_mail_messages
    WHERE registration_id IS NOT NULL
  `).all();

  const byTpl = new Map();
  const bySubj = new Map();
  for (const r of rows) {
    const regId = Number(r.registration_id);
    if (!regId) continue;
    if (r.template_key) {
      if (!byTpl.has(r.template_key)) byTpl.set(r.template_key, new Set());
      byTpl.get(r.template_key).add(regId);
    }
    if (r.norm_subject) {
      if (!bySubj.has(r.norm_subject)) bySubj.set(r.norm_subject, new Set());
      bySubj.get(r.norm_subject).add(regId);
    }
  }

  return {
    byTemplate: Object.fromEntries(Array.from(byTpl.entries(), ([k, s]) => [k, Array.from(s)])),
    bySubject: Object.fromEntries(Array.from(bySubj.entries(), ([k, s]) => [k, Array.from(s)])),
  };
}

/**
 * Builds filter target options for _live_mail_history in /api/admin/column-values.
 * @param {Array<{ key: string, name: string }>} [allTemplates=[]]
 * @param {{ includeSubjects?: boolean }} [options={}]
 * @returns {Array<{ value: string, label: string, count: number }>}
 */
export function getLiveMailFilterOptions(allTemplates = [], { includeSubjects = true } = {}) {
  const anyCount = db.prepare(`
    SELECT COUNT(DISTINCT registration_id) AS cnt
    FROM live_mail_messages
    WHERE registration_id IS NOT NULL
  `).get()?.cnt || 0;

  const options = [
    { value: '__any__', label: '📡 Jakákoliv Live zpráva (aspoň 1 odeslaná)', count: anyCount },
  ];

  const tplCountRows = db.prepare(`
    SELECT template_key, COUNT(DISTINCT registration_id) AS cnt
    FROM live_mail_messages
    WHERE registration_id IS NOT NULL AND template_key != ''
    GROUP BY template_key
  `).all();
  const tplCounts = new Map(tplCountRows.map((r) => [r.template_key, r.cnt]));

  for (const tpl of allTemplates) {
    options.push({
      value: `tpl:${tpl.key}`,
      label: `📋 Šablona: ${tpl.name}`,
      count: tplCounts.get(tpl.key) || 0,
    });
  }

  if (!includeSubjects) return options;
  const subjRows = db.prepare(`
    SELECT trim(subject) AS clean_subject, COUNT(DISTINCT registration_id) AS cnt
    FROM live_mail_messages
    WHERE registration_id IS NOT NULL AND (template_key = '' OR template_key = 'general_info') AND trim(subject) != ''
    GROUP BY lower(trim(subject))
    ORDER BY MAX(id) DESC
    LIMIT 30
  `).all();

  for (const s of subjRows) {
    options.push({
      value: `subj:${s.clean_subject}`,
      label: `📨 Předmět: ${s.clean_subject}`,
      count: s.cnt || 0,
    });
  }

  return options;
}

/**
 * Filters registration rows against a _live_mail_history filter ({ mode: 'not_sent'|'sent', values: string[] }).
 * @param {Array<object>} rows
 * @param {{ mode?: 'not_sent'|'sent', values?: string[] }} filterObj
 * @param {{ allowSubjectFilter?: boolean }} [options={}]
 * @returns {Array<object>}
 */
export function filterRowsByLiveMailHistory(rows, filterObj, { allowSubjectFilter = true } = {}) {
  const values = Array.isArray(filterObj?.values) ? filterObj.values.filter((v) => typeof v === 'string' && v) : [];
  if (!values.length) return rows;
  if (!allowSubjectFilter && values.some((v) => v.startsWith('subj:'))) return [];
  const mode = filterObj?.mode === 'sent' ? 'sent' : 'not_sent';

  const matchedIds = new Set();
  for (const target of values) {
    if (target === '__any__') {
      const anyRows = db.prepare(
        'SELECT DISTINCT registration_id FROM live_mail_messages WHERE registration_id IS NOT NULL'
      ).all();
      for (const r of anyRows) matchedIds.add(Number(r.registration_id));
    } else if (target.startsWith('tpl:')) {
      const tplKey = target.slice(4);
      const tplRows = db.prepare(
        'SELECT DISTINCT registration_id FROM live_mail_messages WHERE registration_id IS NOT NULL AND template_key = ?'
      ).all(tplKey);
      for (const r of tplRows) matchedIds.add(Number(r.registration_id));
    } else if (target.startsWith('subj:')) {
      const normSubj = target.slice(5).trim().toLowerCase();
      const subjRows = db.prepare(
        'SELECT DISTINCT registration_id FROM live_mail_messages WHERE registration_id IS NOT NULL AND lower(trim(subject)) = ?'
      ).all(normSubj);
      for (const r of subjRows) matchedIds.add(Number(r.registration_id));
    }
  }

  return rows.filter((r) => {
    const hasLiveSent = matchedIds.has(Number(r.id));
    return mode === 'sent' ? hasLiveSent : !hasLiveSent;
  });
}
