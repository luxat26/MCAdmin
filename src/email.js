import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import {
  getEmailConfig,
  getEmailTemplate,
  getRegistration,
  audit
} from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { recordEmailCampaign, getAlreadySentRegistrationIds } from './db/repos/email-history.repo.js';
import { interpolateTemplate } from './domain/template-vars.js';
import { parsePriceNumber } from './domain/payment-status.js';
import { formatCzDate } from './domain/payment-matching.js';
import { getPaidTotal, getLastStatementDate } from './db/repos/payments.repo.js';
import { getWorkshopTemplateVars } from './services/catalog-options.service.js';
import { nowLocal } from './validate.js';
import { pingRelay, createRelayTransport } from './services/email-relay.js';
import { MAIL_CHANNELS, ownRelay, resolveRelay, sendMethodOf, isSendingConfigured } from './domain/mail-channels.js';
import { isRealEmailAllowed } from './config.js';

/**
 * Převede české číslo účtu (např. 123456789/0100 nebo 19-123456789/0100) na validní IBAN.
 * Pokud je již zadán IBAN, vrátí jej očištěný.
 */
export function accountToIban(accountStr) {
  if (!accountStr || typeof accountStr !== 'string') return '';
  const clean = accountStr.trim().replace(/\s+/g, '').toUpperCase();
  if (clean.startsWith('CZ') && clean.length === 24) return clean;

  const match = clean.match(/^(?:(\d{1,6})-)?(\d{1,10})\/(\d{4})$/);
  if (!match) return clean;

  const prefix = (match[1] || '').padStart(6, '0');
  const number = match[2].padStart(10, '0');
  const bankCode = match[3];

  // Výpočet kontrolních číslic ISO 7064 mod 97-10 pro ČR (CZ = 12 35)
  const bban = `${bankCode}${prefix}${number}`;
  const numericStr = `${bban}123500`;
  const checksum = 98n - (BigInt(numericStr) % 97n);
  const checkDigits = String(checksum).padStart(2, '0');

  return `CZ${checkDigits}${bban}`;
}

/**
 * Vygeneruje platební řetězec standardu SPAYD (Short Payment Descriptor).
 */
export function generateSpaydString({ account, amount, vs, message = 'MC-2026' }) {
  const iban = accountToIban(account);
  const amt = Number(amount) || 0;
  // Očištění zprávy na ASCII
  const cleanMsg = String(message || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .slice(0, 60);

  let spayd = `SPD*1.0*ACC:${iban}*AM:${amt.toFixed(2)}*CC:CZK`;
  if (vs) spayd += `*X-VS:${vs}`;
  if (cleanMsg) spayd += `*MSG:${cleanMsg}`;
  spayd += '*';

  return spayd;
}

/**
 * Vygeneruje Data URL (PNG base64) QR kódu ze SPAYD řetězce.
 */
export async function generateQrCodeDataUrl(spaydString) {
  try {
    return await QRCode.toDataURL(spaydString, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 220,
      color: {
        dark: '#000000',
        light: '#ffffff'
      }
    });
  } catch (err) {
    console.error('Chyba při generování QR kódu:', err);
    return null;
  }
}

/**
 * Určí částku k úhradě pro konkrétní přihlášku podle total_price (je-li povolena) nebo typu vstupenky a ceníku.
 */
function getPaymentAmount(registration, cfg = null, canSeeTotalPrice = true) {
  if (canSeeTotalPrice) {
    const explicit = parsePriceNumber(registration?.total_price);
    if (explicit !== null && explicit >= 0) {
      return explicit;
    }
  }
  const config = cfg || getEmailConfig();
  const ticket = String(registration?.ticket_type || '').trim();
  if (ticket && config.ticketPricing && config.ticketPricing[ticket] !== undefined) {
    return Number(config.ticketPricing[ticket]);
  }
  return Number(config.defaultAmount || 800);
}

/**
 * Vygeneruje variabilní symbol pro účastníka (např. 2026 + seq_id).
 */
function getVariableSymbol(registration) {
  const created = String(registration?.created_at || '').match(/^(\d{4})-\d{2}-\d{2}/);
  const year = created ? Number(created[1]) : new Date().getFullYear();
  const seq = Number(registration?.seq_id || registration?.id || 1);
  return `${year}${String(seq).padStart(3, '0')}`;
}

