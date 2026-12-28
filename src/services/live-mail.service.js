// =============================================================================
//  Layer 2 Service: Live Mail Compilation, Bulk Sending & SSE Notification
// =============================================================================

import { audit } from '../db.js';
import {
  recordLiveMailCampaign,
  getAlreadySentLiveRegistrationIds
} from '../db/repos/live-mail.repo.js';
import { getVariableSymbol } from '../db/repos/variable-symbol.repo.js';
import { withPublicBedLabels } from '../db/repos/catalog-usage.repo.js';
import { assertRecipientCount } from '../domain/recipient-count.js';
import { interpolateTemplate } from '../domain/template-vars.js';
import { getWorkshopTemplateVars } from './catalog-options.service.js';
import { broadcastKioskChange, broadcastPublicCardUpdate, broadcastLiveMailChange } from './kiosk-events.service.js';

/**
 * Compiles a Live Mail message for a single participant while respecting ADR-003 column blindness.
 * @param {{
 *   template: { subject?: string, body?: string },
 *   registration?: Record<string, unknown>,
 *   allowedColumns?: string[]|null
 * }} params
 * @returns {{
 *   subject: string,
 *   body: string,
 *   recipientName: string,
 *   registrationId: number|null,
 *   hasNfc: boolean
 * }}
 */
export function compileLiveMessage({ template = {}, registration = {}, allowedColumns = null } = {}) {
  const [reg] = withPublicBedLabels([registration && typeof registration === 'object' ? registration : {}]);
  const extraVars = {
    id: String(reg.id || ''),
    seq_id: String(reg.seq_id || reg.id || ''),
    event_name: 'MC 2026',
    ...(allowedColumns === null || allowedColumns.includes('variable_symbol') ? { variable_symbol: getVariableSymbol(reg) } : {}),
    ...getWorkshopTemplateVars(reg, allowedColumns),
  };

  const subject = interpolateTemplate(template.subject ?? '', reg, { allowedColumns, extraVars })
    .trim()
    .slice(0, 200);
  const body = interpolateTemplate(template.body ?? '', reg, { allowedColumns, extraVars })
    .trim()
    .slice(0, 4000);

  const canFirst = allowedColumns === null || (Array.isArray(allowedColumns) && allowedColumns.includes('first_name'));
  const canLast = allowedColumns === null || (Array.isArray(allowedColumns) && allowedColumns.includes('last_name'));
  const first = canFirst ? String(reg.first_name || '') : '';
  const last = canLast ? String(reg.last_name || '') : '';
  const recipientName = `${first} ${last}`.trim() || `#${reg.seq_id || reg.id || '?'}`;

  return {
    subject,
    body,
    recipientName,
    registrationId: reg.id ? Number(reg.id) : null,
    hasNfc: Boolean(String(reg.nfc_uid || '').trim()),
  };
}

/**
 * Sends a bulk Live Mail campaign to selected/filtered participants, records history in DB,
 * and broadcasts SSE refresh pings to connected participant cards and admin kiosks.
 *
 * @param {{
 *   recipients: Array<Record<string, unknown>>,
 *   template?: object|null,
 *   customSubject?: string,
 *   customBody?: string,
 *   actor?: string,
 *   skipAlreadySent?: boolean,
 *   allowedColumns?: string[]|null,
 *   expectedCount?: number|null,
 *   canSeeSubjects?: boolean
 * }} params
 * @returns {{
 *   total: number,
 *   sent: number,
 *   skipped: number,
 *   pairedCount: number,
 *   campaignId: number|null
 * }}
 */
export function sendBulkLiveMessages({
  recipients = [],
  template = null,
  customSubject,
  customBody,
  actor = 'admin',
  skipAlreadySent = false,
  allowedColumns = null,
  expectedCount = null,
  canSeeSubjects = true,
} = {}) {
  const baseTpl = template
    ? {
        ...template,
        subject: customSubject !== undefined && String(customSubject).trim() !== '' ? customSubject : template.subject,
        body: customBody !== undefined && String(customBody).trim() !== '' ? customBody : template.body,
      }
    : {
        key: '',
        name: 'Vlastní Live zpráva',
        subject: customSubject || '',
        body: customBody || '',
      };

  const rawSubject = String(baseTpl.subject || '').trim();
  const rawBody = String(baseTpl.body || '').trim();
  if (!rawSubject && !rawBody) {
    const err = new Error('Vyplňte předmět nebo text Live zprávy.');
    err.status = 400;
    throw err;
  }

  let targetRecipients = Array.isArray(recipients) ? recipients : [];
  let skipped = 0;
  if (skipAlreadySent) {
    const alreadySentSet = getAlreadySentLiveRegistrationIds({
      templateKey: baseTpl.key || '',
      subject: rawSubject,
      literalOnly: !canSeeSubjects,
    });
    const filtered = targetRecipients.filter((r) => !r.id || !alreadySentSet.has(Number(r.id)));
    skipped = targetRecipients.length - filtered.length;
    targetRecipients = filtered;
  }
  // ADR-003: kdo nevidí předměty odeslaných zpráv, porovnává počet před vynecháním podle předmětu.
  const isMatchedBySubject = !baseTpl.key || ['custom', 'general_info'].includes(baseTpl.key);
  assertRecipientCount(expectedCount, canSeeSubjects || !isMatchedBySubject ? targetRecipients.length : recipients.length);

  const items = [];
  let pairedCount = 0;
  for (const rec of targetRecipients) {
    const compiled = compileLiveMessage({
      template: { ...baseTpl },
      registration: rec,
      allowedColumns,
    });
    if (compiled.hasNfc) pairedCount++;
    items.push({
      registrationId: compiled.registrationId,
      recipientName: compiled.recipientName,
      subject: compiled.subject || rawSubject || 'Zpráva z MC 2026',
      body: compiled.body,
      templateKey: baseTpl.key || '',
    });
  }

  let campaignId = null;
  let affectedUids = [];
  if (items.length > 0) {
    const camp = recordLiveMailCampaign({
      kind: 'bulk',
      templateKey: baseTpl.key || '',
      templateName: baseTpl.name || '',
      subject: rawSubject || items[0].subject,
      body: rawBody,
      actor,
      items,
    });
    campaignId = camp.campaignId;
    affectedUids = camp.affectedUids;
  }

  if (items.length > 0) {
    audit({
      actor,
      action: 'live_mail_bulk',
      note: `Pošta Live: odesláno ${items.length} účastníkům (s NFC: ${pairedCount})${skipped ? `, vynecháno duplicit: ${skipped}` : ''}`,
    });
  }

  if (affectedUids.length > 0) {
    broadcastPublicCardUpdate(affectedUids);
  }
  if (items.length > 0) {
    broadcastKioskChange({ type: 'live_mail_sent' });
    broadcastLiveMailChange({ type: 'sent', campaignId });
  }

  return {
    total: targetRecipients.length,
    sent: items.length,
    skipped,
    pairedCount,
    campaignId,
  };
}
