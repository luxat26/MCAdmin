// =============================================================================
//  Layer 0 Domain: odesílací schránky Pošty a způsob odesílání (Apps Script × SMTP).
//  Schránky: `lecturers` (Lektoři – formuláře), `forms` (Účastníci – formuláře),
//  `team` (Komunikace – hromadné). V režimu Apps Script má každá vlastní relay
//  (URL + heslo z nastavení Pošty, jinak z proměnných Railway) a adresu pro odpovědi.
//  V režimu SMTP jde vše přes jeden SMTP účet. Bez importů.
// =============================================================================

export const MAIL_CHANNELS = Object.freeze(['lecturers', 'forms', 'team']);

export const RELAY_ENV = Object.freeze({
  team: ['EMAIL_RELAY_URL', 'EMAIL_RELAY_SECRET'],
  forms: ['EMAIL_RELAY_FORMS_URL', 'EMAIL_RELAY_FORMS_SECRET'],
  lecturers: ['EMAIL_RELAY_LECTURERS_URL', 'EMAIL_RELAY_LECTURERS_SECRET'],
});

// Schránka bez vlastního relay posílá přes další v pořadí.
const FALLBACK = Object.freeze({ lecturers: ['lecturers', 'forms', 'team'], forms: ['forms', 'team'], team: ['team'] });

const clean = (v) => String(v ?? '').trim();
const channelOf = (channel) => (MAIL_CHANNELS.includes(channel) ? channel : 'team');

/**
 * Vlastní relay schránky (nastavení Pošty má přednost před proměnnými Railway), bez fallbacku.
 * @param {object} cfg konfigurace Pošty
 * @param {string} channel
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ url: string, secret: string, fromSettings: boolean } | null}
 */
export function ownRelay(cfg, channel, env = process.env) {
  const own = cfg?.relays?.[channel] || {};
  const [urlKey, secretKey] = RELAY_ENV[channel] || [];
  const url = clean(own.url) || clean(env[urlKey]);
  // Heslo z Railway patří jen k URL z Railway, jiné adrese se nesmí poslat (#368).
  const secret = clean(own.secret) || (clean(own.url) ? '' : clean(env[secretKey]));
  return url && secret ? { url, secret, fromSettings: Boolean(clean(own.url) || clean(own.secret)) } : null;
}

/**
 * Doplní k uloženým adresám relayů heslo z Railway tam, kde žádné vlastní nemají.
 * Jen pro jednorázovou migraci 034: takové schránky do #368 posílaly právě s heslem z Railway.
 * @param {object} relays uložené `relays`
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ relays: object, adopted: string[] }} nové `relays` a schránky, kterým se heslo doplnilo
 */
export function adoptEnvRelaySecrets(relays, env = process.env) {
  const out = { ...relays };
  const adopted = [];
  for (const ch of MAIL_CHANNELS) {
    const own = relays?.[ch];
    const secret = clean(env[RELAY_ENV[ch][1]]);
    if (!clean(own?.url) || clean(own.secret) || !secret) continue;
    out[ch] = { ...own, secret };
    adopted.push(ch);
  }
  return { relays: out, adopted };
}

/** Je nastaven aspoň jeden relay? */
export const hasAnyRelay = (cfg, env = process.env) => MAIL_CHANNELS.some((ch) => ownRelay(cfg, ch, env));

/**
 * Způsob odesílání: uložená volba, jinak Apps Script, pokud je nějaký relay nastaven, jinak SMTP.
 * @returns {'relay' | 'smtp'}
 */
export function sendMethodOf(cfg, env = process.env) {
  if (cfg?.sendMethod === 'relay' || cfg?.sendMethod === 'smtp') return cfg.sendMethod;
  return hasAnyRelay(cfg, env) ? 'relay' : 'smtp';
}

/** Má zvolený způsob odesílání vše potřebné pro skutečné odeslání? */
export function isSendingConfigured(cfg, env = process.env) {
  return sendMethodOf(cfg, env) === 'relay'
    ? hasAnyRelay(cfg, env)
    : Boolean(clean(cfg?.smtpUser) && clean(cfg?.smtpPass));
}

