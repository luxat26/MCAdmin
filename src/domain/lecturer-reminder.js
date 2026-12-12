// =============================================================================
//  Layer 0 Domain: upomínka k registraci pro lektory „Celý MC“ (issue #280).
//  Výchozí texty šablon (CZ/EN) a dosazení proměnných. Bez importů.
// =============================================================================

export const REMINDER_TEMPLATE_KEYS = Object.freeze({
  cs: 'lecturer_register_reminder',
  en: 'lecturer_register_reminder_en',
});

/** Druh kampaně v historii Pošty; ročník je součástí, dedup proto platí jen v rámci ročníku. */
export const reminderCampaignKind = (formId) => `lecturer_reminder:${Number(formId)}`;

/** Výchozí šablony vkládané migrací 026; organizátor je může upravit v E-mail → Šablony. */
export const DEFAULT_REMINDER_TEMPLATES = Object.freeze([
  {
    key: REMINDER_TEMPLATE_KEYS.cs,
    name: 'Lektoři: upomínka k registraci (CZ)',
    subject: '{{event_name}} – nezapomeňte se prosím zaregistrovat',
    body: [
      'Dobrý den, {{name}},',
      '',
      'děkujeme, že na {{event_name}} přijedete jako lektor a zůstanete na celý Mission Camp. Abychom s vámi mohli počítat i u ubytování, stravy a dalších věcí, vyplňte prosím také běžnou přihlášku účastníka:',
      '{{registration_url}}',
      '',
      'Pokud už jste přihlášku vyplnili (třeba z jiného e-mailu), považujte tuto zprávu za bezpředmětnou.',
      '',
      'Děkujeme a těšíme se na vás!',
      'Tým organizátorů {{event_name}}',
    ].join('\n'),
  },
  {
    key: REMINDER_TEMPLATE_KEYS.en,
    name: 'Lektoři: upomínka k registraci (EN)',
    subject: '{{event_name}} – please don’t forget to register',
    body: [
      'Hello {{name}},',
      '',
      'thank you for coming to {{event_name}} as a lecturer for the whole Mission Camp. So that we can plan your accommodation, meals and everything else, please also fill in the regular participant registration form:',
      '{{registration_url}}',
      '',
      'If you have already registered (perhaps with a different e-mail address), please ignore this message.',
      '',
      'Thank you, we look forward to seeing you!',
      'The {{event_name}} team',
    ].join('\n'),
  },
]);

/** Klíč šablony podle jazyka komunikace lektora (`en` → anglická, jinak česká). */
export const reminderTemplateKey = (lang) => (lang === 'en' ? REMINDER_TEMPLATE_KEYS.en : REMINDER_TEMPLATE_KEYS.cs);

/**
 * Dosadí `{{name}}`, `{{event_name}}` a `{{registration_url}}` (neznámé proměnné zůstanou).
 * @param {string} text
 * @param {Record<string, string>} vars
 * @returns {string}
 */
export function fillReminderText(text, vars = {}) {
  return String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : m
  ));
}
