// =============================================================================
//  Layer 1 Data Repository: Email Campaigns & Per-Participant Send History
// =============================================================================

import { db, tx, audit } from '../../db.js';
import { nowLocal } from '../../validate.js';

/**
 * Atomically records an email campaign and its per-recipient logs inside tx().
 * @param {{
 *   kind?: string,
 *   templateKey?: string,
 *   templateName?: string,
 *   subject?: string,
 *   body?: string,
 *   actor?: string,
 *   simulated?: boolean,
 *   items?: Array<{
 *     registrationId?: number|null,
 *     recipientEmail?: string,
 *     recipientName?: string,
 *     subject?: string,
 *     body?: string,
 *     templateKey?: string,
 *     status?: 'sent'|'failed',
 *     error?: string,
 *     simulated?: boolean,
 *     sentAt?: string
 *   }>
 * }} params
 * @returns {{ campaignId: number, sentCount: number, failedCount: number }}
 */
export function recordEmailCampaign({
  kind = 'bulk',
  templateKey = '',
  templateName = '',
  subject = '',
  body = '',
  actor = '',
  simulated = false,
  items = [],
} = {}) {
  return tx(() => {
    const now = nowLocal();
    const sentCount = items.filter((item) => item.status === 'sent').length;
    const failedCount = items.filter((item) => item.status !== 'sent').length;

    const campRes = db.prepare(`
      INSERT INTO email_campaigns (
        kind, template_key, template_name, subject, body, actor,
        recipient_count, sent_count, failed_count, simulated, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(kind || 'bulk'),
      String(templateKey || ''),
      String(templateName || ''),
      String(subject || ''),
      String(body || ''),
      String(actor || ''),
      items.length,
      sentCount,
      failedCount,
      simulated ? 1 : 0,
      now
    );

    const campaignId = Number(campRes.lastInsertRowid);
    const insLog = db.prepare(`
      INSERT INTO email_logs (
        campaign_id, registration_id, recipient_email, recipient_name,
        subject, body, template_key, status, error, simulated, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of items) {
      insLog.run(
        campaignId,
        item.registrationId ? Number(item.registrationId) : null,
        String(item.recipientEmail || ''),
        String(item.recipientName || ''),
        String(item.subject || subject || ''),
        String(item.body || ''),
        String(item.templateKey ?? templateKey ?? ''),
        item.status === 'failed' ? 'failed' : 'sent',
        String(item.error || ''),
        (item.simulated ?? simulated) ? 1 : 0,
        String(item.sentAt || now)
      );
    }

    return { campaignId, sentCount, failedCount };
  });
}

/**
 * Returns a Map<registrationId, { count, preview }> for all successfully sent emails.
 * @returns {Map<number, { count: number, preview: Array<{ id: number, subject: string, template_name: string, sent_at: string, simulated: boolean }> }>}
 */
export function getRegistrationEmailSummaries() {
  const rows = db.prepare(`
    SELECT l.id, l.registration_id, l.subject, l.template_key, l.sent_at, l.simulated, c.template_name
    FROM email_logs l
    LEFT JOIN email_campaigns c ON c.id = l.campaign_id
    WHERE l.status = 'sent' AND l.registration_id IS NOT NULL
    ORDER BY l.id DESC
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
        id: r.id,
        subject: r.subject || '',
        template_name: r.template_name || '',
        sent_at: r.sent_at || '',
        simulated: Boolean(r.simulated),
      });
    }
  }
  return map;
}

/**
 * Returns the full email send history for a single registration, newest first.
 * @param {number} registrationId
 * @returns {Array<object>}
 */
export function getRegistrationEmailHistory(registrationId) {
  const rows = db.prepare(`
    SELECT l.*, c.kind, c.template_name, c.actor
    FROM email_logs l
    LEFT JOIN email_campaigns c ON c.id = l.campaign_id
    WHERE l.registration_id = ?
    ORDER BY l.id DESC
  `).all(Number(registrationId));

  return rows.map((r) => ({
    ...r,
    simulated: Boolean(r.simulated),
  }));
}

/**
 * Lists recorded email campaigns ordered newest first.
 * @param {{ limit?: number }} [options={}]
 * @returns {Array<object>}
 */
export function listEmailCampaigns({ limit = 200 } = {}) {
  const rows = db.prepare(`
    SELECT * FROM email_campaigns
    ORDER BY id DESC
    LIMIT ?
  `).all(Math.min(500, Math.max(1, Number(limit) || 200)));

  return rows.map((c) => ({
    ...c,
    simulated: Boolean(c.simulated),
  }));
}

/**
 * Returns campaign metadata and all recipient delivery rows, or null if not found.
 * @param {number} campaignId
 * @returns {{ campaign: object, recipients: Array<object> } | null}
 */
export function getEmailCampaignDetail(campaignId) {
  const numId = Number(campaignId);
  if (!numId) return null;
  const campaign = db.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(numId);
  if (!campaign) return null;

  const recipients = db.prepare(`
    SELECT l.*, r.seq_id AS reg_seq_id, r.first_name AS reg_first_name, r.last_name AS reg_last_name
    FROM email_logs l
    LEFT JOIN registrations r ON r.id = l.registration_id
    WHERE l.campaign_id = ?
    ORDER BY l.id ASC
  `).all(numId).map((r) => ({
    ...r,
    simulated: Boolean(r.simulated),
  }));

  return {
    campaign: { ...campaign, simulated: Boolean(campaign.simulated) },
    recipients,
  };
}

/**
 * Deletes an email campaign (cascades to email_logs) inside tx() with audit log.
 * @param {number} campaignId
 * @param {string} actor
 * @returns {boolean}
 */
export function deleteEmailCampaign(campaignId, actor = 'admin') {
  const numId = Number(campaignId);
  if (!numId) return false;
  return tx(() => {
    const existing = db.prepare('SELECT id, subject, recipient_count FROM email_campaigns WHERE id = ?').get(numId);
    if (!existing) return false;
    db.prepare('DELETE FROM email_campaigns WHERE id = ?').run(numId);
    audit({
      actor,
      action: 'email_history_delete',
      note: `Smazána e-mailová kampaň #${numId} („${existing.subject}“, ${existing.recipient_count} příjemců)`,
    });
    return true;
  });
}

