// =============================================================================
//  Public /kiosk: guest card (`/kiosk?guest=1`, 👤 Host button, NFC UID `GUEST`)
//  Quick links + today's workshops and rooms of the current edition, no personal data.
//  The card comes from `GET /api/kiosk/guest` and shares the day filter with the participant card.
// =============================================================================

import { buildKioskDayFilter, kioskDayBannerText } from './kiosk-day.js';
import { renderKioskLinksHtml } from './kiosk-links.js';

export const KIOSK_GUEST_UID = 'GUEST';

/**
 * Extracts a clean NFC UID from either a plain code or a URL containing `?uid=...`.
 * @param {unknown} rawInput
 * @returns {string}
 */
export function extractUidFromRawInput(rawInput) {
  const str = String(rawInput ?? '').trim();
  if (!str) return '';
  const uidParamMatch = str.match(/[?&]uid=([^&#\s]+)/i);
  if (uidParamMatch && uidParamMatch[1]) {
    try {
      return decodeURIComponent(uidParamMatch[1]).trim();
    } catch {
      return uidParamMatch[1].trim();
    }
  }
  return str;
}

/**
 * @param {unknown} uid
 * @returns {boolean}
 */
export function isKioskGuestUid(uid) {
  return String(uid ?? '').trim().toUpperCase() === KIOSK_GUEST_UID;
}

function renderSlotHtml(slot, escapeHtml) {
  const title = `${slot.day || ''} ${slot.part || ''}`.trim() || 'Program';
  const rows = (slot.workshops || []).map((ws) => {
    const place = [ws.room, ws.roomLocation].filter(Boolean).join(' · ');
    const meta = [
      place ? `<span class="lg-ws-meta-item">📍 ${escapeHtml(place)}</span>` : '',
      ws.lecturers ? `<span class="lg-ws-meta-item">🎤 ${escapeHtml(ws.lecturers)}</span>` : ''
    ].filter(Boolean).join('');
    return `<tr><td class="lg-ws-active">${escapeHtml(ws.name)}${meta ? `<div class="lg-ws-meta">${meta}</div>` : ''}</td></tr>`;
  }).join('');
  return `<section class="lg-bento-card">
      <h3 class="lg-bento-title">📚 ${escapeHtml(title)}${slot.time ? ` <span class="lg-ws-meta-item">🕐 ${escapeHtml(slot.time)}</span>` : ''}</h3>
      <table class="lg-detail-table"><tbody>${rows}</tbody></table>
    </section>`;
}

/**
 * Builds the guest card markup (Mode 2 without a participant).
 * @param {{ form_title?: string, event_days?: object[], quick_links?: object[], program?: object[] }} card
 * @param {{ showAll?: boolean, today?: string, escapeHtml: (val: unknown) => string, withFooter?: boolean }} options `withFooter` = kiosk terminal (not a direct link)
 * @returns {string}
 */
export function renderKioskGuestCardHtml(card = {}, { showAll = false, today, escapeHtml, withFooter = false }) {
  const dayOptions = today ? { showAll, today } : { showAll };
  const program = Array.isArray(card.program) ? card.program : [];
  // Program slots act as the guest's "busy" days: before the event the card focuses the first day with a workshop.
  const dayCard = { event_days: card.event_days, workshop_details: {} };
  program.forEach((slot, i) => { dayCard[`slot${i}`] = 'x'; dayCard.workshop_details[`slot${i}`] = { day: slot.day }; });
  const dayFilter = buildKioskDayFilter(dayCard, dayOptions);
  const dayBanner = kioskDayBannerText(dayFilter.focusDay, dayOptions);
  const slots = program.filter((slot) => dayFilter.isDayVisible(slot.day));
  const emptyText = program.length ? 'Na tento den není v programu žádný workshop.' : 'Program zatím není zveřejněný.';
  const programHtml = slots.length
    ? `<div class="kiosk-guest-program">${slots.map((slot) => renderSlotHtml(slot, escapeHtml)).join('')}</div>`
    : `<section class="lg-bento-card kiosk-guest-program-empty"><p class="lg-empty-note">${emptyText}</p></section>`;

  return `
    <div class="lg-wallet-pass kiosk-card-header" id="kioskCardHeaderBox">
      <div class="kiosk-card-identity">
        <div class="kiosk-card-avatar">👤</div>
        <div>
          <div class="kiosk-card-seq">${escapeHtml(card.form_title || 'Mission Camp')}</div>
          <h2 class="kiosk-card-name" id="kioskCardParticipantName">Vítejte, hoste!</h2>
          <div class="kiosk-card-meta"><span>Užitečné odkazy a program workshopů s místnostmi.</span></div>
        </div>
      </div>
    </div>
    ${dayBanner ? `<div class="kiosk-day-banner">${escapeHtml(dayBanner)}</div>` : ''}
    ${renderKioskLinksHtml(card.quick_links, escapeHtml)}
    ${programHtml}
    ${withFooter ? `<div class="kiosk-card-footer">
         <button type="button" class="lg-btn lg-btn-primary" id="kioskCardBottomCloseBtn" onclick="resetKioskToWelcome()">← Zpět</button>
       </div>` : ''}
  `;
}