const QR_TEXT = '[Platební QR kód]';

/**
 * Zkompiluje šablonu e-mailu dosazením všech proměnných pro daného účastníka.
 */
export async function compileEmail({ template, registration, config = null, allowedColumns = null }) {
  const cfg = config || getEmailConfig();
  const reg = registration || {};

  const canSeeTotalPrice = allowedColumns === null || (Array.isArray(allowedColumns) && allowedColumns.includes('total_price'));
  const amount = getPaymentAmount(reg, cfg, canSeeTotalPrice);
  const vs = getVariableSymbol(reg);
  const paid = canSeeTotalPrice && reg.id ? getPaidTotal(reg.id) : 0;
  const amountDue = canSeeTotalPrice ? Math.max(0, amount - paid) : amount;
  const qrAmount = amountDue;
  const account = cfg.bankAccount || '123456789/0100';

  const spayd = qrAmount > 0
    ? generateSpaydString({
        account,
        amount: qrAmount,
        vs,
        message: `${reg.first_name || ''} ${reg.last_name || ''} - MC`.trim()
      })
    : '';

  const qrDataUrl = qrAmount > 0 ? await generateQrCodeDataUrl(spayd) : null;
  const canSeeTicket = allowedColumns === null || (Array.isArray(allowedColumns) && allowedColumns.includes('ticket_type'));

  const extraVars = {
    id: String(reg.id || ''),
    seq_id: String(reg.seq_id || reg.id || ''),
    amount: String(amount),
    variable_symbol: vs,
    ...(canSeeTotalPrice ? {
      paid_amount: String(paid),
      amount_due: String(amountDue),
      overpayment: String(Math.max(0, paid - amount)),
      payments_as_of: formatCzDate(getLastStatementDate()) || 'dnešku',
    } : {}),
    account_number: account,
    bank_account: account,
    event_name: 'MC 2026',
    qr_code: qrDataUrl ? QR_TEXT : '',
    ...(canSeeTicket ? { ticket_type: reg.ticket_type || 'Standard' } : {}),
    ...getWorkshopTemplateVars(reg, allowedColumns),
  };

  const replaceTags = (text, encode) => interpolateTemplate(text, reg, { allowedColumns, extraVars, encode });
  const templateBody = String(template.body ?? '');

  const subject = replaceTags(template.subject).replace(/[\r\n]+/g, ' ');
  const plainText = replaceTags(templateBody.replace(/<img[^>]*>/gi, QR_TEXT));
  const qrImg = `<img src="${qrDataUrl}" alt="Platební QR kód" style="max-width: 200px; height: auto; border: 1px solid #ccc; display: block; margin: 12px 0;" />`;
  const bodyHtml = renderBodyHtml(templateBody, replaceTags, (val, key) => (key === 'qr_code' && qrDataUrl ? qrImg : escapeHtml(val)));

  // Responzivní HTML e-mail s retro nádechem a maximální doručitelností
  const htmlBody = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f4f4; color: #222222; line-height: 1.6;">
  <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #d0d0d0; border-radius: 4px; overflow: hidden; box-shadow: 0 2px 5px rgba(0,0,0,0.05);">
    <div style="background-color: #000080; color: #ffffff; padding: 16px 20px;">
      <h2 style="margin: 0; font-size: 18px; font-weight: bold; letter-spacing: 0.5px;">MC 2026 – Informační systém</h2>
    </div>
    <div style="padding: 24px 20px;">
      <div style="font-size: 15px; white-space: pre-wrap; line-height: 1.6;">${bodyHtml}</div>
    </div>
    <div style="background-color: #f0f0f0; border-top: 1px solid #e0e0e0; padding: 12px 20px; font-size: 11px; color: #666666; text-align: center;">
      Tento e-mail byl vygenerován systémem MC 2026 pro účastníka ${escapeHtml(reg.email || '')}.<br>
      V případě dotazů odpovězte na tento e-mail nebo kontaktujte pořadatele na ${escapeHtml(cfg.senderEmail || '')}.
    </div>
  </div>
</body>
</html>
  `.trim();

  return {
    subject,
    text: plainText,
    html: htmlBody,
    qrDataUrl,
    qrCodeDataUrl: qrDataUrl,
    spayd,
    amount,
    vs
  };
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Hodnota uvnitř tagu: mezery a `=` jako entity, aby ani bez uvozovek nepřidala další atribut. */
const escapeHtmlAttr = (str) => escapeHtml(str).replace(/[\s=]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Text šablony → HTML: zůstává jen <img> napsaný v šabloně (bez obsluhy událostí), hodnoty jsou vždy escapované. */
function renderBodyHtml(templateBody, replaceTags, encodeValue) {
  return templateBody.split(/(<img[^>]*>)/i).map((part, i) => {
    if (i % 2) {
      const img = replaceTags(part, escapeHtmlAttr);
      if (!/[\s"'/]on\w+\s*=/i.test(img)) return img;
    }
    return replaceTags(escapeHtml(part), encodeValue);
  }).join('');
}

/**
 * Pošle se jen simulace? (režim simulace, mimo Railway, nebo zvolený způsob odesílání není nastaven)
 * @param {object} cfg
 */
export function isEmailSimulated(cfg) {
  return Boolean(cfg.simulationMode || !isRealEmailAllowed() || !isSendingConfigured(cfg));
}

/**
 * Vytvoří nodemailer transporter nebo simulační mock.
 * @param {object|null} [config]
 * @param {'team'|'forms'|'lecturers'} [channel='team'] schránka: Komunikace, Účastníci (formuláře), Lektoři (formuláře)
 */
export function createTransporter(config = null, channel = 'team') {
  const cfg = config || getEmailConfig();

  if (isEmailSimulated(cfg)) {
    return {
      isSimulation: true,
      sendMail: async (mailOptions) => {
        const msgId = `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        console.log(`[EMAIL SIMULATION] Odesílám e-mail na: ${mailOptions.to} | Předmět: ${mailOptions.subject}`);
        return {
          messageId: msgId,
          simulated: true,
          accepted: [mailOptions.to],
          rejected: []
        };
      },
      verify: async () => true
    };
  }

  if (sendMethodOf(cfg) === 'relay') {
    const relay = resolveRelay(cfg, channel);
    if (!relay) throw new Error('Pro tuto schránku není nastaven Apps Script relay (Pošta → Nastavení).');
    return createRelayTransport(relay, relay.fromName || 'MC 2026');
  }

  const transport = buildSmtpTransport(cfg);

  return {
    isSimulation: false,
    sendMail: (opts) => transport.sendMail(opts),
    verify: () => transport.verify()
  };
}