/**
 * Deletes all simulated email campaigns inside tx() and logs the cleanup to audit_log.
 * @param {string} actor
 * @returns {number} Number of deleted campaigns.
 */
export function clearSimulatedEmailCampaigns(actor = 'admin') {
  return tx(() => {
    const count = db.prepare('SELECT COUNT(*) AS cnt FROM email_campaigns WHERE simulated = 1').get()?.cnt || 0;
    if (!count) return 0;
    db.prepare('DELETE FROM email_campaigns WHERE simulated = 1').run();
    audit({
      actor,
      action: 'email_history_clear_sim',
      note: `Odstraněno ${count} simulovaných e-mailových kampaní z historie`,
    });
    return count;
  });
}

/**
 * Returns a Set of registration IDs that already successfully received the specified template/subject.
 * For generic 'custom' or ad-hoc emails without a dedicated template key, matches by normalized subject.
 * `literalOnly` ignores personalised subjects, so the result cannot reveal their hidden values (ADR-003).
 * @param {{ templateKey?: string, subject?: string, literalOnly?: boolean }} [params={}]
 * @returns {Set<number>}
 */
export function getAlreadySentRegistrationIds({ templateKey = '', subject = '', literalOnly = false } = {}) {
  const key = String(templateKey || '').trim();
  const subj = String(subject || '').trim().toLowerCase();

  let rows = [];
  if (key && key !== 'custom') {
    rows = db.prepare(`
      SELECT DISTINCT registration_id
      FROM email_logs
      WHERE status = 'sent' AND registration_id IS NOT NULL AND template_key = ?
    `).all(key);
  } else if (subj) {
    rows = db.prepare(`
      SELECT DISTINCT registration_id
      FROM email_logs
      WHERE status = 'sent' AND registration_id IS NOT NULL AND lower(trim(subject)) = ?1
        AND (?2 = 0 OR campaign_id IN (SELECT id FROM email_campaigns WHERE kind = 'bulk' AND lower(trim(subject)) = ?1))
    `).all(subj, literalOnly ? 1 : 0);
  }

  return new Set(rows.map((r) => Number(r.registration_id)).filter(Boolean));
}

/**
 * Returns lookup maps of already-sent registration IDs grouped by template key and normalized subject.
 * @returns {{ byTemplate: Record<string, number[]>, bySubject: Record<string, number[]> }}
 */
