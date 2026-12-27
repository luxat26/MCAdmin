// =============================================================================
//  Win98 Admin Window: Real-Time SSE Live Sync for NFC Kiosk & Prezence
// =============================================================================

import { adminState, onWindowLifecycle } from '../core/index.js';
import { loadKioskParticipants } from './nfc-kiosk.js';
import { loadKioskModes, loadSelectedParticipantModes } from './nfc-scanner.js';

let eventSource = null;
let refreshTimer = null;
let fallbackPollTimer = null;
let visibilityBound = false;

function isBackdropVisible(id) {
  if (typeof document === 'undefined') return false;
  const el = document.getElementById(id);
  return Boolean(el && el.style.display && el.style.display !== 'none');
}

function isKioskWindowOpen() {
  return isBackdropVisible('kioskAdminModalBackdrop');
}

/**
 * Triggers a debounced silent refresh of participants, mode counts, and open participant modes modal.
 */
export function scheduleKioskLiveRefresh() {
  if (!isKioskWindowOpen()) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (!isKioskWindowOpen()) return;
    const tasks = [loadKioskParticipants(), loadKioskModes()];
    if (adminState.kioskSelectedId && isBackdropVisible('kioskParticipantModesModalBackdrop')) {
      tasks.push(loadSelectedParticipantModes(adminState.kioskSelectedId));
    }
    Promise.all(tasks).catch(() => {});
  }, 150);
}

function onVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isKioskWindowOpen()) {
    scheduleKioskLiveRefresh();
  }
}

/**
 * Connects EventSource to GET /api/admin/kiosk/events for instant cross-device updates.
 */
export function startKioskLiveSync() {
  if (typeof window === 'undefined') return;
  stopKioskLiveSync();

  if (typeof window.EventSource === 'function') {
    try {
      const es = new window.EventSource('/api/admin/kiosk/events');
      es.addEventListener('kiosk_change', () => {
        scheduleKioskLiveRefresh();
      });
      es.onerror = () => {
        // Browser auto-reconnects EventSource; fallback poll covers temporary disconnects
      };
      eventSource = es;
    } catch {}
  }

  if (typeof document !== 'undefined' && !visibilityBound) {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }

  // Lightweight fallback poll ONLY if SSE is not open (e.g. proxy dropped stream)
  fallbackPollTimer = setInterval(() => {
    if (!isKioskWindowOpen()) return;
    if (!eventSource || eventSource.readyState !== 1) {
      scheduleKioskLiveRefresh();
    }
  }, 10000);
}

/**
 * Cleanly closes EventSource and clears timers when the NFC Kiosk window closes.
 */
export function stopKioskLiveSync() {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  if (fallbackPollTimer) { clearInterval(fallbackPollTimer); fallbackPollTimer = null; }
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
  if (typeof document !== 'undefined' && visibilityBound) {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = false;
  }
}

onWindowLifecycle('kioskAdminModalBackdrop', { onHide: stopKioskLiveSync });

if (typeof window !== 'undefined') {
  Object.assign(window, { startKioskLiveSync, stopKioskLiveSync, scheduleKioskLiveRefresh });
}
