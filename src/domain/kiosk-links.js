// =============================================================================
//  Layer 0 Domain: Quick links shown at the bottom of the public /kiosk card
// =============================================================================

export const MAX_KIOSK_LINKS = 12;
const MAX_LABEL_LENGTH = 40;
const MAX_URL_LENGTH = 500;
const DEFAULT_ICON = '🔗';

const graphemes = new Intl.Segmenter('cs', { granularity: 'grapheme' });

/** First user-perceived character (keeps ZWJ emoji such as 👨‍👩‍👧 whole). */
function firstGrapheme(text) {
  for (const { segment } of graphemes.segment(text)) return segment.slice(0, 16);
  return '';
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/**
 * Validates and normalizes the organizer-edited list of kiosk quick links (order = array order).
 * Only absolute http(s) URLs are accepted, so a link can never run script on the card.
 * `en: true` = highlighted first on cards of English-speaking participants (e.g. Linkstream – translations).
 * @param {unknown} raw
 * @returns {{ label: string, icon: string, url: string, en?: true }[]}
 */
export function normalizeKioskLinks(raw) {
  if (!Array.isArray(raw)) throw badRequest('Odkazy musí být seznam.');
  if (raw.length > MAX_KIOSK_LINKS) throw badRequest(`Odkazů může být nejvýš ${MAX_KIOSK_LINKS}.`);
  return raw.map((item, index) => {
    const n = index + 1;
    const label = String(item?.label ?? '').trim();
    const url = String(item?.url ?? '').trim();
    const icon = firstGrapheme(String(item?.icon ?? '').trim()) || DEFAULT_ICON;
    if (!label) throw badRequest(`Odkaz č. ${n}: vyplňte název.`);
    if (label.length > MAX_LABEL_LENGTH) throw badRequest(`Odkaz č. ${n}: název může mít nejvýš ${MAX_LABEL_LENGTH} znaků.`);
    if (!url) throw badRequest(`Odkaz č. ${n}: vyplňte adresu (URL).`);
    if (url.length > MAX_URL_LENGTH) throw badRequest(`Odkaz č. ${n}: adresa je příliš dlouhá.`);
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw badRequest(`Odkaz č. ${n}: adresa musí začínat https:// nebo http://.`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw badRequest(`Odkaz č. ${n}: adresa musí začínat https:// nebo http://.`);
    }
    return { label, icon, url: parsed.href, ...(item?.en === true ? { en: true } : {}) };
  });
}
