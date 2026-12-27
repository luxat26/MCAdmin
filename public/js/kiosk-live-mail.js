// =============================================================================
//  Public Kiosk Live Mail Inbox Renderer & Real-Time SSE Client
// =============================================================================

import { kioskLang, kt, kv } from './kiosk-i18n.js';

let activeEventSource = null;
let activeVisibilityHandler = null;
const inFlightReadKeys = new Set();

/**
 * Renders the unified Live Mail inbox on the public participant card:
 * - Latest message displayed prominently at the top (subject, timestamp, body).
 * - Older messages collapsed inside `<details id="kioskOlderMessagesBox">`.
 *
 * @param {object} card
 * @param {(val: unknown) => string} escapeHtml
 * @returns {string}
 */
export function renderKioskLiveMessagesHtml(card = {}, escapeHtml = (v) => String(v ?? '')) {
  const lang = kioskLang(card);
  const defaultSubject = kt(lang, 'personalMessage');
  let messages = Array.isArray(card?.live_messages) ? card.live_messages : [];
  const legacyText = String(card?.kiosk_message || '').trim();
  if (messages.length === 0 && legacyText) {
    messages = [
      {
        id: 0,
        subject: defaultSubject,
        body: legacyText,
        sent_at: ''
      }
    ];
  }

  if (!messages.length) return '';

  const latest = messages[0];
  // Server fills a Czech default subject; on English cards it is translated (kv).
  const latestSubject = kv(lang, String(latest.subject || '').trim() || defaultSubject);
  const latestBody = String(latest.body || '').trim();
  const latestTime = String(latest.sent_at || '').trim();

  const older = messages.slice(1);
  const olderHtml = older.length
    ? `<details class="kiosk-older-messages" id="kioskOlderMessagesBox">
         <summary class="kiosk-older-messages-summary">📜 ${kt(lang, 'olderMessages')} (${older.length})</summary>
         <div class="kiosk-older-messages-list">
           ${older.map((msg) => {
             const s = kv(lang, String(msg.subject || '').trim() || kt(lang, 'organizerMessage'));
             const b = String(msg.body || '').trim();
             const t = String(msg.sent_at || '').trim();
             return `<article class="kiosk-older-message-item">
               <div class="kiosk-older-message-head">
                 <b>${escapeHtml(s)}</b>
                 ${t ? `<span class="kiosk-message-time">🕒 ${escapeHtml(t)}</span>` : ''}
               </div>
               ${b ? `<div class="kiosk-older-message-body">${escapeHtml(b)}</div>` : ''}
             </article>`;
           }).join('')}
         </div>
       </details>`
    : '';

  return `<div class="kiosk-inbox-wrap" id="kioskLiveInboxWrap">
    <div class="kiosk-message-banner" id="kioskPersonalMessageBox">
      <div class="kiosk-message-header">
        <div class="kiosk-message-title">📡 ${escapeHtml(latestSubject)}</div>
        ${latestTime ? `<div class="kiosk-message-time">🕒 ${escapeHtml(latestTime)}</div>` : ''}
      </div>
      ${latestBody ? `<div class="kiosk-message-body">${escapeHtml(latestBody)}</div>` : ''}
    </div>
    ${olderHtml}
  </div>`;
}

/**
 * Disconnects any active public card SSE stream and `visibilitychange` listener.
 */
export function disconnectKioskCardLiveEvents() {
  if (activeEventSource) {
    try { activeEventSource.close?.(); } catch {}
    activeEventSource = null;
  }
  if (activeVisibilityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    try { document.removeEventListener('visibilitychange', activeVisibilityHandler); } catch {}
  }
  activeVisibilityHandler = null;
}

/**
 * Connects to `/api/kiosk/card-events?uid=...` (PII-free SSE ping) and listens for tab focus
 * to keep the participant card updated in real time without manual reload.
 *
 * @param {string} uid
 * @param {() => void} onRefresh
 */
export function connectKioskCardLiveEvents(uid, onRefresh) {
  disconnectKioskCardLiveEvents();
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || typeof onRefresh !== 'function') return;

  if (typeof EventSource !== 'undefined') {
    try {
      const es = new EventSource(`/api/kiosk/card-events?uid=${encodeURIComponent(cleanUid)}`);
      es.addEventListener('card_updated', () => {
        onRefresh();
      });
      activeEventSource = es;
    } catch {
      // Ignore SSE errors in restricted environments
    }
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    activeVisibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        onRefresh();
      }
    };
    document.addEventListener('visibilitychange', activeVisibilityHandler);
  }
}

/**
 * Marks unread Live Mail messages on the currently open kiosk card as read
 * when the browser tab is visible and not in admin/staff preview mode.
 *
 * @param {object} kioskState
 * @returns {Promise<boolean>}
 */
export async function markKioskLiveMessagesReadIfVisible(kioskState) {
  if (kioskState?.isPreviewMode) return false;
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return false;
  const uid = String(kioskState?.currentUid || '').trim();
  if (!uid || typeof fetch !== 'function') return false;

  const messages = Array.isArray(kioskState?.currentCard?.live_messages) ? kioskState.currentCard.live_messages : [];
  const unreadMsgs = messages.filter((m) => Number(m?.id) > 0 && !m.is_read);
  if (!unreadMsgs.length) return false;

  const key = `${uid.toLowerCase()}:${unreadMsgs.map((m) => m.id).join(',')}`;
  if (inFlightReadKeys.has(key)) return false;
  inFlightReadKeys.add(key);

  try {
    const res = await fetch('/api/kiosk/live-mail/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ uid }),
      keepalive: true
    });
    if (!res.ok) return false;
    for (const msg of unreadMsgs) {
      msg.is_read = true;
    }
    return true;
  } catch {
    return false;
  } finally {
    inFlightReadKeys.delete(key);
  }
}

let refreshSeq = 0;

/**
 * Silently re-fetches `/api/kiosk/lookup` for the currently open card and updates DOM in place.
 * Preserves the open/closed state of `#kioskOlderMessagesBox`.
 *
 * @param {object} kioskState
 * @param {(card: object) => string} renderParticipantCardHtml
 * @returns {Promise<object|null>}
 */
export async function refreshKioskCardSilently(kioskState, renderParticipantCardHtml) {
  const uid = String(kioskState?.currentUid || '').trim();
  if (!uid || typeof fetch !== 'function') return null;
  const seq = ++refreshSeq;

  try {
    const res = await fetch(`/api/kiosk/lookup?uid=${encodeURIComponent(uid)}&_t=${Date.now()}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.card || seq !== refreshSeq) return null;
    if (String(kioskState.currentUid || '').trim().toLowerCase() !== uid.toLowerCase()) return null;

    kioskState.currentCard = data.card;
    if (typeof document !== 'undefined') {
      const cardContentEl = document.getElementById('kioskCardContent');
      if (cardContentEl) {
        const wasOlderOpen = Boolean(document.getElementById('kioskOlderMessagesBox')?.open);
        cardContentEl.innerHTML = renderParticipantCardHtml(data.card);
        if (wasOlderOpen) {
          const nextOlder = document.getElementById('kioskOlderMessagesBox');
          if (nextOlder) nextOlder.open = true;
        }
      }
    }
    await markKioskLiveMessagesReadIfVisible(kioskState);
    return data.card;
  } catch {
    return null;
  }
}
