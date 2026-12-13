// =============================================================================
//  Layer 2 Service: CZ/EN potvrzovací a Magic-Link e-maily pro lektorský portál
//  (issue #142, #297, ADR-003, ADR-004). Texty z upravitelných šablon (E-mail → Šablony),
//  každé odeslání v historii Pošty. Nikdy neukládá raw token do logů ani DB.
// =============================================================================

import { config } from '../config.js';
import { sendEmail } from '../email.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';
import { findEmailTemplate } from '../db/repos/email-templates.repo.js';
import { recordEmailCampaign } from '../db/repos/email-history.repo.js';
import { findLecturerPortalSchema } from '../db/repos/lecturer-portal-schema.repo.js';
import { fillReminderText } from '../domain/lecturer-reminder.js';
import { buildDefaultLecturerPortalSchema } from '../domain/lecturer-portal-schema.js';
import {
  EDIT_URL_PLACEHOLDER, LECTURER_AUTO_CAMPAIGN_KIND, buildLecturerSummaryEntries,
  defaultLecturerAutoTemplate, lecturerAutoTemplateKey, tidyFilledText,
} from '../domain/lecturer-email-templates.js';

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Název akce v e-mailech; route dosadí název aktuálního ročníku (např. „Mission Camp 2027“).
const DEFAULT_EVENT_NAME = 'Mission Camp';

const redactTokenInText = (input) => String(input ?? '').replace(/token=[^&\s]+/gi, 'token=[REDACTED]');

function wrapEmailLayout({ title, headerText, bodyHtml, footerText }) {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<title>${escapeHtml(title)}</title></head>`,
    '<body style="margin:0;padding:20px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;background:#f4f4f4;color:#222;line-height:1.6;">',
    '<div style="max-width:640px;margin:0 auto;background:#fff;border:1px solid #d0d0d0;border-radius:4px;overflow:hidden;">',
    `<div style="background:#000080;color:#fff;padding:16px 20px;"><h2 style="margin:0;font-size:18px;font-weight:bold;">${escapeHtml(headerText)}</h2></div>`,
    `<div style="padding:24px 20px;font-size:14px;">${bodyHtml}</div>`,
    `<div style="background:#f0f0f0;border-top:1px solid #e0e0e0;padding:12px 20px;font-size:11px;color:#666;text-align:center;">${escapeHtml(footerText)}</div>`,
    '</div></body></html>',
  ].join('');
}

function renderFieldRows(entries) {
  return entries
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([label, value]) => ({
      text: `- ${label}: ${String(value).trim()}`,
      html: `<tr><td style="padding:4px 10px 4px 0;font-weight:600;vertical-align:top;color:#333;white-space:nowrap;">${escapeHtml(label)}:</td><td style="padding:4px 0;vertical-align:top;white-space:pre-wrap;">${escapeHtml(String(value).trim())}</td></tr>`,
    }));
}

/** Box s tlačítkem; dlouhou adresu s tokenem nevypisuje, náhradní odkaz má krátký text. */
function renderCtaBox(editUrl, ctaLabel, introText = '', isEn = false) {
  const intro = introText ? `<p style="margin:0 0 12px 0;">${escapeHtml(introText)}</p>` : '';
  return `<div style="margin:20px 0;padding:16px;background:#f0f4ff;border:1px solid #b8c8f0;border-radius:4px;">${intro}`
    + `<p style="margin:0 0 12px 0;"><a href="${escapeHtml(editUrl)}" style="display:inline-block;background:#000080;color:#fff;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:3px;">${escapeHtml(ctaLabel)}</a></p>`
    + `<p style="margin:0;font-size:12px;color:#444;">${isEn ? 'If the button does not work, ' : 'Pokud tlačítko nefunguje, '}<a href="${escapeHtml(editUrl)}" style="color:#000080;">${isEn ? 'click here' : 'klikněte sem'}</a>.</p></div>`;
}

const STANDALONE_URL_RE = /^https?:\/\/\S+$/;
const SUMMARY_MARKER = '[[__lecturer_summary__]]';

/**
 * Text šablony → HTML: odstavce podle prázdných řádků, odkaz na samostatném řádku jako tlačítko,
 * odkaz uprostřed věty jako klikací text, řádek `{{summary}}` jako HTML rekapitulace.
 */
function renderTemplateBody(text, { buttonLabel, isEn, summaryHtml = '' }) {
  return text.split(/\n{2,}/).map((para) => {
    const blocks = [];
    let lines = [];
    const flush = () => {
      if (lines.length) blocks.push(`<p style="margin:0 0 12px 0;">${lines.join('<br>')}</p>`);
      lines = [];
    };
    for (const line of para.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === SUMMARY_MARKER) {
        flush();
        blocks.push(summaryHtml);
      } else if (STANDALONE_URL_RE.test(trimmed)) {
        flush();
        blocks.push(renderCtaBox(trimmed, buttonLabel(trimmed), '', isEn));
      } else {
        lines.push(escapeHtml(line.replace(SUMMARY_MARKER, ''))
          .replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#000080;font-weight:bold;">${u}</a>`));
      }
    }
    flush();
    return blocks.join('');
  }).join('');
}

