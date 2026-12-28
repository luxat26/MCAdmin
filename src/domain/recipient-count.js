// =============================================================================
//  Layer 0 Pure Domain: guard of what the sender saw before a bulk send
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

/**
 * Refuses a bulk send when the simulation state the sender confirmed is not the one the send would use
 * (409 with the current count). A send without `expectedSimulated` and a send with nobody to address are not refused.
 * @param {unknown} expectedSimulated
 * @param {boolean} isSimulated
 * @param {number} actualCount
 */
export function assertSimulationState(expectedSimulated, isSimulated, actualCount) {
  if (expectedSimulated === undefined || expectedSimulated === null || actualCount === 0) return;
  if (expectedSimulated === isSimulated) return;
  throw Object.assign(new Error(`Režim simulace je teď ${isSimulated ? 'zapnutý' : 'vypnutý'}. Nic nebylo odesláno.`), {
    status: 409,
    code: 'SIMULATION_CHANGED',
    count: actualCount,
  });
}