/**
 * Sestaví nodemailer SMTP transport s ověřením TLS certifikátu serveru (výchozí chování nodemaileru).
 * @param {object} cfg
 */
export function buildSmtpTransport(cfg) {
  const port = Number(cfg.smtpPort) || 465;
  return nodemailer.createTransport({
    host: cfg.smtpHost || 'smtp.gmail.com',
    port,
    secure: port === 465 || !!cfg.smtpSecure,
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPass
    }
  });
}

/**
 * Ověří spojení zvoleného způsobu odesílání (nic neodesílá). Apps Script: ověří vlastní relay
 * každé schránky zvlášť (chyba jedné neshodí ostatní). SMTP: přihlášení k serveru.
 */
export async function verifySmtp(config = null) {
  const cfg = config || getEmailConfig();
  const method = sendMethodOf(cfg);

  if (isEmailSimulated(cfg)) {
    return { ok: true, simulated: true, method, host: cfg.smtpHost || 'smtp.gmail.com', user: cfg.smtpUser || '(neuveden)' };
  }

  if (method === 'relay') {
    const channels = {};
    for (const ch of MAIL_CHANNELS) {
      const relay = ownRelay(cfg, ch);
      if (!relay) { channels[ch] = null; continue; }
      try {
        channels[ch] = await pingRelay(relay);
      } catch (err) {
        channels[ch] = { error: err.message };
      }
    }
    return { ok: true, simulated: false, method, host: 'Google Apps Script', channels };
  }

  const transport = buildSmtpTransport(cfg);

  await transport.verify();
  return {
    ok: true,
    simulated: false,
    method,
    host: cfg.smtpHost || 'smtp.gmail.com',
    user: cfg.smtpUser
  };
}

