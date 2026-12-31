// =============================================================================
//  Layer 1 Data Repository: Email Configuration & Templates
// =============================================================================

import { db, tx, kvGet, kvSet } from '../../db.js';
import { updateEnvFile, formatEnvUpdates, isRealEmailAllowed } from '../../config.js';
import { nowLocal } from '../../validate.js';
import { isSendingConfigured } from '../../domain/mail-channels.js';

export const DEFAULT_EMAIL_CONFIG = {
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: '',
  smtpPass: '',
  senderName: 'MC 2026 Tým',
  senderEmail: '',
  bankAccount: '123456789/0100',
  bankIban: '',
  bankCurrency: 'CZK',
  defaultAmount: 800,
  ticketPricing: {
    Standard: 800,
    Student: 500,
    VIP: 1500
  },
  autoConfirmEnabled: true,
  simulationMode: true
};

/**
 * Načte efektivní e-mailovou konfiguraci (KV store + fallbacky z env).
 * @param {object} [overrides={}] neuložené hodnoty z formuláře (ověření spojení)
 * @returns {object}
 */
export function getEmailConfig(overrides = {}) {
  const stored = kvGet('email_config', {});
  const merged = {
    ...DEFAULT_EMAIL_CONFIG,
    ...stored,
    ...overrides,
    ticketPricing: { ...DEFAULT_EMAIL_CONFIG.ticketPricing, ...(stored.ticketPricing || {}) }
  };
  if (!merged.smtpHost && process.env.SMTP_HOST) merged.smtpHost = process.env.SMTP_HOST;
  if (!merged.smtpPort && process.env.SMTP_PORT) merged.smtpPort = Number(process.env.SMTP_PORT);
  if (!merged.smtpUser && process.env.SMTP_USER) merged.smtpUser = process.env.SMTP_USER;
  if (!merged.smtpPass && process.env.SMTP_PASS) merged.smtpPass = process.env.SMTP_PASS;
  if (!merged.senderEmail) merged.senderEmail = merged.smtpUser || process.env.SMTP_FROM || '';
  if (!merged.bankAccount && process.env.BANK_ACCOUNT) merged.bankAccount = process.env.BANK_ACCOUNT;
  // Bez údajů zvoleného způsobu odesílání (Apps Script / SMTP) nebo mimo Railway jen simulace.
  if (!isSendingConfigured(merged) || !isRealEmailAllowed()) {
    merged.simulationMode = true;
  }
  return merged;
}

/**
 * Uloží konfiguraci e-mailu do KV store (a mimo testy i do .env).
 * Hodnotu, kterou nelze zapsat do .env, odmítne (`ENV_VALUE_REFUSED`) dřív, než se cokoli uloží.
 * @param {object} cfg
 * @returns {object}
 */
export function saveEmailConfig(cfg) {
  const stored = kvGet('email_config', {});
  // Základ je uložená konfigurace, ne getEmailConfig(): ten doplňuje hodnoty z env a vynucenou simulaci.
  const next = {
    ...DEFAULT_EMAIL_CONFIG,
    ...stored,
    ...cfg,
    simulationMode: cfg.simulationMode ?? stored.simulationMode ?? DEFAULT_EMAIL_CONFIG.simulationMode,
    ticketPricing: {
      ...DEFAULT_EMAIL_CONFIG.ticketPricing,
      ...(stored.ticketPricing || {}),
      ...(cfg.ticketPricing || {})
    }
  };
  const envUpdates = {};
  if (next.smtpHost) envUpdates.SMTP_HOST = next.smtpHost;
  if (next.smtpPort) envUpdates.SMTP_PORT = next.smtpPort;
  if (next.smtpUser) envUpdates.SMTP_USER = next.smtpUser;
  if (next.smtpPass) envUpdates.SMTP_PASS = next.smtpPass;
  if (next.senderEmail) envUpdates.SMTP_FROM = next.senderEmail;
  if (next.bankAccount) envUpdates.BANK_ACCOUNT = next.bankAccount;
  formatEnvUpdates(envUpdates);
  kvSet('email_config', next);

  // Uložíme konfiguraci do .env souboru (trvalá paměť), mimo automatické unit testy
  if (!process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test') {
    try {
      if (Object.keys(envUpdates).length > 0) {
        updateEnvFile(envUpdates);
      }
    } catch (err) {
      console.warn('[saveEmailConfig] Upozornění: zápis do .env se nezdařil:', err.message);
    }
  }

  return getEmailConfig();
}

/**
 * Vrátí všechny e-mailové šablony seřazené podle ID.
 * @returns {object[]}
 */
export function listEmailTemplates() {
  return db.prepare('SELECT * FROM email_templates ORDER BY id ASC').all();
}

/**
 * Vyhledá e-mailovou šablonu podle číselného ID nebo textového klíče.
 * @param {number|string} idOrKey
 * @returns {object|undefined}
 */
export function findEmailTemplate(idOrKey) {
  if (typeof idOrKey === 'number' || /^\d+$/.test(String(idOrKey))) {
    const byId = db.prepare('SELECT * FROM email_templates WHERE id = ?').get(Number(idOrKey));
    if (byId || typeof idOrKey === 'number') return byId;
  }
  return db.prepare('SELECT * FROM email_templates WHERE key = ?').get(String(idOrKey));
}

/**
 * Vytvoří nebo aktualizuje e-mailovou šablonu uvnitř tx().
 * @param {object} [tpl={}]
 * @param {number|string} [tpl.id]
 * @param {string} [tpl.key]
 * @param {string} tpl.name
 * @param {string} tpl.subject
 * @param {string} tpl.body
 * @returns {object|undefined}
 */
export function saveEmailTemplate({ id, key, name, subject, body } = {}) {
  return tx(() => {
    const now = nowLocal();
    if (id) {
      db.prepare(`
        UPDATE email_templates
        SET name = ?, subject = ?, body = ?, updated_at = ?
        WHERE id = ?
      `).run(name, subject, body, now, id);
      return findEmailTemplate(id);
    }
    const safeKey = key || 'tpl_' + Date.now();
    const info = db.prepare(`
      INSERT INTO email_templates (key, name, subject, body, is_system, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `).run(safeKey, name, subject, body, now, now);
    return findEmailTemplate(info.lastInsertRowid);
  });
}

/**
 * Smaže nesystémovou e-mailovou šablonu uvnitř tx().
 * @param {number|string} id
 * @returns {object} Smazaná šablona
 */
export function deleteEmailTemplate(id) {
  return tx(() => {
    const tpl = findEmailTemplate(id);
    if (!tpl) throw new Error('Šablona nenalezena.');
    if (tpl.is_system) throw new Error('Systémové šablony nelze smazat.');
    db.prepare('DELETE FROM email_templates WHERE id = ?').run(id);
    return tpl;
  });
}