/** Šablona z DB (upravená v E-mail → Šablony), jinak výchozí text. */
function loadAutoTemplate(kind, lang) {
  const key = lecturerAutoTemplateKey(kind, lang);
  const row = findEmailTemplate(key);
  return row?.body?.trim() && row?.subject?.trim() ? row : defaultLecturerAutoTemplate(key);
}

/** Rekapitulace profilu a workshopů podle viditelných polí portálu ve Studiu. */
function buildSummary({ schema, lecturer, workshops, isEn }) {
  const lang = isEn ? 'en' : 'cs';
  const lecturerRows = renderFieldRows(buildLecturerSummaryEntries(schema, 'lecturer', lecturer, { lang }));
  const wsBlocks = workshops.map((w, idx) => {
    const data = w?.data ?? w ?? {};
    const archived = Boolean(w?.archived);
    const badge = archived ? (isEn ? ' [CANCELLED / ARCHIVED]' : ' [ZRUŠENO / ARCHIVOVÁNO]') : '';
    const title = `${idx + 1}. ${data.name || 'Workshop'}${badge}`;
    return { title, archived, rows: renderFieldRows(buildLecturerSummaryEntries(schema, 'workshop', data, { lang, skipKeys: ['name'] })) };
  });
  const lecturerTitle = isEn ? 'Lecturer Profile' : 'Profil lektora';
  const wsTitle = isEn ? 'Workshops' : 'Workshopy';

  const text = [
    `=== ${lecturerTitle} ===`, ...lecturerRows.map((r) => r.text), '',
    `=== ${wsTitle} ===`, ...wsBlocks.flatMap((wb) => [wb.title, ...wb.rows.map((r) => r.text), '']),
  ].join('\n').trim();

  const h3 = (t) => `<h3 style="margin:18px 0 8px 0;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:4px;">${escapeHtml(t)}</h3>`;
  const wsHtml = wsBlocks.map((wb) => (
    `<div style="margin:12px 0;padding:12px;border:1px solid ${wb.archived ? '#d98c8c' : '#e0e0e0'};background:${wb.archived ? '#fff5f5' : '#fafafa'};border-radius:3px;">`
    + `<div style="font-weight:bold;font-size:14px;margin-bottom:6px;">${escapeHtml(wb.title)}</div>`
    + `<table style="width:100%;border-collapse:collapse;font-size:13px;">${wb.rows.map((r) => r.html).join('')}</table></div>`
  )).join('');
  const html = `${h3(lecturerTitle)}<table style="width:100%;border-collapse:collapse;font-size:13px;">${lecturerRows.map((r) => r.html).join('')}</table>${h3(wsTitle)}${wsHtml}`;
  return { text, html };
}

/** Sestaví automatický e-mail lektorovi ze šablony (předmět, text, HTML). */
function buildAutoEmail({ kind, lang, name, editUrl, eventName, buttonText, summary = null }) {
  const isEn = lang === 'en';
  const template = loadAutoTemplate(kind, lang);
  // Jméno zadává lektor: bez zalomení řádků, aby z odkazu ve jméně nevzniklo tlačítko.
  const vars = { name: String(name ?? '').replace(/\s+/g, ' ').trim(), event_name: eventName, edit_url: editUrl, summary: SUMMARY_MARKER };
  const subject = tidyFilledText(fillReminderText(template.subject, vars)).trim();
  const filled = tidyFilledText(fillReminderText(template.body, vars)).trim();
  const text = filled.split(SUMMARY_MARKER).join(summary?.text ?? '').trim();
  const bodyHtml = renderTemplateBody(filled, {
    isEn, summaryHtml: summary?.html ?? '',
    buttonLabel: (url) => (url === editUrl ? buttonText : (isEn ? 'Open link' : 'Otevřít odkaz')),
  });
  const html = wrapEmailLayout({
    title: subject,
    headerText: isEn ? `${eventName} – Lecturer Portal` : `${eventName} – Lektorský portál`,
    bodyHtml,
    footerText: isEn
      ? `This email was generated automatically by ${eventName} Lecturer Portal.`
      : `Tento e-mail byl automaticky vygenerován systémem ${eventName} – Lektorský portál.`,
  });
  return { subject, text, html, templateKey: template.key, templateName: template.name };
}