/**
 * Ověří jeden relay (např. neuložené údaje z formuláře) a vrátí jeho účet a kvótu.
 * @param {{ url: string, secret: string }} relay
 */
export async function verifyRelay(relay) {
  if (!isRealEmailAllowed()) return { ok: true, simulated: true };
  return { ok: true, simulated: false, ...(await pingRelay(relay)) };
}

/** Odesílatel jako objekt – jméno s uvozovkami nebo `<` tak v hlavičce From nezmění adresu. */
export const senderOf = (cfg) => ({ name: cfg.senderName || 'MC 2026', address: cfg.senderEmail || cfg.smtpUser || 'mc2026@gmail.com' });

/**
 * Odešle jeden e-mail ze schránky `channel`. Apps Script: posílá z účtu relaye schránky
 * a odpovědi směruje podle nastavení schránky. SMTP: jeden účet, e-maily z formulářů
 * mají odpovědi na „E-mail odesílatele“.
 */
export async function sendEmail({ to, subject, html, text, config = null, channel = 'team' }) {
  const cfg = config || getEmailConfig();
  const transporter = createTransporter(cfg, channel);

  const from = senderOf(cfg);

  const mailOptions = {
    from,
    to,
    subject,
    text,
    html,
    ...(channel === 'forms' || channel === 'lecturers' ? { replyTo: from.address } : {})
  };

  const result = await transporter.sendMail(mailOptions);
  return {
    ok: true,
    messageId: result.messageId,
    simulated: !!result.simulated
  };
}

/**
 * Automatické odeslání potvrzovacího e-mailu po registraci na webu.
 */
export async function sendAutoConfirmEmail(registration) {
  try {
    const cfg = getEmailConfig();
    if (!cfg.autoConfirmEnabled) return null;
    if (!registration || !registration.email) return null;

    const tpl = getEmailTemplate('registration_confirm');
    if (!tpl) return null;

    const compiled = await compileEmail({
      template: tpl,
      registration,
      config: cfg
    });

    const res = await sendEmail({
      to: registration.email,
      subject: compiled.subject,
      html: compiled.html,
      text: compiled.text,
      config: cfg,
      channel: 'forms'
    });

    recordEmailCampaign({
      kind: 'autoconfirm',
      templateKey: tpl.key || 'registration_confirm',
      templateName: tpl.name || 'Potvrzení registrace + QR platba',
      subject: compiled.subject,
      body: compiled.text,
      actor: 'Systém (Auto-e-mail)',
      simulated: !!res.simulated,
      items: [
        {
          registrationId: registration.id,
          recipientEmail: registration.email,
          recipientName: `${registration.first_name || ''} ${registration.last_name || ''}`.trim(),
          subject: compiled.subject,
          body: compiled.text,
          templateKey: tpl.key || 'registration_confirm',
          status: 'sent',
          simulated: !!res.simulated,
        }
      ],
    });

    audit({
      actor: 'Systém (Auto-e-mail)',
      action: 'email_autoconfirm',
      registrationId: registration.id,
      note: res.simulated
        ? `[Simulace] Potvrzovací e-mail pro ${registration.email} jen simulován – nic neodesláno (VS: ${compiled.vs}, ${compiled.amount} Kč)`
        : `Potvrzovací e-mail odeslán na ${registration.email} (VS: ${compiled.vs}, ${compiled.amount} Kč)`
    });

    return res;
  } catch (err) {
    console.error('Chyba při odesílání automatického potvrzení registrace:', err);
    insertServiceLog({
      level: 'error',
      source: 'email',
      message: `Chyba automatického potvrzovacího e-mailu pro ${registration?.email || 'neznámý e-mail'}: ${err.message}`,
      details: err.stack || String(err)
    });
    return null;
  }
}

/**
 * Hromadné odeslání e-mailů vybraným účastníkům s throttlingem (dávkováním).
 */
