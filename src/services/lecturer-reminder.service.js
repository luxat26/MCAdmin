// =============================================================================
//  Layer 2 Service: upomínka k registraci pro lektory „Celý MC“ (issue #280).
//  Komu: lektor ročníku se „Celý MC“, s e-mailem účtu portálu, bez přihlášky
//  ze stejného e-mailu a bez skutečně odeslané upomínky v tomto ročníku.
// =============================================================================

import { config, isRealEmailAllowed } from '../config.js';
import { audit } from '../db.js';
import { getEmailConfig, findEmailTemplate } from '../db/repos/email-templates.repo.js';
import { recordEmailCampaign } from '../db/repos/email-history.repo.js';
import { findFormById } from '../db/repos/forms.repo.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';
import {
  listEditionLecturers, listRegisteredEmails, listRemindedEmails, normalizeReminderEmail,
} from '../db/repos/lecturer-reminder.repo.js';
import { STAY_TYPE_FULL } from '../domain/lecturer-stay.js';
import { REMINDER_TEMPLATE_KEYS, reminderCampaignKind, reminderTemplateKey } from '../domain/lecturer-reminder.js';
import { sendEmail } from '../email.js';
import { buildLecturerReminderEmail } from './lecturer-email.service.js';

const SEND_DELAY_MS = 150;
let sending = false;

const toPublic = ({ rowId, name, email, lang }) => ({ rowId, name, email, lang });

/**
 * Náhled: komu upomínka odejde a kdo je přeskočen (a proč).
 * @param {number} formId
 */
export function getLecturerReminderPreview(formId) {
  const fullStay = listEditionLecturers(formId).filter((l) => l.stayType === STAY_TYPE_FULL);
  const registered = listRegisteredEmails(formId);
  const reminded = listRemindedEmails(reminderCampaignKind(formId));
  const result = { recipients: [], noEmail: [], registered: [], reminded: [] };
  for (const l of fullStay) {
    const email = normalizeReminderEmail(l.email);
    if (!email) result.noEmail.push(toPublic(l));
    else if (registered.has(email)) result.registered.push(toPublic(l));
    else if (reminded.has(email)) result.reminded.push(toPublic(l));
    else result.recipients.push(toPublic(l));
  }
  // Stejná podmínka jako v transportu (email.js): bez SMTP údajů nebo mimo Railway se jen simuluje.
  const cfg = getEmailConfig();
  const simulation = !!(cfg.simulationMode || !cfg.smtpUser || !cfg.smtpPass || !isRealEmailAllowed());
  return { formId, fullStayCount: fullStay.length, simulation, ...result };
}

/**
 * Pošle upomínku všem příjemcům z náhledu (simulace dle konfigurace Pošty) a zapíše kampaň.
 * @param {number} formId
 * @param {{ actor?: string }} [options]
 */
export async function sendLecturerReminders(formId, { actor = 'admin' } = {}) {
  if (sending) throw Object.assign(new Error('Upomínky se právě odesílají, zkuste to za chvíli.'), { status: 409 });
  sending = true;
  try {
    const { recipients } = getLecturerReminderPreview(formId);
    if (!recipients.length) return { total: 0, sent: 0, failed: 0, simulated: false, campaignId: null };

    const templates = {
      cs: findEmailTemplate(REMINDER_TEMPLATE_KEYS.cs),
      en: findEmailTemplate(REMINDER_TEMPLATE_KEYS.en),
    };
    if (!templates.cs) throw new Error('Chybí šablona „Lektoři: upomínka k registraci (CZ)“.');

    const form = findFormById(formId);
    const eventName = form?.title || 'Mission Camp';
    const registrationUrl = `${String(config.baseUrl || '').replace(/\/+$/, '')}/f/${encodeURIComponent(form?.slug || '')}`;
    const cfg = getEmailConfig();
    const items = [];
    for (const [i, r] of recipients.entries()) {
      const lang = r.lang === 'en' && templates.en ? 'en' : 'cs';
      const template = templates[lang];
      const compiled = buildLecturerReminderEmail({
        template, lang, eventName, vars: { name: r.name, event_name: eventName, registration_url: registrationUrl },
      });
      const item = {
        recipientEmail: r.email, recipientName: r.name, subject: compiled.subject, body: compiled.text,
        templateKey: reminderTemplateKey(lang), status: 'sent', simulated: !!cfg.simulationMode,
      };
      try {
        const res = await sendEmail({ to: r.email, ...compiled, config: cfg, channel: 'lecturers' });
        item.simulated = !!res.simulated;
      } catch (err) {
        item.status = 'failed';
        item.error = String(err?.message || err);
        insertServiceLog({ level: 'error', source: 'email', message: `Upomínka k registraci lektorovi selhala pro ${r.email}: ${item.error}`, details: String(err?.stack || err) });
      }
      items.push(item);
      if (!item.simulated && i < recipients.length - 1) await new Promise((ok) => setTimeout(ok, SEND_DELAY_MS));
    }

    const simulated = items.every((it) => it.simulated);
    const camp = recordEmailCampaign({
      kind: reminderCampaignKind(formId),
      templateKey: REMINDER_TEMPLATE_KEYS.cs,
      templateName: templates.cs.name,
      subject: items[0].subject,
      body: items[0].body,
      actor,
      simulated,
      items,
    });
    const failed = items.filter((it) => it.status === 'failed').length;
    const sent = items.length - failed;
    audit({
      actor,
      action: 'email_lecturer_reminder',
      note: simulated
        ? `[Simulace] Upomínka k registraci lektorům: nic neodesláno, simulováno ${sent} z ${items.length}`
        : `Upomínka k registraci lektorům: odesláno ${sent} z ${items.length}`,
    });
    return { total: items.length, sent, failed, simulated, campaignId: camp.campaignId };
  } finally {
    sending = false;
  }
}
