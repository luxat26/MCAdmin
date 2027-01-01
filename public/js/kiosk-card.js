// =============================================================================
//  Public /kiosk: participant card markup (Mode 2), split out of kiosk.js.
//  Czech or English by the participant's `preferred_lang` (kiosk-i18n.js).
// =============================================================================

import { renderKioskLiveMessagesHtml } from './kiosk-live-mail.js';
import { buildKioskDayFilter, isKioskPaymentOk, kioskDayBannerText } from './kiosk-day.js';
import { renderKioskLinksHtml } from './kiosk-links.js';
import { renderKioskGuestCardHtml } from './kiosk-guest.js';
import { renderKioskOfflineBannerHtml } from './kiosk-offline.js';
import { kioskLang, kt, kv, kDayPart, kMeals } from './kiosk-i18n.js';

const WORKSHOP_BLOCK_LABELS = [
  { key: 'ws_block1', label: 'Pátek dopoledne 1. část (Blok 1)' },
  { key: 'ws_block2', label: 'Pátek dopoledne 2. část (Blok 2)' },
  { key: 'ws_block3', label: 'Pátek odpoledne 1. část (Blok 3)' },
  { key: 'ws_block4', label: 'Pátek odpoledne 2. část (Blok 4)' },
  { key: 'ws_block5', label: 'Sobota odpoledne (Blok 5)' },
  { key: 'ws_block6', label: 'Neděle dopoledne 1. část (Blok 6)' },
  { key: 'ws_block7', label: 'Neděle dopoledne 2. část (Blok 7)' },
  { key: 'ws_block8', label: 'Neděle odpoledne 1. část (Blok 8)' },
  { key: 'ws_block9', label: 'Neděle odpoledne 2. část (Blok 9)' }
];

/**
 * Escapes HTML special characters to prevent XSS in innerHTML templates.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds the HTML markup for the complete participant card (Mode 2).
 * @param {object} card
 * @param {{ offlineSavedAt?: string|null, showAllDays?: boolean, isDirectPassMode?: boolean, currentUid?: string }} [view={}]
 * @returns {string}
 */
