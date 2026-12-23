// ==========================================================================
//  Lecturer Portal – image/PDF data-URL helpers (canvas compression, CSP safe)
// ==========================================================================

import { MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, t } from './i18n.js';

/** Computes aspect-preserving scaled dimensions within maxSide px. @param {number} width @param {number} height @param {number} [maxSide=MAX_IMAGE_SIDE] @returns {{ width: number, height: number }} */
export function computeScaledDimensions(width, height, maxSide = MAX_IMAGE_SIDE) {
  const w = Number(width) || 0, h = Number(height) || 0;
  if (w <= 0 || h <= 0) return { width: 0, height: 0 };
  const longest = Math.max(w, h);
  if (longest <= maxSide) return { width: Math.round(w), height: Math.round(h) };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

export const readFileAsDataUrl = (file, lang = 'cs') => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => rej(new Error(t(lang, 'attReadError'))); r.readAsDataURL(file); });
const loadImageFromDataUrl = (url, lang) => new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error(t(lang, 'attImageError'))); img.src = url; });

export function extractDataUrlParts(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/is.exec(String(dataUrl || ''));
  if (!m) return { mimeType: '', base64: '', sizeBytes: 0 };
  const base64 = m[2].replace(/\s+/g, '');
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { mimeType: m[1].toLowerCase(), base64, sizeBytes: Math.max(0, Math.floor((base64.length * 3) / 4) - pad) };
}

/** Resizes and compresses an image via <canvas> using FileReader data URLs (CSP safe). @param {File} file @param {{ maxSide?: number, maxBytes?: number, lang?: 'cs'|'en', mimeType?: string }} [options={}] @returns {Promise<{ dataUrl: string, dataBase64: string, mimeType: string, filename: string, sizeBytes: number }>} */
export async function compressImageFile(file, { maxSide = MAX_IMAGE_SIDE, maxBytes = MAX_ATTACHMENT_BYTES, lang = 'cs', mimeType = '' } = {}) {
  let url = await readFileAsDataUrl(file, lang);
  if (mimeType) url = url.replace(/^data:[^,]*,/, `data:${mimeType};base64,`); // the browser may not know the file type
  const img = await loadImageFromDataUrl(url, lang);
  const { width, height } = computeScaledDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  let chosen = null;
  for (const targetMime of ['image/webp', 'image/jpeg']) {
    let unsupported = false;
    for (const q of [0.82, 0.72, 0.6, 0.45]) {
      const outUrl = canvas.toDataURL(targetMime, q);
      const parsed = extractDataUrlParts(outUrl);
      if (targetMime === 'image/webp' && parsed.mimeType !== 'image/webp') { unsupported = true; break; }
      chosen = { dataUrl: outUrl, ...parsed };
      if (parsed.sizeBytes <= maxBytes) break;
    }
    if (!unsupported && chosen) break;
  }
  const ext = chosen.mimeType === 'image/jpeg' ? '.jpg' : '.webp';
  const baseName = String(file?.name || 'image').replace(/\.[^.]+$/, '') || 'image';
  return { dataUrl: chosen.dataUrl, dataBase64: chosen.base64, mimeType: chosen.mimeType, filename: `${baseName}${ext}`, sizeBytes: chosen.sizeBytes };
}