export function getSentRegistrationMap() {
  const rows = db.prepare(`
    SELECT DISTINCT registration_id, template_key, lower(trim(subject)) AS norm_subject
    FROM email_logs
    WHERE status = 'sent' AND registration_id IS NOT NULL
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

  const byTemplate = Object.fromEntries(Array.from(byTpl.entries(), ([k, s]) => [k, Array.from(s)]));
  const bySubject = Object.fromEntries(Array.from(bySubj.entries(), ([k, s]) => [k, Array.from(s)]));
  return { byTemplate, bySubject };
}

/**
 * Builds filter target options for _email_history in /api/admin/column-values.
 * @param {Array<{ key: string, name: string }>} [allTemplates=[]]
 * @returns {Array<{ value: string, label: string, count: number }>}
 */
export function getEmailHistoryFilterOptions(allTemplates = [], { includeSubjects = true } = {}) {
  const anyCount = db.prepare(`
    SELECT COUNT(DISTINCT registration_id) AS cnt
    FROM email_logs
    WHERE status = 'sent' AND registration_id IS NOT NULL
  `).get()?.cnt || 0;

  const options = [
    { value: '__any__', label: '✉️ Jakýkoliv e-mail (aspoň 1 odeslaný)', count: anyCount },
  ];

  const tplCountRows = db.prepare(`
    SELECT template_key, COUNT(DISTINCT registration_id) AS cnt
    FROM email_logs
    WHERE status = 'sent' AND registration_id IS NOT NULL AND template_key != ''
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

  if (includeSubjects) {
    const subjRows = db.prepare(`
      SELECT trim(subject) AS clean_subject, COUNT(DISTINCT registration_id) AS cnt
      FROM email_logs
      WHERE status = 'sent' AND registration_id IS NOT NULL AND (template_key = '' OR template_key = 'custom') AND trim(subject) != ''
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
  }

  return options;
}

/**
 * Filters registration rows against an _email_history filter ({ mode: 'not_sent'|'sent', values: string[] }).
 * @param {Array<object>} rows
 * @param {{ mode?: 'not_sent'|'sent', values?: string[] }} filterObj
 * @param {{ allowSubjectFilter?: boolean }} [options={}]
 * @returns {Array<object>}
 */
export function filterRowsByEmailHistory(rows, filterObj, { allowSubjectFilter = true } = {}) {
  const rawValues = Array.isArray(filterObj?.values)
    ? filterObj.values.filter((target) => typeof target === 'string' && target)
    : [];
  if (!rawValues.length) return rows;
  if (!allowSubjectFilter && rawValues.some((target) => target.startsWith('subj:'))) return [];
  const values = rawValues;
  const mode = filterObj?.mode === 'sent' ? 'sent' : 'not_sent';

  const matchedIds = new Set();
  for (const target of values) {
    if (target === '__any__') {
      const anyRows = db.prepare(`
        SELECT DISTINCT registration_id FROM email_logs WHERE status = 'sent' AND registration_id IS NOT NULL
      `).all();
      for (const r of anyRows) matchedIds.add(Number(r.registration_id));
    } else if (target.startsWith('tpl:')) {
      const tplKey = target.slice(4);
      const tplRows = db.prepare(`
        SELECT DISTINCT registration_id FROM email_logs WHERE status = 'sent' AND registration_id IS NOT NULL AND template_key = ?
      `).all(tplKey);
      for (const r of tplRows) matchedIds.add(Number(r.registration_id));
    } else if (target.startsWith('subj:')) {
      const normSubj = target.slice(5).trim().toLowerCase();
      const subjRows = db.prepare(`
        SELECT DISTINCT registration_id FROM email_logs WHERE status = 'sent' AND registration_id IS NOT NULL AND lower(trim(subject)) = ?
      `).all(normSubj);
      for (const r of subjRows) matchedIds.add(Number(r.registration_id));
    }
  }

  return rows.filter((r) => {
    const hasEmailSent = matchedIds.has(Number(r.id));
    return mode === 'sent' ? hasEmailSent : !hasEmailSent;
  });
}

/**
 * Last real (non-simulated) successful send time per registration for one template.
 * @param {string} templateKey
 * @returns {Map<number, string>} registrationId -> sent_at
 */
export function getLastSentAtByTemplate(templateKey) {
  const rows = db.prepare(`
    SELECT registration_id AS id, MAX(sent_at) AS sentAt
    FROM email_logs
    WHERE status = 'sent' AND simulated = 0 AND registration_id IS NOT NULL AND template_key = ?
    GROUP BY registration_id
  `).all(String(templateKey || ''));
  return new Map(rows.map((r) => [Number(r.id), String(r.sentAt || '')]));
}
