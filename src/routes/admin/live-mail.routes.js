// =============================================================================
//  Layer 3 HTTP Routes: Live Mail Module (/api/admin/live-mail/*)
// =============================================================================

import express from 'express';
import { audit, getRegistration } from '../../db.js';
import {
  allLiveMailTemplates,
  getLiveMailTemplate,
  saveLiveMailTemplate,
  deleteLiveMailTemplate,
  listLiveMailCampaigns,
  getLiveMailCampaignDetail,
  deleteLiveMailCampaign,
  deleteLiveMailMessage,
  getSentLiveRegistrationMap
} from '../../db/repos/live-mail.repo.js';
import { canSeeAllRegistrationColumns, sanitizeCampaign, sanitizeLiveMailRow, sanitizeSentMap } from '../../domain/email-history-visibility.js';
import { compileLiveMessage, sendBulkLiveMessages } from '../../services/live-mail.service.js';
import {
  broadcastKioskChange,
  broadcastPublicCardUpdate,
  registerLiveMailSseClient,
  broadcastLiveMailChange
} from '../../services/kiosk-events.service.js';
import { actorOf } from '../../auth.js';
import { nowLocal } from '../../validate.js';
import { requirePermission } from './middleware.js';

export const liveMailRouter = express.Router();

const requireLiveMailPerm = requirePermission('canLiveMail', 'Nemáte oprávnění k modulu Pošta Live.');

liveMailRouter.get('/live-mail/events', requireLiveMailPerm, (req, res) => {
  registerLiveMailSseClient(req, res);
});

liveMailRouter.get('/live-mail/templates', requireLiveMailPerm, (_req, res) => {
  res.json({ ok: true, templates: allLiveMailTemplates() });
});

liveMailRouter.post('/live-mail/templates', requireLiveMailPerm, (req, res) => {
  const { id, key, name, subject, body } = req.body || {};
  if (!String(name || '').trim() || !String(subject || '').trim()) {
    return res.status(400).json({ error: 'Název i předmět šablony jsou povinné.' });
  }
  try {
    const template = saveLiveMailTemplate({ id, key, name, subject, body: body || '' });
    audit({
      actor: actorOf(req.user),
      action: 'live_mail_template_save',
      note: `Uložení Live šablony: ${template.name} (#${template.id})`
    });
    res.json({ ok: true, template });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

liveMailRouter.delete('/live-mail/templates/:id', requireLiveMailPerm, (req, res) => {
  try {
    const deleted = deleteLiveMailTemplate(Number(req.params.id));
    audit({
      actor: actorOf(req.user),
      action: 'live_mail_template_delete',
      note: `Smazání Live šablony: ${deleted.name} (#${deleted.id})`
    });
    res.json({ ok: true, deleted: true });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

liveMailRouter.post('/live-mail/preview', requireLiveMailPerm, (req, res) => {
  const { templateId, templateKey, customSubject, customBody, registrationId } = req.body || {};
  let tpl = null;
  if (templateId || templateKey) {
    tpl = getLiveMailTemplate(templateId || templateKey);
  }
  if (!tpl) {
    tpl = {
      subject: customSubject || 'Informace od organizátorů MC 2026',
      body: customBody || ''
    };
  } else if (customSubject !== undefined || customBody !== undefined) {
    tpl = {
      ...tpl,
      subject: customSubject ?? tpl.subject,
      body: customBody ?? tpl.body
    };
  }

  let registration = registrationId ? getRegistration(Number(registrationId)) : null;
  if (!registration) {
    registration = {
      id: 999,
      seq_id: 1042,
      form_id: 1,
      first_name: 'Jan',
      last_name: 'Novák',
      email: 'jan.novak@example.cz',
      phone: '+420 777 123 456',
      city: 'Brno',
      ticket_type: 'Standard',
      diet: 'Bez laktózy',
      tshirt_size: 'L',
      workshop_group: 'Skupina 1',
      accommodation_house: 'Hotel Rada',
      accommodation_bed: 'Pokoj 01 / Lůžko 1',
      created_at: nowLocal()
    };
  }

  try {
    const compiled = compileLiveMessage({
      template: tpl,
      registration,
      allowedColumns: req.perms?.columns || []
    });
    res.json({
      ok: true,
      preview: {
        ...compiled,
        seqId: registration.seq_id || registration.id,
        sentAt: nowLocal()
      }
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

liveMailRouter.post('/live-mail/send-bulk', requireLiveMailPerm, (req, res) => {
  const { recipientIds, templateId, templateKey, customSubject, customBody, skipAlreadySent, expectedCount } = req.body || {};
  if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
    return res.status(400).json({ error: 'Nebyli vybráni žádní příjemci.' });
  }

  const uniqueIds = [...new Set(recipientIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  const recipients = [];
  for (const id of uniqueIds) {
    const r = getRegistration(id);
    if (r) recipients.push(r);
  }
  if (recipients.length === 0) {
    return res.status(400).json({ error: 'Nebyli nalezeni žádní platní účastníci.' });
  }

  const template = (templateId || templateKey) ? getLiveMailTemplate(templateId || templateKey) : null;
  try {
    const result = sendBulkLiveMessages({
      recipients,
      template,
      customSubject,
      customBody,
      actor: actorOf(req.user),
      skipAlreadySent: Boolean(skipAlreadySent),
      allowedColumns: req.perms?.columns || [],
      expectedCount,
      canSeeSubjects: canSeeAllRegistrationColumns(req.perms)
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code, count: err.count });
  }
});

liveMailRouter.get('/live-mail/history', requireLiveMailPerm, (req, res) => {
  res.json({
    ok: true,
    campaigns: listLiveMailCampaigns().map((c) => sanitizeCampaign(c, req.perms)),
    sentMap: sanitizeSentMap(getSentLiveRegistrationMap(), req.perms)
  });
});

liveMailRouter.get('/live-mail/history/:id', requireLiveMailPerm, (req, res) => {
  const detail = getLiveMailCampaignDetail(Number(req.params.id));
  if (!detail) return res.status(404).json({ error: 'Kampaň Pošty Live nenalezena.' });
  res.json({
    ok: true,
    campaign: sanitizeCampaign(detail.campaign, req.perms),
    recipients: detail.recipients.map((r) => sanitizeLiveMailRow(r, { perms: req.perms }))
  });
});

liveMailRouter.delete('/live-mail/history/:id', requireLiveMailPerm, (req, res) => {
  const result = deleteLiveMailCampaign(Number(req.params.id), actorOf(req.user));
  if (!result.deleted) return res.status(404).json({ error: 'Kampaň Pošty Live nenalezena.' });
  if (result.affectedUids.length > 0) broadcastPublicCardUpdate(result.affectedUids);
  broadcastKioskChange({ type: 'live_mail_deleted' });
  broadcastLiveMailChange({ type: 'deleted' });
  res.json({ ok: true });
});

liveMailRouter.delete('/live-mail/messages/:id', requireLiveMailPerm, (req, res) => {
  const result = deleteLiveMailMessage(Number(req.params.id), actorOf(req.user));
  if (!result.deleted) return res.status(404).json({ error: 'Zpráva Pošty Live nenalezena.' });
  if (result.affectedUids.length > 0) broadcastPublicCardUpdate(result.affectedUids);
  broadcastKioskChange({ type: 'live_mail_deleted', participantId: result.registrationId });
  broadcastLiveMailChange({ type: 'deleted' });
  res.json({ ok: true, registrationId: result.registrationId });
});