export function renderCardHtml(card = {}, { offlineSavedAt = null, showAllDays = false, isDirectPassMode = false, currentUid = '' } = {}) {
  const lang = kioskLang(card);
  const t = (key, vars) => kt(lang, key, vars);
  const offlineBanner = renderKioskOfflineBannerHtml(offlineSavedAt, escapeHtml, lang);
  if (card.is_guest) return offlineBanner + renderKioskGuestCardHtml(card, { showAll: showAllDays, escapeHtml, withFooter: !isDirectPassMode });
  const fullName = `${card.first_name || ''} ${card.last_name || ''}`.trim() || t('participant');
  const seqLabel = card.seq_id ? `#${card.seq_id}` : `#${card.id || '?'}`;
  const formTitle = card.form_title ? ` • ${escapeHtml(card.form_title)}` : '';
  const isCheckedIn = Boolean(card.is_checked_in || String(card.checked_in_at || '').trim());
  const checkedInBadge = isCheckedIn
    ? `<span class="kiosk-badge kiosk-badge-present">✅ ${t('present')}${card.checked_in_at ? ` (${escapeHtml(card.checked_in_at)})` : ''}</span>`
    : `<span class="kiosk-badge kiosk-badge-unconfirmed">⏳ ${t('absent')}</span>`;

  const payStatus = String(card.payment_status || 'Neuvedeno').trim();
  // null = nothing to pay (a free registration)
  const payBadgeHtml = card.payment_status === null || isKioskPaymentOk(payStatus)
    ? ''
    : `<span class="kiosk-badge kiosk-badge-unpaid">💰 ${t('payment')}: ${escapeHtml(kv(lang, payStatus))}</span>`;
  const dayFilter = buildKioskDayFilter(card, { showAll: showAllDays });
  const dayBanner = kioskDayBannerText(dayFilter.focusDay, { showAll: showAllDays, lang });
  const dayBannerHtml = dayBanner ? `<div class="kiosk-day-banner">${escapeHtml(dayBanner)}</div>` : '';

  const personalMessageHtml = renderKioskLiveMessagesHtml(card, escapeHtml);

  const chosenWorkshops = WORKSHOP_BLOCK_LABELS.filter(({ key }) => String(card[key] || '').trim());
  const activeWorkshops = chosenWorkshops.filter(({ key }) => dayFilter.isDayVisible(card.workshop_details?.[key]?.day));
  const workshopsContentHtml = activeWorkshops.length
    ? `<table class="lg-detail-table">
         <thead><tr><th>${t('timeBlock')}</th><th>${t('chosenWorkshop')}</th></tr></thead>
         <tbody>${activeWorkshops.map(({ key, label }) => {
           const val = String(card[key] || '').trim();
           const detail = card.workshop_details?.[key] || null;
           const displayTitle = detail ? (detail.label || detail.title || val) : val;
           const timeText = detail?.time ? String(detail.time).trim() : '';
           const roomText = detail?.room ? String(detail.room).trim() : '';
           const locText = detail?.location ? String(detail.location).trim() : '';
           const bringText = detail?.whatToBring ? String(detail.whatToBring).trim() : '';
           const placeText = roomText
             ? `${escapeHtml(roomText)}${locText ? ` (${escapeHtml(locText)})` : ''}`
             : (locText ? escapeHtml(locText) : '');
           const metaItems = [
             timeText ? `<span class="lg-ws-meta-item">🕐 ${escapeHtml(timeText)}</span>` : '',
             placeText ? `<span class="lg-ws-meta-item">📍 ${placeText}</span>` : '',
             bringText ? `<span class="lg-ws-meta-item">🎒 ${t('bring')}: ${escapeHtml(bringText)}</span>` : ''
           ].filter(Boolean);
           const metaHtml = metaItems.length ? `<div class="lg-ws-meta">${metaItems.join('')}</div>` : '';
           const materials = currentUid && Array.isArray(detail?.materials) ? detail.materials : [];
           const materialsHtml = materials.length
             ? `<div class="lg-ws-materials">${materials.map((m) => `<a class="lg-btn lg-ws-material" href="${escapeHtml(`/api/kiosk/materials/${Number(m.id)}?uid=${encodeURIComponent(currentUid)}`)}" target="_blank" rel="noopener" title="${t('openMaterial')}">📖 ${escapeHtml(m.filename)}</a>`).join('')}</div>`
             : '';
           return `<tr class="lg-ws-row-active">
             <th>${escapeHtml(kDayPart(lang, detail?.day ? `${detail.day} ${detail.part || ''}`.trim() : label))}</th>
             <td class="lg-ws-active">${escapeHtml(displayTitle)}${metaHtml}${materialsHtml}</td>
           </tr>`;
         }).join('')}</tbody>
       </table>`
    : `<p class="lg-empty-note">${chosenWorkshops.length ? t('noWorkshopToday') : t('noWorkshop')}</p>`;

  const lunchFriday = dayFilter.isDayVisible('Pátek') ? String(card.lunch_friday || '').trim() : '';
  const lunchSunday = dayFilter.isDayVisible('Neděle') ? String(card.lunch_sunday || '').trim() : '';
  const sobotarMeals = dayFilter.isDayVisible('Sobota') ? String(card.sobotar_meals || '').trim() : '';
  const smallGroup = String(card.small_group_pref || '').trim();
  const teamRole = String(card.team_role || '').trim();
  const showSmallGroup = smallGroup && smallGroup !== '—';
  const showTeamRole = teamRole && !/^žádný$/i.test(teamRole);

  const tshirtSummary =
    String(card.tshirt_wanted || '').toLowerCase() === 'ano' || card.tshirt_size || card.tshirt_color
      ? `${kv(lang, card.tshirt_wanted || 'Ano')} (${card.tshirt_size || '—'}, ${kv(lang, card.tshirt_color || '—')})`
      : kv(lang, card.tshirt_wanted || 'Neobjednáno');
  const showTshirt = !card.tshirt_picked_up;

  const cardFooterHtml = isDirectPassMode
    ? ''
    : `<div class="kiosk-card-footer">
         <button type="button" class="lg-btn lg-btn-primary" id="kioskCardBottomCloseBtn" onclick="resetKioskToWelcome()">
           🔄 ${t('nextParticipant')}
         </button>
       </div>`;

  return `${offlineBanner}
    <div class="lg-wallet-pass kiosk-card-header" id="kioskCardHeaderBox"${lang === 'en' ? ' lang="en"' : ''}>
      <div class="kiosk-card-identity">
        <div class="kiosk-card-avatar">🪪</div>
        <div>
          <div class="kiosk-card-seq">${escapeHtml(seqLabel)}${formTitle}</div>
          <h2 class="kiosk-card-name" id="kioskCardParticipantName">${escapeHtml(fullName)}</h2>
          <div class="kiosk-card-meta">
            <span>👥 <b>${t('group')}:</b> ${escapeHtml(kv(lang, card.participant_group || 'Účastník'))}</span>
            <span> • </span>
            <span>🎫 <b>${t('ticket')}:</b> ${escapeHtml(kv(lang, card.ticket_type || 'Standard'))}</span>
          </div>
        </div>
      </div>
      <div class="kiosk-card-badges">
        ${checkedInBadge}
        ${payBadgeHtml}
      </div>
    </div>
    ${dayBannerHtml}
    ${personalMessageHtml}

    <div class="kiosk-card-grid"${lang === 'en' ? ' lang="en"' : ''}>
      <div class="kiosk-card-col">
        <section class="lg-bento-card">
          <h3 class="lg-bento-title">🛏️ ${t('accommodation')}</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>${t('house')}</th><td><b>${escapeHtml(kv(lang, card.accommodation_house || 'Neuvedeno'))}</b></td></tr>
              <tr><th>${t('bed')}</th><td><b>${escapeHtml(kv(lang, card.accommodation_bed || 'Nepřiřazeno'))}</b></td></tr>
              <tr><th>${t('stayDates')}</th><td>${escapeHtml(kv(lang, card.stay_dates || 'Celá akce'))}</td></tr>
            </tbody>
          </table>
        </section>

        <section class="lg-bento-card">
          <h3 class="lg-bento-title">🍽️ ${t('meals')}</h3>
          <table class="lg-detail-table">
            <tbody>
              <tr><th>${t('diet')}</th><td><b>${escapeHtml(kv(lang, card.diet || 'Bez omezení'))}</b></td></tr>
              ${lunchFriday ? `<tr><th>${t('lunchFriday')}</th><td>${escapeHtml(kv(lang, lunchFriday))}</td></tr>` : ''}
              ${lunchSunday ? `<tr><th>${t('lunchSunday')}</th><td>${escapeHtml(kv(lang, lunchSunday))}</td></tr>` : ''}
              <tr><th>${t('mealList')}</th><td>${escapeHtml(kMeals(lang, card.meals || 'Standardní'))}</td></tr>
              ${sobotarMeals ? `<tr><th>${t('saturday')}</th><td>${escapeHtml(kv(lang, sobotarMeals))}</td></tr>` : ''}
            </tbody>
          </table>
        </section>

        ${showTshirt || showSmallGroup || showTeamRole ? `<section class="lg-bento-card">
          <h3 class="lg-bento-title">${showTshirt ? `👕 ${escapeHtml(t('tshirtTeam'))}` : `👥 ${t('team')}`}</h3>
          <table class="lg-detail-table">
            <tbody>
              ${showTshirt ? `<tr><th>${t('tshirt')}</th><td><b>${escapeHtml(tshirtSummary)}</b></td></tr>` : ''}
              ${showSmallGroup ? `<tr><th>${t('smallGroup')}</th><td>${escapeHtml(kv(lang, smallGroup))}</td></tr>` : ''}
              ${showTeamRole ? `<tr><th>${t('team')}</th><td>${escapeHtml(kv(lang, teamRole))}</td></tr>` : ''}
            </tbody>
          </table>
        </section>` : ''}
      </div>

      <div class="kiosk-card-col">
        <section class="lg-bento-card">
          <h3 class="lg-bento-title">📚 ${t('workshops')} (${escapeHtml(card.workshop_group ? kv(lang, card.workshop_group) : t('allBlocks'))})</h3>
          <div class="lg-ws-group-pill">
            <span>${t('group')}:</span>
            <span>${escapeHtml(kv(lang, card.workshop_group || 'Nepřiřazeno'))}</span>
          </div>
          ${workshopsContentHtml}
        </section>
      </div>
    </div>

    ${renderKioskLinksHtml(card.quick_links, escapeHtml, { lang })}
    ${cardFooterHtml}
  `;
}
