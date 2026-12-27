// =============================================================================
//  Layer 0 Pure Domain: Email History Visibility by Column Permissions (ADR-003)
// =============================================================================

import { COLUMN_KEYS } from '../fields.js';

const isLecturerKind = (kind) => String(kind || '').startsWith('lecturer_');

/**
 * Returns true if the actor is superadmin or allowed to read every registration column.
 * @param {{ superadmin?: boolean, columns?: string[] } | null | undefined} perms
 * @returns {boolean}
 */
export function canSeeAllRegistrationColumns(perms) {
  if (perms?.superadmin) return true;
  const allowed = new Set(perms?.columns || []);
  return COLUMN_KEYS.every((key) => allowed.has(key));
}

/**
 * Returns true if the actor may read compiled campaign/email text (subject, body, error).
 * Lecturer campaigns additionally require `canCatalogs`.
 * @param {{ superadmin?: boolean, columns?: string[], canCatalogs?: boolean } | null | undefined} perms
 * @param {string} [kind='']
 * @returns {boolean}
 */
export function canSeeCampaignText(perms, kind = '') {
  if (perms?.superadmin) return true;
  if (isLecturerKind(kind)) return Boolean(perms?.canCatalogs) && canSeeAllRegistrationColumns(perms);
  return canSeeAllRegistrationColumns(perms);
}

/**
 * Filters a campaign summary row so unauthorized actors receive only metadata.
 * @param {object} campaign
 * @param {object | null | undefined} perms
 * @returns {object}
 */
export function sanitizeCampaign(campaign, perms) {
  if (!campaign || canSeeCampaignText(perms, campaign.kind)) return campaign;
  return {
    id: campaign.id,
    kind: campaign.kind,
    template_key: campaign.template_key,
    template_name: campaign.template_name,
    actor: campaign.actor,
    recipient_count: campaign.recipient_count,
    sent_count: campaign.sent_count,
    failed_count: campaign.failed_count,
    simulated: campaign.simulated,
    created_at: campaign.created_at,
    ...('read_count' in campaign ? { read_count: campaign.read_count } : {}), // Pošta Live
  };
}

/**
 * Projects recipient identity fields strictly within `perms.columns` (ADR-003).
 * Lecturer campaigns additionally require `canCatalogs`.
 * @param {object} row
 * @param {object | null | undefined} perms
 * @param {{ kind?: string, reg?: object | null }} [options={}]
 * @returns {object}
 */
export function projectRecipientIdentity(row, { perms = null, kind = '', reg = null } = {}) {
  if (perms?.superadmin) {
    return {
      recipient_name: row.recipient_name,
      recipient_email: row.recipient_email,
    };
  }
  if (isLecturerKind(kind) && !perms?.canCatalogs) {
    return {};
  }
  const allowed = new Set(perms?.columns || []);
  const out = {};
  if (allowed.has('email')) {
    out.recipient_email = row.recipient_email ?? reg?.email ?? '';
  }
  const hasSplit = Boolean(reg) || row.reg_first_name != null || row.reg_last_name != null;
  if (hasSplit) {
    if (allowed.has('first_name') || allowed.has('last_name')) {
      const first = allowed.has('first_name') ? (reg?.first_name ?? row.reg_first_name ?? '') : '';
      const last = allowed.has('last_name') ? (reg?.last_name ?? row.reg_last_name ?? '') : '';
      out.recipient_name = `${first} ${last}`.trim();
    }
  } else if (allowed.has('first_name') && allowed.has('last_name')) {
    out.recipient_name = row.recipient_name ?? '';
  }
  return out;
}

/**
 * Filters a single email log row for campaign detail or participant email history.
 * Always removes temporary SQL join columns (`reg_first_name`, `reg_last_name`).
 * @param {object} row
 * @param {{ kind?: string, perms?: object | null, reg?: object | null }} [options={}]
 * @returns {object}
 */
export function sanitizeEmailLogRow(row, { kind = '', perms = null, reg = null } = {}) {
  const { reg_first_name: _rf, reg_last_name: _rl, ...cleanRow } = row || {};
  if (perms?.superadmin) return cleanRow;

  const effectiveKind = kind || cleanRow.kind || '';
  const out = {
    id: cleanRow.id,
    campaign_id: cleanRow.campaign_id,
    registration_id: cleanRow.registration_id,
    template_key: cleanRow.template_key,
    status: cleanRow.status,
    simulated: cleanRow.simulated,
    sent_at: cleanRow.sent_at,
  };
  if ('reg_seq_id' in cleanRow) out.reg_seq_id = cleanRow.reg_seq_id;
  if ('kind' in cleanRow) out.kind = cleanRow.kind;
  if ('template_name' in cleanRow) out.template_name = cleanRow.template_name;
  if ('actor' in cleanRow) out.actor = cleanRow.actor;

  Object.assign(out, projectRecipientIdentity(row, { perms, kind: effectiveKind, reg }));

  if (canSeeCampaignText(perms, effectiveKind)) {
    out.subject = cleanRow.subject;
    out.body = cleanRow.body;
    out.error = cleanRow.error;
  }
  return out;
}

/**
 * Filters a full campaign detail payload (`{ campaign, recipients }`).
 * @param {{ campaign: object, recipients: object[] }} detail
 * @param {object | null | undefined} perms
 * @returns {{ campaign: object, recipients: object[] }}
 */
export function sanitizeCampaignDetail(detail, perms) {
  return {
    campaign: sanitizeCampaign(detail.campaign, perms),
    recipients: (detail.recipients || []).map((r) => sanitizeEmailLogRow(r, { kind: detail.campaign?.kind, perms })),
  };
}

/**
 * Filters one Live Mail message row (campaign recipient or participant history) by column permissions (#526).
 * Always removes temporary SQL join columns (`reg_first_name`, `reg_last_name`).
 * @param {object} row
 * @param {{ perms?: object | null, reg?: object | null }} [options={}]
 * @returns {object}
 */
export function sanitizeLiveMailRow(row, { perms = null, reg = null } = {}) {
  if (canSeeAllRegistrationColumns(perms)) {
    const { reg_first_name: _rf, reg_last_name: _rl, ...cleanRow } = row;
    return cleanRow;
  }
  const { recipient_email: _email, ...out } = sanitizeEmailLogRow(row, { perms, reg });
  for (const key of ['read_at', 'is_read', 'has_nfc']) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/**
 * Omits `bySubject` from sentMap when the actor may not read compiled email subjects.
 * @param {{ byTemplate?: Record<string, number[]>, bySubject?: Record<string, number[]> } | null | undefined} sentMap
 * @param {object | null | undefined} perms
 * @returns {{ byTemplate: Record<string, number[]>, bySubject: Record<string, number[]> }}
 */
export function sanitizeSentMap(sentMap, perms) {
  if (canSeeAllRegistrationColumns(perms)) {
    return sentMap || { byTemplate: {}, bySubject: {} };
  }
  return { byTemplate: sentMap?.byTemplate || {}, bySubject: {} };
}

/**
 * Strips `subject` (and the Live Mail `body`) from grid hover tooltip previews when compiled text is restricted.
 * @param {Array<{ id: number, subject?: string, template_name?: string, sent_at?: string, simulated?: boolean }>} preview
 * @param {object | null | undefined} perms
 * @returns {Array<object>}
 */
export function sanitizeEmailPreviewList(preview, perms) {
  const list = Array.isArray(preview) ? preview : [];
  if (canSeeAllRegistrationColumns(perms)) return list;
  return list.map(({ id, template_name, sent_at, simulated }) => ({ id, template_name, sent_at, simulated }));
}
