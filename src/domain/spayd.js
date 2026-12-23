// =============================================================================
//  Layer 0 Domain: Czech account number → IBAN, SPAYD payment string for QR codes.
// =============================================================================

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