/** Zápis do historie Pošty; osobní odkaz s tokenem nahradí zástupným textem. */
function recordAutoEmail({ email, name, compiled, editUrl, status, error = '', simulated }) {
  const redact = (s) => redactTokenInText(editUrl ? String(s ?? '').split(editUrl).join(EDIT_URL_PLACEHOLDER) : s);
  try {
    recordEmailCampaign({
      kind: LECTURER_AUTO_CAMPAIGN_KIND,
      templateKey: compiled.templateKey,
      templateName: compiled.templateName,
      subject: redact(compiled.subject),
      body: redact(compiled.text),
      actor: 'Systém (Lektorský portál)',
      simulated,
      items: [{
        recipientEmail: email, recipientName: String(name ?? '').trim(), subject: redact(compiled.subject), body: redact(compiled.text),
        templateKey: compiled.templateKey, status, error: redact(error), simulated,
      }],
    });
  } catch (err) {
    insertServiceLog({ level: 'error', source: 'email', message: `Zápis e-mailu lektora do historie selhal pro ${email}: ${err?.message || err}` });
  }
}

async function sendAutoEmail({ email, name, compiled, editUrl, errorPrefix }) {
  const { subject, html, text } = compiled;
  try {
    const res = await sendEmail({ to: email, subject, html, text, channel: 'lecturers' });
    recordAutoEmail({ email, name, compiled, editUrl, status: 'sent', simulated: !!res?.simulated });
    return res;
  } catch (err) {
    insertServiceLog({
      level: 'error',
      source: 'email',
      message: redactTokenInText(`${errorPrefix} ${email || 'neznámý e-mail'}: ${err?.message || err}`),
      details: redactTokenInText(err?.stack || String(err)),
    });
    recordAutoEmail({ email, name, compiled, editUrl, status: 'failed', error: String(err?.message || err), simulated: false });
    throw err;
  }
}

/**
 * Sestaví trvalý editační URL odkaz pro lektorský portál výhradně z `config.baseUrl`.
 * @param {{ token: string, lang?: string, baseUrl?: string }} [options={}]
 * @returns {string}
 */
export function buildLecturerEditUrl({ token, lang = 'cs', baseUrl = config.baseUrl } = {}) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) throw new Error('Chybí přístupový token lektora.');
  const cleanBase = String(baseUrl ?? config.baseUrl ?? '').trim().replace(/\/+$/, '');
  const effectiveLang = lang === 'en' ? 'en' : 'cs';
  return `${cleanBase}/lektori?token=${encodeURIComponent(cleanToken)}${effectiveLang === 'en' ? '&lang=en' : ''}`;
}

/**
 * Sestaví dvojjazyčný (CZ/EN) potvrzovací e-mail ze šablony: `{{summary}}` = rekapitulace podle
 * schématu portálu (`schema`, jinak schéma ročníku `formId`, jinak výchozí), `{{edit_url}}` = tlačítko.
 * `isUpdate` = potvrzení úpravy přes osobní odkaz (vlastní šablona).
 * @param {{ lang?: string, lecturer?: object, workshops?: object[], editUrl?: string, eventName?: string, isUpdate?: boolean, schema?: object, formId?: number }} [options={}]
 * @returns {{ subject: string, text: string, html: string, templateKey: string, templateName: string }}
 */
