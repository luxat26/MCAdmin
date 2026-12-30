// =============================================================================
//  Win98 Admin Window: zvuk skeneru NFC kiosku (Web Audio, issue #224)
//  🔇 Ticho / ⚠️ Jen chyba / 🔔 Vše – volba se pamatuje v localStorage.
// =============================================================================

export const SCAN_SOUND_STORAGE_KEY = 'mc_kiosk_scan_sound';
export const SCAN_SOUND_MODES = [
  { key: 'off', label: '🔇 Ticho' },
  { key: 'errors', label: '⚠️ Jen chyba' },
  { key: 'all', label: '🔔 Vše' }
];

let audioCtx = null;

/** @returns {'off'|'errors'|'all'} */
export function getScanSoundMode() {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(SCAN_SOUND_STORAGE_KEY) : null;
    if (SCAN_SOUND_MODES.some((m) => m.key === v)) return v;
  } catch {}
  return 'errors';
}

/** Přepne na další režim zvuku (Ticho → Jen chyba → Vše) a překreslí tlačítko. */
export function cycleScanSoundMode() {
  const i = SCAN_SOUND_MODES.findIndex((m) => m.key === getScanSoundMode());
  const next = SCAN_SOUND_MODES[(i + 1) % SCAN_SOUND_MODES.length].key;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SCAN_SOUND_STORAGE_KEY, next);
  } catch {}
  renderScanSoundButton();
  if (next !== 'off') playScanSound(next === 'all' ? 'ok' : 'error');
  return next;
}

export function renderScanSoundButton() {
  const btn = typeof document !== 'undefined' ? document.getElementById('kioskScanSoundBtn') : null;
  if (!btn) return;
  btn.textContent = SCAN_SOUND_MODES.find((m) => m.key === getScanSoundMode()).label;
}

/** Tóny: ok = krátké jemné pípnutí; warn = dvojité; error = výrazný klesající alarm. */
const PATTERNS = {
  ok: [{ f: 880, d: 0.12, type: 'sine', gain: 0.15 }],
  warn: [{ f: 660, d: 0.12, type: 'triangle', gain: 0.2 }, { f: 660, d: 0.12, type: 'triangle', gain: 0.2, at: 0.18 }],
  error: [
    { f: 520, d: 0.18, type: 'square', gain: 0.18 },
    { f: 390, d: 0.18, type: 'square', gain: 0.18, at: 0.22 },
    { f: 300, d: 0.3, type: 'square', gain: 0.18, at: 0.44 }
  ]
};

/**
 * Přehraje tón výsledku skenu podle zvoleného režimu (ok a warn jen v režimu Vše).
 * @param {'ok'|'warn'|'error'} kind
 * @returns {boolean} zda se tón přehrál
 */
export function playScanSound(kind) {
  const mode = getScanSoundMode();
  if (mode === 'off' || (mode === 'errors' && kind !== 'error')) return false;
  const AudioCtor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
  if (!AudioCtor || !PATTERNS[kind]) return false;
  try {
    audioCtx = audioCtx || new AudioCtor();
    if (audioCtx.state === 'suspended') Promise.resolve(audioCtx.resume()).catch(() => {});
    const t0 = audioCtx.currentTime;
    for (const tone of PATTERNS[kind]) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const start = t0 + (tone.at || 0);
      osc.type = tone.type;
      osc.frequency.value = tone.f;
      gain.gain.setValueAtTime(tone.gain, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.d);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + tone.d + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Druh tónu pro výsledek skenu.
 * @param {{ status?: string, warning?: string }} data
 * @returns {'ok'|'warn'|'error'}
 */
export function scanSoundKind(data) {
  if (data?.status === 'ok') return data.warning ? 'warn' : 'ok';
  return 'error';
}

if (typeof window !== 'undefined') {
  window.cycleScanSoundMode = cycleScanSoundMode;
}
