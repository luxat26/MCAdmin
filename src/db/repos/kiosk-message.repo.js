// =============================================================================
//  Layer 1 Data Repository: Visibility of the Card Message in the Admin Kiosk
// =============================================================================

import { db } from '../../db.js';
import { canSeeAllRegistrationColumns } from '../../domain/email-history-visibility.js';

/**
 * Whether kiosk staff may read `kiosk_message`. The column also mirrors personalised Live Mail texts, which may
 * contain values of any column (ADR-003); others read only a message typed directly in the kiosk window.
 * @param {{ id: number, kiosk_message?: string }} row
 * @param {string[]|null} allowedColumns null = internal call without restriction
 * @returns {boolean}
 */
export function canSeeKioskMessage(row, allowedColumns) {
  const text = String(row.kiosk_message ?? '').trim();
  if (!text || allowedColumns === null || canSeeAllRegistrationColumns({ columns: allowedColumns })) return true;
  const latest = db.prepare(`
    SELECT m.body, c.kind FROM live_mail_messages m
    JOIN live_mail_campaigns c ON c.id = m.campaign_id
    WHERE m.registration_id = ? ORDER BY m.id DESC LIMIT 1
  `).get(Number(row.id));
  return latest?.kind === 'kiosk_single' && String(latest.body).trim() === text;
}