export function buildLecturerConfirmationEmail({
  lang = 'cs', lecturer = {}, workshops = [], editUrl = '', eventName = DEFAULT_EVENT_NAME, isUpdate = false, schema = null, formId = null,
} = {}) {
  const isEn = lang === 'en';
  const lec = lecturer?.data ?? lecturer ?? {};
  const effectiveSchema = schema || (formId ? findLecturerPortalSchema(formId) : buildDefaultLecturerPortalSchema());
  const summary = buildSummary({ schema: effectiveSchema, lecturer: lec, workshops: Array.isArray(workshops) ? workshops : [], isEn });
  return buildAutoEmail({
    kind: isUpdate ? 'update' : 'confirm', lang, name: lec.name, editUrl, eventName, summary,
    buttonText: isEn ? 'Edit my submission' : 'Upravit moje podklady',
  });
}

/**
 * Sestaví dvojjazyčný (CZ/EN) e-mail s nově vygenerovaným odkazem pro úpravu podkladů.
 * @param {{ lang?: string, lecturerName?: string, editUrl?: string, eventName?: string }} [options={}]
 * @returns {{ subject: string, text: string, html: string, templateKey: string, templateName: string }}
 */
export function buildLecturerMagicLinkEmail({ lang = 'cs', lecturerName = '', editUrl = '', eventName = DEFAULT_EVENT_NAME } = {}) {
  return buildAutoEmail({
    kind: 'magicLink', lang, name: lecturerName, editUrl, eventName,
    buttonText: lang === 'en' ? 'Open Lecturer Portal' : 'Otevřít lektorský portál',
  });
}

/**
 * Odešle potvrzovací e-mail lektorovi a zapíše ho do historie Pošty. Při selhání zapíše
 * redigovaný log a chybu vyhodí dál.
 * @param {{ email: string, lang?: string, lecturer?: object, workshops?: object[], editUrl?: string, eventName?: string, isUpdate?: boolean, formId?: number }} [options={}]
 */
export function sendLecturerConfirmationEmail({ email, lang = 'cs', lecturer = {}, workshops = [], editUrl = '', eventName, isUpdate = false, formId = null } = {}) {
  const compiled = buildLecturerConfirmationEmail({ lang, lecturer, workshops, editUrl, eventName, isUpdate, formId });
  const name = (lecturer?.data ?? lecturer ?? {}).name;
  return sendAutoEmail({ email, name, compiled, editUrl, errorPrefix: 'Potvrzovací e-mail lektora selhal pro' });
}

/**
 * Odešle Magic-Link e-mail lektorovi a zapíše ho do historie Pošty. Při selhání zapíše
 * redigovaný log a chybu vyhodí dál.
 * @param {{ email: string, lang?: string, lecturerName?: string, editUrl?: string, eventName?: string }} [options={}]
 */
export function sendLecturerMagicLinkEmail({ email, lang = 'cs', lecturerName = '', editUrl = '', eventName } = {}) {
  const compiled = buildLecturerMagicLinkEmail({ lang, lecturerName, editUrl, eventName });
  return sendAutoEmail({ email, name: lecturerName, compiled, editUrl, errorPrefix: 'Magic-Link e-mail lektora selhal pro' });
}

/**
 * Sestaví upomínku k registraci (#280) z upravitelné šablony: dosadí proměnné, text převede
 * do HTML (escapované řádky) a obalí rozvržením lektorských e-mailů. Odkaz na samostatném
 * řádku se zobrazí jako tlačítko bez dlouhé adresy, odkaz uprostřed věty jako klikací text.
 * @param {{ template: { subject: string, body: string }, vars: Record<string, string>, lang?: string, eventName?: string }} options
 * @returns {{ subject: string, text: string, html: string }}
 */
export function buildLecturerReminderEmail({ template, vars = {}, lang = 'cs', eventName = DEFAULT_EVENT_NAME }) {
  const isEn = lang === 'en';
  const subject = fillReminderText(template.subject, vars).trim();
  const text = fillReminderText(template.body, vars).trim();
  const bodyHtml = renderTemplateBody(text, {
    isEn,
    buttonLabel: (url) => (url === vars.registration_url
      ? (isEn ? 'Fill in the registration form' : 'Vyplnit přihlášku')
      : (isEn ? 'Open link' : 'Otevřít odkaz')),
  });
  const html = wrapEmailLayout({
    title: subject,
    headerText: isEn ? `${eventName} – Lecturer Portal` : `${eventName} – Lektorský portál`,
    bodyHtml,
    footerText: isEn
      ? `This email was sent by the ${eventName} organisers.`
      : `Tento e-mail vám poslali organizátoři ${eventName}.`,
  });
  return { subject, text, html };
}
