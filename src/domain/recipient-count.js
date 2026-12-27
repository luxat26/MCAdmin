// =============================================================================
//  Layer 0 Pure Domain: guard of the recipient count shown before a bulk send
// =============================================================================

/**
 * Refuses a bulk send whose real recipient count differs from the count the sender saw (409 with the real count).
 * A send without `expectedCount` and a send with nobody left to address are not refused.
 * @param {unknown} expectedCount
 * @param {number} actualCount
 */
export function assertRecipientCount(expectedCount, actualCount) {
  if (expectedCount === undefined || expectedCount === null || actualCount === 0) return;
  if (Number(expectedCount) === actualCount) return;
  throw Object.assign(new Error(`Skutečný počet příjemců je ${actualCount}. Nic nebylo odesláno.`), {
    status: 409,
    code: 'RECIPIENT_COUNT_CHANGED',
    count: actualCount,
  });
}
