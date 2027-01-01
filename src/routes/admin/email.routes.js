import express from 'express';
import {
  tx,
  kvGet,
  audit,
  getRegistration,
  getEmailConfig,
  saveEmailConfig,
  allEmailTemplates,
  getEmailTemplate,
  saveEmailTemplate,
  deleteEmailTemplate
} from '../../db.js';
import { ENV_VALUE_REFUSED } from '../../config.js';
import { nowLocal } from '../../validate.js';
import { actorOf } from '../../auth.js';
import { compileEmail, sendEmail, sendBulkEmails, isEmailSimulated, verifySmtp, verifyRelay } from '../../email.js';
import { parseEmailConfigUpdate } from '../../domain/email-config.js';
import { MAIL_CHANNELS, describeChannels, mergeRelaySettings, ownRelay, sendMethodOf } from '../../domain/mail-channels.js';
import {
  listEmailCampaigns,
  getEmailCampaignDetail,
  deleteEmailCampaign,
  clearSimulatedEmailCampaigns,
  getSentRegistrationMap
} from '../../db/repos/email-history.repo.js';
import {
  canSeeAllRegistrationColumns,
  sanitizeCampaign,
  sanitizeCampaignDetail,
  sanitizeSentMap
} from '../../domain/email-history-visibility.js';
import { requirePermission } from './middleware.js';

export const emailRouter = express.Router();

// ========================================================= POŠTA A E-MAILY ====
const requireEmailPerm = requirePermission('canEmail', 'Nemáte oprávnění k odesílání e-mailů ani správě pošty.');

/**
 * Konfigurace pro prohlížeč: hesla SMTP i relayů nikdy neopustí server; URL relaye vidí jen
 * superadmin a jen tu uloženou v aplikaci (URL z proměnných Railway se neposílá).
 */
function publicEmailConfig(cfg, superadmin = false) {
  const { relays: _relays, ...rest } = cfg;
  const channels = describeChannels(cfg);
  for (const ch of Object.values(channels)) {
    if (!superadmin || ch.fromEnv) ch.url = '';
  }
  return {
    ...rest,
    smtpPass: cfg.smtpPass ? '********' : '',
    hasSmtpPass: Boolean(cfg.smtpPass),
    sendMethod: sendMethodOf(cfg),
    mailChannels: channels
  };
}

const APPS_SCRIPT_URL = /^https:\/\/script\.google\.com\//;

/** Zadal uživatel nové heslo? Prázdné nebo maskované (hvězdičky/tečky) znamená „použij uložené“. */
const isTypedSecret = (value) => typeof value === 'string' && value.trim() !== '' && !/^[*•]+$/.test(value.trim());
const smtpHostOf = (cfg) => String(cfg.smtpHost || 'smtp.gmail.com').trim().toLowerCase();

// Konfigurace e-mailu (heslo je maskováno pro bezpečný přenos)
emailRouter.get('/email/config', requireEmailPerm, (req, res) => {
  res.json({ ok: true, config: publicEmailConfig(getEmailConfig(), Boolean(req.perms?.superadmin)) });
});

// Bezpečné zobrazení hesla aplikace (pouze pro superadmina)
emailRouter.get('/email/reveal-pass', requireEmailPerm, (req, res) => {
  if (!req.perms?.superadmin) {
    return res.status(403).json({ error: 'Pouze superadmin smí zobrazit heslo aplikace.' });
  }
  const cfg = getEmailConfig();
  res.json({
    ok: true,
    smtpUser: cfg.smtpUser || '',
    smtpPass: cfg.smtpPass || ''
  });
});

