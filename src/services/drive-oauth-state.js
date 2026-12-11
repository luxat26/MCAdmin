// =============================================================================
//  Layer 2 Service: OAuth state pro připojení Google Disku navázaný na relaci (#262)
// =============================================================================

import crypto from 'node:crypto';

const PREFIX = 'drive:';

const sign = (nonce, sessionToken) =>
  crypto.createHmac('sha256', String(sessionToken)).update(nonce).digest('base64url');

/**
 * Vytvoří state `drive:<nonce>.<hmac>`; HMAC je klíčovaný session tokenem (HttpOnly cookie),
 * takže jej bez relace přihlášeného uživatele nelze podvrhnout.
 * @param {string} sessionToken
 * @returns {string}
 */
export function createDriveOAuthState(sessionToken) {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `${PREFIX}${nonce}.${sign(nonce, sessionToken)}`;
}

/**
 * Ověří, že state vznikl v relaci s daným session tokenem.
 * @param {string} state
 * @param {string} sessionToken
 * @returns {boolean}
 */
export function isDriveOAuthStateBoundTo(state, sessionToken) {
  if (!sessionToken || typeof state !== 'string' || !state.startsWith(PREFIX)) return false;
  const [nonce, mac, ...rest] = state.slice(PREFIX.length).split('.');
  if (!nonce || !mac || rest.length) return false;
  const expected = Buffer.from(sign(nonce, sessionToken));
  const given = Buffer.from(mac);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