/**
 * Adresa pro odpovědi schránky (prázdná = odpovědi jdou na účet, ze kterého se posílá).
 * Výchozí: Účastníci a Komunikace → „E-mail odesílatele“; Lektoři bez vlastního relay → jako Účastníci,
 * s vlastním relay → účet koordinátorky.
 */
export function replyToOf(cfg, channel, env = process.env) {
  const ch = channelOf(channel);
  const own = cfg?.relays?.[ch];
  if (own && typeof own.replyTo === 'string') return clean(own.replyTo);
  if (ch === 'forms' || ch === 'team') return clean(cfg?.senderEmail);
  if (ch === 'lecturers' && !ownRelay(cfg, 'lecturers', env)) return replyToOf(cfg, 'forms', env);
  return '';
}

/**
 * Jméno odesílatele schránky (vlastní z nastavení schránky, jinak obecné „Jméno odesílatele“).
 * Patří ke schránce, ne k relayi: platí i když schránka posílá přes relay jiné schránky.
 */
export function fromNameOf(cfg, channel) {
  return clean(cfg?.relays?.[channelOf(channel)]?.fromName) || clean(cfg?.senderName);
}

/**
 * Relay, přes který schránka skutečně posílá (vlastní, jinak další v pořadí), s adresou pro odpovědi.
 * @returns {{ url: string, secret: string, via: string, replyTo: string, fromName: string } | null}
 */
export function resolveRelay(cfg, channel, env = process.env) {
  const ch = channelOf(channel);
  for (const via of FALLBACK[ch]) {
    const relay = ownRelay(cfg, via, env);
    if (relay) return { url: relay.url, secret: relay.secret, via, replyTo: replyToOf(cfg, ch, env), fromName: fromNameOf(cfg, ch) };
  }
  return null;
}

/**
 * Sloučí uložené relaye s úpravou z formuláře; maskované nebo prázdné heslo ponechá uložené.
 * @param {object} current uložené `relays`
 * @param {object} incoming `relays` z formuláře
 */
export function mergeRelaySettings(current = {}, incoming = {}) {
  const out = {};
  for (const ch of MAIL_CHANNELS) {
    const cur = current?.[ch] || {};
    const inc = incoming?.[ch];
    if (!inc || typeof inc !== 'object') { if (current?.[ch]) out[ch] = { ...cur }; continue; }
    const secret = clean(inc.secret);
    const url = inc.url !== undefined ? clean(inc.url) : clean(cur.url);
    const isTyped = secret && !/^[*•]+$/.test(secret);
    out[ch] = {
      url,
      // Smazáním URL padá i uložené heslo, jinak by přebilo heslo z Railway.
      secret: isTyped ? secret : (url || inc.url === undefined ? clean(cur.secret) : ''),
      ...(inc.replyTo !== undefined ? { replyTo: clean(inc.replyTo) } : (cur.replyTo !== undefined ? { replyTo: cur.replyTo } : {})),
      ...(inc.fromName !== undefined ? { fromName: clean(inc.fromName).slice(0, 100) } : (cur.fromName !== undefined ? { fromName: cur.fromName } : {})),
    };
  }
  return out;
}

/**
 * Bezpečný přehled schránek pro admin UI (bez hesel).
 * @returns {Record<string, { configured: boolean, url: string, hasSecret: boolean, fromEnv: boolean, replyTo: string, replyToSet: boolean, fromName: string, fromNameSet: boolean, via: string|null }>}
 */
export function describeChannels(cfg, env = process.env) {
  const out = {};
  for (const ch of MAIL_CHANNELS) {
    const own = cfg?.relays?.[ch] || {};
    const relay = ownRelay(cfg, ch, env);
    out[ch] = {
      configured: Boolean(relay),
      url: relay?.url || '',
      hasSecret: Boolean(clean(own.secret) || (!clean(own.url) && clean(env[RELAY_ENV[ch][1]]))),
      fromEnv: Boolean(relay && !clean(own.url)),
      replyTo: replyToOf(cfg, ch, env),
      replyToSet: typeof own.replyTo === 'string',
      fromName: fromNameOf(cfg, ch),
      fromNameSet: Boolean(clean(own.fromName)),
      via: resolveRelay(cfg, ch, env)?.via || null,
    };
  }
  return out;
}