// Uložení konfigurace e-mailu
emailRouter.post('/email/config', requireEmailPerm, (req, res) => {
  const cur = getEmailConfig();
  const { update, status, error } = parseEmailConfigUpdate(req.body, Boolean(req.perms?.superadmin), cur);
  if (error) return res.status(status).json({ error });

  if (update.relays !== undefined) {
    update.relays = mergeRelaySettings(cur.relays, update.relays);
    if (Object.values(update.relays).some((r) => r.url && !APPS_SCRIPT_URL.test(r.url))) {
      return res.status(400).json({ error: 'URL relaye musí být webová aplikace Apps Script (https://script.google.com/…).' });
    }
  }
  // Ochrana hesla: Pokud je heslo prázdné nebo maskované (hvězdičky/tečky), ponecháme stávající uložené heslo!
  if (!isTypedSecret(update.smtpPass)) delete update.smtpPass;

  const prevStored = kvGet('email_config', {});
  const prevSim = prevStored.simulationMode !== undefined ? Boolean(prevStored.simulationMode) : Boolean(cur.simulationMode);
  const flagLabel = (val) => (val ? 'zapnuto' : 'vypnuto');
  const changes = [];
  if (update.simulationMode !== undefined && update.simulationMode !== prevSim) {
    changes.push(`Režim simulace: ${flagLabel(prevSim)} → ${flagLabel(update.simulationMode)}`);
  }
  if (update.autoConfirmEnabled !== undefined && update.autoConfirmEnabled !== Boolean(cur.autoConfirmEnabled)) {
    changes.push(`Automatické potvrzení: ${flagLabel(cur.autoConfirmEnabled)} → ${flagLabel(update.autoConfirmEnabled)}`);
  }

  let saved;
  try {
    saved = tx(() => {
      const next = saveEmailConfig(update);
      audit({
        actor: actorOf(req.user),
        action: 'email_config_update',
        note: changes.length
          ? `Úprava konfigurace e-mailového modulu (${changes.join('; ')})`
          : 'Úprava konfigurace e-mailového modulu (trvalé uložení)'
      });
      return next;
    });
  } catch (err) {
    if (err.code !== ENV_VALUE_REFUSED) throw err;
    return res.status(400).json({ error: err.message });
  }

  res.json({ ok: true, config: publicEmailConfig(saved, Boolean(req.perms?.superadmin)) });
});

// Seznam šablon
emailRouter.get('/email/templates', requireEmailPerm, (req, res) => {
  res.json({ ok: true, templates: allEmailTemplates() });
});

// Uložení šablony
emailRouter.post('/email/templates', requireEmailPerm, (req, res) => {
  const { id, key, name, subject, body } = req.body || {};
  if (!name || !subject) {
    return res.status(400).json({ error: 'Název i předmět šablony jsou povinné.' });
  }
  if (id && !(Number(id) > 0)) return res.status(404).json({ error: 'Šablona nebyla nalezena.' });
  let tpl;
  try {
    tpl = saveEmailTemplate({ id, key, name, subject, body: body || '' });
  } catch (err) {
    if (!/UNIQUE constraint failed/i.test(err.message)) throw err;
    return res.status(409).json({ error: 'Šablona s tímto klíčem už existuje.' });
  }
  if (!tpl) return res.status(404).json({ error: 'Šablona nebyla nalezena.' });
  audit({
    actor: actorOf(req.user),
    action: 'email_template_save',
    note: `Uložení e-mailové šablony: ${tpl.name} (#${tpl.id})`
  });
  res.json({ ok: true, template: tpl });
});

