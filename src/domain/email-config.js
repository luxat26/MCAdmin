// =============================================================================
//  Layer 0 Domain: whitelist and validation of the body of POST /email/config.
//  Unknown keys are ignored; a known key with a wrong value refuses the whole save.
// =============================================================================

import { hasControlChars } from '../config.js';
import { MAIL_CHANNELS } from './mail-channels.js';

const SENDING_KEYS = Object.freeze(['smtpHost', 'smtpPort', 'smtpUser', 'smtpPass', 'sendMethod', 'relays']);
const TICKET_TYPES = Object.freeze(['Standard', 'Student', 'VIP']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNumber = (v) => (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v);
const parseAmount = (v) => { const n = toNumber(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };
const parsePort = (v) => { const n = toNumber(v); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined; };
const parseText = (v) => (typeof v === 'string' && !hasControlChars(v) ? v : undefined);
const parseFlag = (v) => (typeof v === 'boolean' ? v : undefined);

function parsePricing(v) {
  if (!isObject(v)) return undefined;
  const out = {};
  for (const type of TICKET_TYPES) {
    if (v[type] === undefined) continue;
    out[type] = parseAmount(v[type]);
    if (out[type] === undefined) return undefined;
  }
  return out;
}

function parseRelays(v) {
  if (!isObject(v)) return undefined;
  const out = {};
  for (const channel of MAIL_CHANNELS) {
    if (v[channel] === undefined) continue;
    if (!isObject(v[channel])) return undefined;
    out[channel] = {};
    for (const key of ['url', 'secret', 'replyTo', 'fromName']) {
      if (v[channel][key] === undefined) continue;
      out[channel][key] = parseText(v[channel][key]);
      if (out[channel][key] === undefined) return undefined;
    }
  }
  return out;
}

// key → [parser (undefined = refused), Czech label for the error message]
const RULES = Object.freeze({
  smtpHost: [parseText, 'SMTP server'],
  smtpPort: [parsePort, 'Port SMTP'],
  smtpUser: [parseText, 'SMTP účet'],
  smtpPass: [parseText, 'Heslo SMTP'],
  sendMethod: [(v) => (v === 'relay' || v === 'smtp' ? v : undefined), 'Způsob odesílání'],
  relays: [parseRelays, 'Nastavení schránek'],
  senderName: [parseText, 'Jméno odesílatele'],
  senderEmail: [parseText, 'E-mail odesílatele'],
  bankAccount: [parseText, 'Číslo účtu'],
  defaultAmount: [parseAmount, 'Výchozí částka'],
  ticketPricing: [parsePricing, 'Ceny vstupenek'],
  autoConfirmEnabled: [parseFlag, 'Automatické potvrzení'],
  simulationMode: [parseFlag, 'Režim simulace'],
});

const GUARDED_SWITCH_KEYS = Object.freeze(['simulationMode', 'autoConfirmEnabled']);

/**
 * Picks and validates the settings that the given role may change.
 * @param {unknown} body
 * @param {boolean} superadmin
 * @param {object | null} [currentConfig=null]
 * @returns {{ update: object } | { status: number, error: string }}
 */
export function parseEmailConfigUpdate(body, superadmin, currentConfig = null) {
  const input = isObject(body) ? body : {};
  if (!superadmin && SENDING_KEYS.some((key) => input[key] !== undefined)) {
    return { status: 403, error: 'Pouze superadmin smí měnit způsob odesílání, SMTP a Apps Script.' };
  }
  const update = {};
  for (const [key, [parse, label]] of Object.entries(RULES)) {
    if (input[key] === undefined) continue;
    const value = parse(input[key]);
    if (value === undefined) return { status: 400, error: `${label}: neplatná hodnota nebo nepovolené znaky.` };
    update[key] = value;
  }
  if (!superadmin && currentConfig) {
    for (const key of GUARDED_SWITCH_KEYS) {
      if (update[key] === undefined) continue;
      if (update[key] !== Boolean(currentConfig[key])) {
        return { status: 403, error: 'Pouze superadmin smí měnit režim simulace a automatická potvrzení.' };
      }
      delete update[key];
    }
  }
  return { update };
}
