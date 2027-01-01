// =============================================================================
//  Layer 0 Domain: čtení NFC kódu ze skeneru (samotný kód, nebo QR odkaz na kartu)
// =============================================================================

/**
 * Normalizes a raw UID or `/kiosk?uid=...` URL into a clean NFC UID string.
 * @param {unknown} rawUid
 * @returns {string}
 */
export function normalizeScannedUid(rawUid) {
  const str = String(rawUid ?? '').trim();
  const match = str.match(/[?&]uid=([^&#\s]+)/i);
  if (!match) return str;
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}
