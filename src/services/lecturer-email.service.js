// =============================================================================
//  Layer 2 Service: CZ/EN potvrzovací a Magic-Link e-maily pro lektorský portál
//  (issue #142, ADR-003, ADR-004). Nikdy neukládá raw token do logů ani DB.
// =============================================================================

import { config } from '../config.js';
import { sendEmail } from '../email.js';
import { insertServiceLog } from '../db/repos/service-log.repo.js';
import { fillReminderText } from '../domain/lecturer-reminder.js';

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

async function sendWithRedactedLog({ email, subject, html, text, errorPrefix }) {
  try {
    return await sendEmail({ to: email, subject, html, text, channel: 'forms' });
  } catch (err) {
    insertServiceLog({
      level: 'error',
      source: 'email',
      message: redactTokenInText(`${errorPrefix} ${email || 'neznámý e-mail'}: ${err?.message || err}`),
      details: redactTokenInText(err?.stack || String(err)),
    });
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
 * Sestaví dvojjazyčný (CZ/EN) potvrzovací e-mail s rekapitulací profilu, workshopů a Magic-Linkem.
 * `isUpdate` = potvrzení úpravy přes osobní odkaz (vlastní předmět a úvod).
 * @param {{ lang?: string, lecturer?: object, workshops?: object[], editUrl?: string, isUpdate?: boolean }} [options={}]
 * @returns {{ subject: string, text: string, html: string }}
 */
export function buildLecturerConfirmationEmail({ lang = 'cs', lecturer = {}, workshops = [], editUrl = '', eventName = DEFAULT_EVENT_NAME, isUpdate = false } = {}) {
  const isEn = lang === 'en';
  const lec = lecturer?.data ?? lecturer ?? {};
  const wsList = Array.isArray(workshops) ? workshops : [];

  const lecturerFields = renderFieldRows([
    [isEn ? 'Name' : 'Jméno', lec.name],
    [isEn ? 'Length of stay' : 'Délka pobytu', lec.stay_type],
    [isEn ? 'Stay duration' : 'Doba pobytu na MC', lec.stay_duration],
    [isEn ? 'Accommodation wanted' : 'Zájem o ubytování', lec.accommodation_wanted],
    [isEn ? 'Meals wanted' : 'Zájem o stravu', lec.meals_wanted],
    [isEn ? 'Meals' : 'Vybraná jídla', lec.meals],
    [isEn ? 'Note' : 'Poznámka', lec.note],
  ]);

  const wsBlocks = wsList.map((w, idx) => {
    const data = w?.data ?? w ?? {};
    const archived = Boolean(w?.archived);
    const badge = archived ? (isEn ? ' [CANCELLED / ARCHIVED]' : ' [ZRUŠENO / ARCHIVOVÁNO]') : '';
    const title = `${idx + 1}. ${data.name || 'Workshop'}${badge}`;
    const rows = renderFieldRows([
      [isEn ? 'Category' : 'Kategorie', data.category],
      [isEn ? 'Brief description' : 'Krátká anotace', data.brief_description],
      [isEn ? 'Programme detail' : 'Podrobný program pro tým', data.programme_detail],
      [isEn ? 'Interaction rate' : 'Míra interakce', data.interaction_rate],
      [isEn ? 'Target audience' : 'Pro koho je workshop vhodný', data.target_audience],
      [isEn ? 'Desired capacity' : 'Požadovaná kapacita', data.desired_capacity],
      [isEn ? 'What to bring' : 'Co si vzít s sebou', data.what_to_bring],
      [isEn ? 'Preferred slots' : 'Preferované časy', data.preferred_slots],
      [isEn ? 'Recording consent' : 'Souhlas s nahráváním', data.recording_consent],
      [isEn ? 'Technical note' : 'Poznámka pro techniku', data.note],
      [isEn ? 'Links / videos' : 'Odkazy / videa', data.external_links],
    ]);
    return { title, archived, rows };
  });

  const lecName = String(lec.name || '').trim();
  const subjectTitle = isEn
    ? (isUpdate ? 'Lecturer Submission Updated' : 'Lecturer Submission Confirmation')
    : (isUpdate ? 'Úprava podkladů lektora' : 'Potvrzení podkladů lektora');
  const subject = `${eventName} – ${subjectTitle}${lecName ? ` (${lecName})` : ''}`;

  const greeting = isEn ? `Hello${lecName ? ` ${lecName}` : ''},` : `Dobrý den${lecName ? `, ${lecName}` : ''},`;
  const intro = isUpdate
    ? (isEn
      ? `your changes have been saved for ${eventName}. Below is the current summary of your details.`
      : `vaše změny jsme uložili pro ${eventName}. Níže posíláme aktuální přehled údajů.`)
    : (isEn
      ? `thank you for submitting your lecturer details and workshop information for ${eventName}. Below is a summary of your saved details.`
      : `děkujeme za vyplnění podkladů lektora a workshopů pro ${eventName}. Níže posíláme přehled uložených údajů.`);
  const editNote = isEn
    ? 'You can return and update your details or add/cancel workshops anytime using your personal edit link:'
    : 'Své údaje, workshopy i přílohy můžete kdykoliv upravit přes tento osobní odkaz:';

  const text = [
    greeting, '', intro, '', editNote, editUrl, '',
    isEn ? '=== Lecturer Profile ===' : '=== Profil lektora ===',
    ...lecturerFields.map((r) => r.text), '',
    isEn ? '=== Workshops ===' : '=== Workshopy ===',
    ...wsBlocks.flatMap((wb) => [wb.title, ...wb.rows.map((r) => r.text), '']),
  ].join('\n').trim();

  const wsHtml = wsBlocks.map((wb) => (
    `<div style="margin:12px 0;padding:12px;border:1px solid ${wb.archived ? '#d98c8c' : '#e0e0e0'};background:${wb.archived ? '#fff5f5' : '#fafafa'};border-radius:3px;">`
    + `<div style="font-weight:bold;font-size:14px;margin-bottom:6px;">${escapeHtml(wb.title)}</div>`
    + `<table style="width:100%;border-collapse:collapse;font-size:13px;">${wb.rows.map((r) => r.html).join('')}</table></div>`
  )).join('');

  const bodyHtml = `<p style="margin-top:0;">${escapeHtml(greeting)}</p><p>${escapeHtml(intro)}</p>`
    + renderCtaBox(editUrl, isEn ? 'Edit my submission' : 'Upravit moje podklady', editNote, isEn)
    + `<h3 style="margin:18px 0 8px 0;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:4px;">${escapeHtml(isEn ? 'Lecturer Profile' : 'Profil lektora')}</h3>`
    + `<table style="width:100%;border-collapse:collapse;font-size:13px;">${lecturerFields.map((r) => r.html).join('')}</table>`
    + `<h3 style="margin:18px 0 8px 0;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:4px;">${escapeHtml(isEn ? 'Workshops' : 'Workshopy')}</h3>${wsHtml}`;

  const html = wrapEmailLayout({
    title: subject,
    headerText: isEn ? `${eventName} – Lecturer Portal` : `${eventName} – Lektorský portál`,
    bodyHtml,
    footerText: isEn
      ? `This email was generated automatically by ${eventName} Lecturer Portal.`
      : `Tento e-mail byl automaticky vygenerován systémem ${eventName} – Lektorský portál.`,
  });

  return { subject, text, html };
}

/**
 * Sestaví dvojjazyčný (CZ/EN) e-mail s nově vygenerovaným odkazem pro úpravu podkladů.
 * @param {{ lang?: string, lecturerName?: string, editUrl?: string }} [options={}]
 * @returns {{ subject: string, text: string, html: string }}
 */
export function buildLecturerMagicLinkEmail({ lang = 'cs', lecturerName = '', editUrl = '', eventName = DEFAULT_EVENT_NAME } = {}) {
  const isEn = lang === 'en';
  const cleanName = String(lecturerName ?? '').trim();
  const subject = isEn
    ? `${eventName} – New Edit Link for Your Lecturer Submission`
    : `${eventName} – Nový odkaz pro úpravu podkladů lektora`;

  const greeting = isEn ? `Hello${cleanName ? ` ${cleanName}` : ''},` : `Dobrý den${cleanName ? `, ${cleanName}` : ''},`;
  const message = isEn
    ? `a new edit link has been generated for your ${eventName} lecturer submission. Any previous edit link is no longer valid.`
    : `pro váš lektorský profil na ${eventName} byl vygenerován nový odkaz pro úpravu podkladů. Předchozí odkaz tím pozbyl platnosti.`;

  const text = `${greeting}\n\n${message}\n\n${editUrl}`;
  const bodyHtml = `<p style="margin-top:0;">${escapeHtml(greeting)}</p><p>${escapeHtml(message)}</p>`
    + renderCtaBox(editUrl, isEn ? 'Open Lecturer Portal' : 'Otevřít lektorský portál', '', isEn);

  const html = wrapEmailLayout({
    title: subject,
    headerText: isEn ? `${eventName} – Lecturer Portal` : `${eventName} – Lektorský portál`,
    bodyHtml,
    footerText: isEn
      ? 'If you did not request this link, you can safely ignore this message.'
      : 'Pokud jste o nový odkaz nežádali, můžete tento e-mail ignorovat.',
  });

  return { subject, text, html };
}

/**
 * Odešle potvrzovací e-mail lektorovi přes transport v `src/email.js`. Při selhání zapíše redigovaný log a chybu vyhodí dál.
 * @param {{ email: string, lang?: string, lecturer?: object, workshops?: object[], editUrl?: string, isUpdate?: boolean }} [options={}]
 */
export function sendLecturerConfirmationEmail({ email, lang = 'cs', lecturer = {}, workshops = [], editUrl = '', eventName, isUpdate = false } = {}) {
  const compiled = buildLecturerConfirmationEmail({ lang, lecturer, workshops, editUrl, eventName, isUpdate });
  return sendWithRedactedLog({ email, ...compiled, errorPrefix: 'Potvrzovací e-mail lektora selhal pro' });
}

/**
 * Odešle Magic-Link e-mail lektorovi přes transport v `src/email.js`. Při selhání zapíše redigovaný log a chybu vyhodí dál.
 * @param {{ email: string, lang?: string, lecturerName?: string, editUrl?: string }} [options={}]
 */
export function sendLecturerMagicLinkEmail({ email, lang = 'cs', lecturerName = '', editUrl = '', eventName } = {}) {
  const compiled = buildLecturerMagicLinkEmail({ lang, lecturerName, editUrl, eventName });
  return sendWithRedactedLog({ email, ...compiled, errorPrefix: 'Magic-Link e-mail lektora selhal pro' });
}

const STANDALONE_URL_RE = /^https?:\/\/\S+$/;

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
  const buttonLabel = (url) => (url === vars.registration_url
    ? (isEn ? 'Fill in the registration form' : 'Vyplnit přihlášku')
    : (isEn ? 'Open link' : 'Otevřít odkaz'));
  const bodyHtml = text.split(/\n{2,}/).map((para) => {
    const blocks = [];
    let lines = [];
    const flush = () => {
      if (lines.length) blocks.push(`<p style="margin:0 0 12px 0;">${lines.join('<br>')}</p>`);
      lines = [];
    };
    for (const line of para.split('\n')) {
      const url = line.trim();
      if (STANDALONE_URL_RE.test(url)) {
        flush();
        blocks.push(renderCtaBox(url, buttonLabel(url), '', isEn));
      } else {
        lines.push(escapeHtml(line)
          .replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#000080;font-weight:bold;">${u}</a>`));
      }
    }
    flush();
    return blocks.join('');
  }).join('');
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