export async function sendBulkEmails({
  recipients,
  template,
  customSubject,
  customBody,
  actor = 'admin',
  skipAlreadySent = false,
  allowedColumns = null
}) {
  const cfg = getEmailConfig();
  const baseTpl = template
    ? {
        ...template,
        subject: customSubject !== undefined && customSubject !== '' ? customSubject : template.subject,
        body: customBody !== undefined && customBody !== '' ? customBody : template.body,
      }
    : {
        key: '',
        name: 'Vlastní zpráva',
        subject: customSubject || 'Zpráva z MC 2026',
        body: customBody || '',
      };

  let targetRecipients = recipients;
  let skipped = 0;
  if (skipAlreadySent) {
    const alreadySentSet = getAlreadySentRegistrationIds({
      templateKey: baseTpl.key || '',
      subject: baseTpl.subject || '',
    });
    const filtered = recipients.filter((r) => !r.id || !alreadySentSet.has(Number(r.id)));
    skipped = recipients.length - filtered.length;
    targetRecipients = filtered;
  }

  const results = {
    total: targetRecipients.length,
    sent: 0,
    failed: 0,
    skipped,
    simulated: !!cfg.simulationMode,
    campaignId: null,
    errors: []
  };

  const logItems = [];

  for (let i = 0; i < targetRecipients.length; i++) {
    const rec = targetRecipients[i];
    const recName = `${rec.first_name || ''} ${rec.last_name || ''}`.trim();
    if (!rec.email) {
      results.failed++;
      logItems.push({
        registrationId: rec.id || null,
        recipientEmail: '',
        recipientName: recName,
        subject: baseTpl.subject,
        body: '',
        templateKey: baseTpl.key || '',
        status: 'failed',
        error: 'Chybějící e-mailová adresa',
        simulated: !!cfg.simulationMode,
      });
      continue;
    }

    try {
      const compiled = await compileEmail({
        template: { ...baseTpl },
        registration: rec,
        config: cfg,
        allowedColumns
      });

      const sendRes = await sendEmail({
        to: rec.email,
        subject: compiled.subject,
        html: compiled.html,
        text: compiled.text,
        config: cfg
      });

      results.sent++;
      logItems.push({
        registrationId: rec.id || null,
        recipientEmail: rec.email,
        recipientName: recName,
        subject: compiled.subject,
        body: compiled.text,
        templateKey: baseTpl.key || '',
        status: 'sent',
        simulated: !!sendRes.simulated,
      });

      // Throttling: malá pauza mezi odesláním jednotlivých e-mailů pro dodržení limitů (pouze při reálném SMTP)
      if (!cfg.simulationMode && i < targetRecipients.length - 1) {
        await new Promise((r) => setTimeout(r, 150));
      }
    } catch (err) {
      results.failed++;
      results.errors.push({ email: rec.email, error: err.message });
      logItems.push({
        registrationId: rec.id || null,
        recipientEmail: rec.email,
        recipientName: recName,
        subject: baseTpl.subject,
        body: '',
        templateKey: baseTpl.key || '',
        status: 'failed',
        error: err.message,
        simulated: !!cfg.simulationMode,
      });
      console.warn(`[Bulk email] Chyba při odesílání na ${rec.email}:`, err.message);
      insertServiceLog({
        level: 'error',
        source: 'email',
        actor,
        message: `Hromadný e-mail selhal pro ${rec.email}: ${err.message}`,
        details: err.stack || String(err)
      });
    }
  }

  if (logItems.length > 0) {
    const camp = recordEmailCampaign({
      kind: 'bulk',
      templateKey: baseTpl.key || '',
      templateName: baseTpl.name || '',
      subject: baseTpl.subject || '',
      body: baseTpl.body || '',
      actor,
      simulated: !!cfg.simulationMode,
      items: logItems,
    });
    results.campaignId = camp.campaignId;
  }

  audit({
    actor,
    action: 'email_bulk',
    note: `${results.simulated
      ? `[Simulace] Hromadný e-mail: nic neodesláno, simulováno ${results.sent} z ${results.total} příjemců`
      : `Hromadný e-mail: úspěšně odesláno ${results.sent} z ${results.total} příjemců`}${skipped ? ` (vynecháno duplicit: ${skipped})` : ''}`
  });

  return results;
}
