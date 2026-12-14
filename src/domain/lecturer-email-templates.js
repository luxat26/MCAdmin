// =============================================================================
//  Layer 0 Domain: upravitelné automatické e-maily lektorům (issue #297).
//  Výchozí texty šablon (CZ/EN) a rekapitulace podle schématu portálu ve Studiu.
// =============================================================================

import { listVisibleLecturerPortalFields } from './lecturer-portal-schema.js';

/** Klíče šablon podle druhu e-mailu a jazyka. */
export const LECTURER_AUTO_TEMPLATE_KEYS = Object.freeze({
  confirm: { cs: 'lecturer_confirm', en: 'lecturer_confirm_en' },
  update: { cs: 'lecturer_update', en: 'lecturer_update_en' },
  magicLink: { cs: 'lecturer_magic_link', en: 'lecturer_magic_link_en' },
});

/** Druh kampaně v historii Pošty pro automatické e-maily lektorům. */
export const LECTURER_AUTO_CAMPAIGN_KIND = 'lecturer_auto';

/** Text, který v historii Pošty nahradí osobní odkaz s tokenem. */
export const EDIT_URL_PLACEHOLDER = '[osobní odkaz lektora]';

const tpl = (key, name, subject, lines) => ({ key, name, subject, body: lines.join('\n') });
const K = LECTURER_AUTO_TEMPLATE_KEYS;

/** Výchozí šablony vkládané migrací 027 (= texty před #297); upravují se v E-mail → Šablony. */
export const DEFAULT_LECTURER_AUTO_TEMPLATES = Object.freeze([
  tpl(K.confirm.cs, 'Lektoři: potvrzení podkladů (CZ)', '{{event_name}} – Potvrzení podkladů lektora ({{name}})', [
    'Dobrý den, {{name}},', '',
    'děkujeme za vyplnění podkladů lektora a workshopů pro {{event_name}}. Níže posíláme přehled uložených údajů.', '',
    'Své údaje, workshopy i přílohy můžete kdykoliv upravit přes tento osobní odkaz:', '{{edit_url}}', '',
    '{{summary}}',
  ]),
  tpl(K.confirm.en, 'Lektoři: potvrzení podkladů (EN)', '{{event_name}} – Lecturer Submission Confirmation ({{name}})', [
    'Hello {{name}},', '',
    'thank you for submitting your lecturer details and workshop information for {{event_name}}. Below is a summary of your saved details.', '',
    'You can return and update your details or add/cancel workshops anytime using your personal edit link:', '{{edit_url}}', '',
    '{{summary}}',
  ]),
  tpl(K.update.cs, 'Lektoři: potvrzení úprav (CZ)', '{{event_name}} – Úprava podkladů lektora ({{name}})', [
    'Dobrý den, {{name}},', '',
    'vaše změny jsme uložili pro {{event_name}}. Níže posíláme aktuální přehled údajů.', '',
    'Své údaje, workshopy i přílohy můžete kdykoliv upravit přes tento osobní odkaz:', '{{edit_url}}', '',
    '{{summary}}',
  ]),
  tpl(K.update.en, 'Lektoři: potvrzení úprav (EN)', '{{event_name}} – Lecturer Submission Updated ({{name}})', [
    'Hello {{name}},', '',
    'your changes have been saved for {{event_name}}. Below is the current summary of your details.', '',
    'You can return and update your details or add/cancel workshops anytime using your personal edit link:', '{{edit_url}}', '',
    '{{summary}}',
  ]),
  tpl(K.magicLink.cs, 'Lektoři: nový odkaz pro úpravu (CZ)', '{{event_name}} – Nový odkaz pro úpravu podkladů lektora', [
    'Dobrý den, {{name}},', '',
    'pro váš lektorský profil na {{event_name}} byl vygenerován nový odkaz pro úpravu podkladů. Předchozí odkaz tím pozbyl platnosti.', '',
    '{{edit_url}}', '',
    'Pokud jste o nový odkaz nežádali, můžete tento e-mail ignorovat.',
  ]),
  tpl(K.magicLink.en, 'Lektoři: nový odkaz pro úpravu (EN)', '{{event_name}} – New Edit Link for Your Lecturer Submission', [
    'Hello {{name}},', '',
    'a new edit link has been generated for your {{event_name}} lecturer submission. Any previous edit link is no longer valid.', '',
    '{{edit_url}}', '',
    'If you did not request this link, you can safely ignore this message.',
  ]),
]);

/**
 * Klíč šablony pro druh e-mailu (`confirm` | `update` | `magicLink`) a jazyk lektora.
 * @param {'confirm'|'update'|'magicLink'} kind
 * @param {string} [lang]
 */
export const lecturerAutoTemplateKey = (kind, lang) => K[kind][lang === 'en' ? 'en' : 'cs'];

/** Výchozí šablona podle klíče (záloha, když šablona v DB chybí). */
export const defaultLecturerAutoTemplate = (key) => DEFAULT_LECTURER_AUTO_TEMPLATES.find((t) => t.key === key) || null;

/** Úklid po dosazení prázdného jména: „( )“ v předmětu, „, ,“ a „Hello ,“ v oslovení. */
export const tidyFilledText = (text) => String(text ?? '').replace(/[ \t]*\(\s*\)/g, '').replace(/,[ \t]*,/g, ',').replace(/[ \t]+,/g, ',');

// Typy bez čitelné hodnoty pro rekapitulaci (soubory se posílají zvlášť).
const SKIPPED_TYPES = new Set(['photo', 'attachments']);

function formatValue(field, raw, lang) {
  const value = raw === null || raw === undefined ? '' : String(raw).trim();
  if (!value || !field.options?.length) return value;
  const pickLabel = (hit) => (lang === 'en' && hit.label?.en) || hit.label?.cs || hit.value;
  if (field.type === 'equipment') {
    return value.split(';').map((s) => s.trim()).filter(Boolean).map((part) => {
      const hit = field.options.find((o) => String(o.value).toLowerCase() === part.toLowerCase());
      return hit ? pickLabel(hit) : part;
    }).join('; ');
  }
  const hit = field.options.find((o) => String(o.value).toLowerCase() === value.toLowerCase());
  return hit ? pickLabel(hit) : value;
}

/**
 * Řádky rekapitulace jedné entity podle viditelných polí schématu (pořadí a popisky ze Studia).
 * @param {{ fields: object[] }} schema
 * @param {'lecturer'|'workshop'} entity
 * @param {Record<string, unknown>} data
 * @param {{ lang?: string, skipKeys?: string[] }} [options]
 * @returns {Array<[string, string]>} dvojice [popisek, hodnota], prázdné hodnoty vynechány
 */
export function buildLecturerSummaryEntries(schema, entity, data = {}, { lang = 'cs', skipKeys = [] } = {}) {
  const skip = new Set(skipKeys);
  return listVisibleLecturerPortalFields(schema, entity)
    .filter((f) => !SKIPPED_TYPES.has(f.type) && !skip.has(f.key))
    .map((f) => [(lang === 'en' && f.label?.en) || f.label?.cs || f.key, formatValue(f, data?.[f.key], lang)])
    .filter(([, value]) => value !== '');
}
