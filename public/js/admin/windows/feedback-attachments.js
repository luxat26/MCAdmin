import { showActionToast, adminState, updateAdminState } from '../core/index.js';

const MAX_ATTACHMENTS = 3;
const MAX_IMAGE_DIM = 1600;
const MAX_DATA_URL_LEN = 2_100_000;
const SAFE_DATA_IMG_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Nepodařilo se načíst obrázek.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Obrázek se nepodařilo dekódovat.'));
    el.src = src;
  });
}

/** Compresses a supported image file for a feedback attachment. @param {File|Blob} file @returns {Promise<object>} */
export async function compressFeedbackImageFile(file) {
  const type = String(file?.type || '').toLowerCase();
  if (!file || !['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'].includes(type)) {
    throw new Error('Vybraný soubor není podporovaný obrázek.');
  }
  const rawUrl = await readFileAsDataUrl(file);
  const baseName = String(file.name || 'screenshot.jpg').slice(0, 120);
  if (typeof document === 'undefined' || typeof Image === 'undefined') return { name: baseName, mimeType: type, dataUrl: rawUrl };
  try {
    const img = await loadImageElement(rawUrl);
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    const scale = Math.max(w, h) > MAX_IMAGE_DIM ? MAX_IMAGE_DIM / Math.max(w, h) : 1;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext?.('2d');
    if (!ctx || !w || !h) throw new Error('Obrázek se nepodařilo dekódovat.');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    if (SAFE_DATA_IMG_RE.test(dataUrl) && (dataUrl.length <= rawUrl.length || scale < 1 || rawUrl.length > MAX_DATA_URL_LEN)) {
      return { name: `${baseName.replace(/\.[^.]+$/, '')}.jpg`, mimeType: 'image/jpeg', dataUrl };
    }
  } catch {}
  if (!SAFE_DATA_IMG_RE.test(rawUrl)) throw new Error('Obrázek se nepodařilo dekódovat.');
  return { name: baseName, mimeType: type, dataUrl: rawUrl };
}

/** Adds valid image files to the shared feedback draft. @param {FileList|Array<File|Blob>} fileList @param {Function} render @returns {Promise<number>} */
export async function addFeedbackDraftFiles(fileList, render = () => {}) {
  const files = Array.from(fileList || []);
  const current = Array.isArray(adminState.feedbackDraftAttachments) ? [...adminState.feedbackDraftAttachments] : [];
  let added = 0;
  for (const file of files) {
    if (current.length >= MAX_ATTACHMENTS) { showActionToast('Lze přiložit maximálně 3 obrázky.', 'error'); break; }
    try {
      const item = await compressFeedbackImageFile(file);
      if (item.dataUrl.length > MAX_DATA_URL_LEN) { showActionToast(`Obrázek "${item.name}" je příliš velký i po kompresi.`, 'error'); continue; }
      current.push(item); added++;
    } catch (err) { showActionToast(err.message || 'Zpracování obrázku selhalo.', 'error'); }
  }
  updateAdminState({ feedbackDraftAttachments: current });
  render();
  if (added > 0) showActionToast(`Přiloženo obrázků: ${added}`);
  return added;
}