// Smazání šablony
emailRouter.delete('/email/templates/:id', requireEmailPerm, (req, res) => {
  const id = Number(req.params.id);
  try {
    const deleted = deleteEmailTemplate(id);
    audit({
      actor: actorOf(req.user),
      action: 'email_template_delete',
      note: `Smazání e-mailové šablony: ${deleted.name} (#${deleted.id})`
    });
    res.json({ ok: true, deleted: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Náhled e-mailu pro danou šablonu a účastníka
emailRouter.post('/email/preview', requireEmailPerm, async (req, res) => {
  const { templateId, templateKey, customSubject, customBody, registrationId } = req.body || {};
  let tpl = null;
  if (templateId || templateKey) {
    tpl = getEmailTemplate(templateId || templateKey);
  }
  if (!tpl) {
    tpl = {
      subject: customSubject || 'Zpráva z MC 2026',
      body: customBody || ''
    };
  } else if (customSubject !== undefined || customBody !== undefined) {
    tpl = {
      ...tpl,
      subject: customSubject ?? tpl.subject,
      body: customBody ?? tpl.body
    };
  }

  let registration = null;
  if (registrationId) {
    registration = getRegistration(registrationId);
  }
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
      created_at: nowLocal()
    };
  }

  try {
    const compiled = await compileEmail({
      template: tpl,
      registration,
      config: getEmailConfig(),
      allowedColumns: req.perms?.columns || []
    });
    res.json({ ok: true, preview: compiled });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Zkušební testovací e-mail na zadanou adresu (např. administrátora)
emailRouter.post('/email/test', requireEmailPerm, async (req, res) => {
  const { targetEmail, templateId, templateKey, customSubject, customBody, registrationId } = req.body || {};
  const to = String(targetEmail || req.user.email || '').trim();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to)) {
    return res.status(400).json({ error: 'Zadejte platnou cílovou e-mailovou adresu pro test.' });
  }

  let tpl = null;
  if (templateId || templateKey) {
    tpl = getEmailTemplate(templateId || templateKey);
  }
  if (!tpl) {
    tpl = {
      subject: customSubject || 'Zkušební testovací e-mail – MC 2026',
      body: customBody || 'Toto je zkušební e-mail z administrativního systému MC 2026.'
    };
  } else if (customSubject !== undefined || customBody !== undefined) {
    tpl = {
      ...tpl,
      subject: customSubject ?? tpl.subject,
      body: customBody ?? tpl.body
    };
  }

  let registration = null;
  if (registrationId) {
    registration = getRegistration(registrationId);
  }
  if (!registration) {
    registration = {
      id: 999,
      seq_id: 1042,
      form_id: 1,
      first_name: 'Jan',
      last_name: 'Novák (TEST)',
      email: to,
      phone: '+420 777 123 456',
      city: 'Brno',
      ticket_type: 'Standard',
      diet: 'Standard',
      created_at: nowLocal()
    };
  }

  try {
    const cfg = getEmailConfig();
    const compiled = await compileEmail({
      template: tpl,
      registration,
      config: cfg,
      allowedColumns: req.perms?.columns || []
    });

    const sendRes = await sendEmail({
      to,
      subject: `[TEST] ${compiled.subject}`,
      html: compiled.html,
      text: compiled.text,
      config: cfg
    });

    audit({
      actor: actorOf(req.user),
      action: 'email_test',
      note: sendRes.simulated
        ? `[Simulace] Testovací e-mail pro ${to} jen simulován – nic neodesláno`
        : `Testovací e-mail odeslán na ${to}`
    });

    res.json({
      ok: true,
      messageId: sendRes.messageId,
      simulated: sendRes.simulated,
      to
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ověření spojení se SMTP serverem nebo s relayi (i neuložené údaje z formuláře); nic neodesílá.
emailRouter.post('/email/verify-smtp', requireEmailPerm, async (req, res) => {
  if (!req.perms?.superadmin) return res.status(403).json({ error: 'Pouze superadmin smí ověřovat spojení.' });
  try {
    const { smtpHost, smtpPort, smtpUser, smtpPass, simulationMode, sendMethod } = req.body || {};
    const cfg = getEmailConfig({
      ...(typeof smtpHost === 'string' ? { smtpHost: smtpHost.trim() } : {}),
      ...(smtpPort !== undefined ? { smtpPort: Number(smtpPort) } : {}),
      ...(typeof smtpUser === 'string' ? { smtpUser } : {}),
      ...(isTypedSecret(smtpPass) ? { smtpPass } : {}),
      ...(simulationMode !== undefined ? { simulationMode: Boolean(simulationMode) } : {}),
      ...(sendMethod === 'relay' || sendMethod === 'smtp' ? { sendMethod } : {})
    });
    // Uložené heslo smí jen na uložený server.
    if (!isEmailSimulated(cfg) && sendMethodOf(cfg) === 'smtp'
      && !isTypedSecret(smtpPass) && smtpHostOf(cfg) !== smtpHostOf(getEmailConfig())) {
      return res.status(400).json({ ok: false, error: 'Pro jiný SMTP server zadejte heslo znovu.' });
    }
    res.json(await verifySmtp(cfg));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Ověření Apps Script relaye jedné schránky (i neuložené URL / heslo z formuláře); nic neodesílá.
emailRouter.post('/email/verify-relay', requireEmailPerm, async (req, res) => {
  if (!req.perms?.superadmin) return res.status(403).json({ error: 'Pouze superadmin smí ověřovat Apps Script.' });
  const channel = String(req.body?.channel || '');
  if (!MAIL_CHANNELS.includes(channel)) return res.status(400).json({ error: 'Neznámá schránka.' });
  const cfg = getEmailConfig();
  const merged = mergeRelaySettings(cfg.relays, { [channel]: { url: req.body?.url, secret: req.body?.secret } });
  const relay = ownRelay({ ...cfg, relays: merged }, channel);
  if (!relay) return res.status(400).json({ ok: false, error: 'Vyplňte URL i heslo relaye.' });
  if (!APPS_SCRIPT_URL.test(relay.url)) {
    return res.status(400).json({ ok: false, error: 'URL musí být webová aplikace Apps Script (https://script.google.com/…).' });
  }
  if (!isTypedSecret(req.body?.secret) && relay.url !== ownRelay(cfg, channel)?.url) {
    return res.status(400).json({ ok: false, error: 'Pro jinou URL zadejte heslo relaye znovu.' });
  }
  try {
    res.json(await verifyRelay(relay));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Hromadné rozeslání vybraným příjemcům
emailRouter.post('/email/send-bulk', requireEmailPerm, async (req, res) => {
  if (!req.perms?.superadmin && !req.perms?.columns.includes('email')) {
    return res.status(403).json({ error: 'Nemáte oprávnění k prohlížení a používání e-mailových adres.' });
  }

  const { recipientIds, templateId, templateKey, customSubject, customBody, skipAlreadySent, expectedCount, expectedSimulated } = req.body || {};
  if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
    return res.status(400).json({ error: 'Nebyli vybráni žádní příjemci.' });
  }
  if (!recipientIds.every((id) => ['number', 'string'].includes(typeof id) && Number.isInteger(Number(id)) && Number(id) > 0)) {
    return res.status(400).json({ error: 'Neplatný seznam příjemců.' });
  }

  const recipients = [];
  for (const id of new Set(recipientIds.map(Number))) {
    const r = getRegistration(id);
    if (r && r.email && r.email.trim()) {
      recipients.push(r);
    }
  }

  if (recipients.length === 0) {
    return res.status(400).json({ error: 'Žádný z vybraných účastníků nemá platnou e-mailovou adresu.' });
  }

  let template = null;
  if (templateId || templateKey) {
    template = getEmailTemplate(templateId || templateKey);
  }

  try {
    const result = await sendBulkEmails({
      recipients,
      template,
      customSubject,
      customBody,
      actor: actorOf(req.user),
      skipAlreadySent: Boolean(skipAlreadySent),
      allowedColumns: req.perms?.columns || [],
      expectedCount,
      expectedSimulated,
      canSeeSubjects: canSeeAllRegistrationColumns(req.perms)
    });

    res.json({
      ok: true,
      ...result
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code, count: err.count, simulated: isEmailSimulated(getEmailConfig()) });
  }
});

// Historie rozeslaných e-mailů a kampaní
emailRouter.get('/email/history', requireEmailPerm, (req, res) => {
  res.json({
    ok: true,
    campaigns: listEmailCampaigns().map((c) => sanitizeCampaign(c, req.perms)),
    sentMap: sanitizeSentMap(getSentRegistrationMap(), req.perms),
  });
});

emailRouter.post('/email/history/clear-simulated', requireEmailPerm, (req, res) => {
  const deletedCount = clearSimulatedEmailCampaigns(actorOf(req.user));
  res.json({ ok: true, deletedCount });
});

emailRouter.get('/email/history/:id', requireEmailPerm, (req, res) => {
  const detail = getEmailCampaignDetail(Number(req.params.id));
  if (!detail) return res.status(404).json({ error: 'E-mailová kampaň nenalezena.' });
  res.json({ ok: true, ...sanitizeCampaignDetail(detail, req.perms) });
});

emailRouter.delete('/email/history/:id', requireEmailPerm, (req, res) => {
  const ok = deleteEmailCampaign(Number(req.params.id), actorOf(req.user));
  if (!ok) return res.status(404).json({ error: 'E-mailová kampaň nenalezena.' });
  res.json({ ok: true });
});
