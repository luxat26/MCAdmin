// =============================================================================
//  Win98 Admin Module: Příjemci hromadné rozesílky (společné pro Poštu a Poštu Live)
// =============================================================================

import { apiFetch, adminState } from '../core/index.js';
import { registrationFilterQuery, formParam } from './registrations-query.js';

/** The request may have reached the server, so the message must not claim that nothing was sent. */
const LOST_ANSWER = 'Server neodpověděl. Zda se zpráva odeslala, ověřte v Historii.';

/** `apiFetch` whose network failure carries the given Czech message instead of the browser's one. */
export async function fetchOrExplain(url, options, message) {
  try {
    return await apiFetch(url, options);
  } catch (err) {
    throw err instanceof TypeError ? new Error(message) : err;
  }
}

/**
 * Recipient IDs known from the last table load, across all pages.
 * @param {'selected'|'filtered'|'all'} mode
 * @param {{ needsEmail?: boolean }} [options]
 * @returns {number[]}
 */
export function knownRecipientIds(mode, { needsEmail = false } = {}) {
  const targets = adminState.mailTargets;
  const selected = adminState.selectedRegistrationIds;
  const emailIds = needsEmail && targets?.emailIds ? new Set(targets.emailIds) : null;
  if (mode === 'selected') return [...selected].filter((id) => !emailIds || emailIds.has(id));
  if (!targets || (needsEmail && !emailIds)) return [];
  let ids = mode === 'all' ? targets.allIds : targets.matchedIds;
  if (mode === 'filtered' && adminState.onlySelectedFilterActive) ids = ids.filter((id) => selected.has(id));
  return emailIds ? ids.filter((id) => emailIds.has(id)) : ids;
}

/** Count for the UI; '?' while the recipients are unknown (the table has not loaded). */
export function shownRecipientCount(mode, count) {
  return adminState.mailTargets || mode === 'selected' ? count : '?';
}

/** Number of the given registrations with a paired NFC badge. */
export function countPairedNfc(ids) {
  const paired = new Set(adminState.mailTargets?.nfcIds || []);
  return ids.filter((id) => paired.has(id)).length;
}

/**
 * Freezes the current target (filters, search, edition, selection); the returned function asks the server
 * for the IDs and throws when the answer fails or is incomplete.
 * @param {'selected'|'filtered'|'all'} mode
 * @param {{ needsEmail?: boolean }} [options]
 * @returns {() => Promise<number[]>}
 */
function captureRecipientQuery(mode, { needsEmail = false } = {}) {
  const selected = new Set(adminState.selectedRegistrationIds);
  if (mode === 'selected') return async () => [...selected];
  const onlySelected = mode === 'filtered' && adminState.onlySelectedFilterActive;
  const url = `/api/admin/registrations?pageSize=10000&columns=${needsEmail ? 'id,email' : 'id'}${mode === 'filtered' ? registrationFilterQuery() : formParam()}`;
  return async () => {
    const res = await fetchOrExplain(url, {}, 'Server není dostupný. Nic nebylo odesláno.');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${data.error || `Příjemce se nepodařilo načíst (${res.status}).`} Nic nebylo odesláno.`);
    if (!Array.isArray(data.rows) || data.rows.length !== data.total) {
      throw new Error('Seznam příjemců není úplný. Nic nebylo odesláno.');
    }
    return data.rows
      .filter((r) => (!needsEmail || String(r.email || '').trim()) && (!onlySelected || selected.has(r.id)))
      .map((r) => r.id);
  };
}

/**
 * Resolves the recipients now and sends to them. When the real count differs from the one shown on the button,
 * the server refuses and nothing goes out until the user confirms the real number.
 * @param {{ mode: 'selected'|'filtered'|'all', needsEmail?: boolean, shownCount: string|number, url: string, payload: object }} params
 * @returns {Promise<object|null>} Server result; null = no recipients or cancelled (`cancelled: true`)
 */
export async function sendToRecipients({ mode, needsEmail = false, shownCount, url, payload }) {
  const resolveIds = captureRecipientQuery(mode, { needsEmail });
  let expectedCount = Number(shownCount);
  if (Number.isNaN(expectedCount)) expectedCount = -1; // neznámý počet nesmí projít bez potvrzení
  for (;;) {
    const recipientIds = await resolveIds();
    if (!recipientIds.length) return null;
    const res = await fetchOrExplain(url, { method: 'POST', body: JSON.stringify({ ...payload, recipientIds, expectedCount }) }, LOST_ANSWER);
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (data.code !== 'RECIPIENT_COUNT_CHANGED') throw new Error(data.error || LOST_ANSWER);
    if (!confirm(`Zpráva půjde ${data.count} příjemcům (tlačítko ukazovalo ${expectedCount < 0 ? shownCount : expectedCount}).\n\nOdeslat?`)) return { cancelled: true };
    expectedCount = data.count;
  }
}
