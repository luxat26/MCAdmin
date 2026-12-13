// ==========================================================================
//  MCAdmin Core: shared image lightbox (#fbImageModalBackdrop)
//  Ticket attachments and lecturer photos; any element with
//  `data-lightbox-src` (+ optional `data-lightbox-name`) opens it on click.
// ==========================================================================

import { openModal, closeModal } from './window-manager.js';

const SAFE_IMG_URL_RE = /^(?:data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+|\/api\/public\/catalog-attachments\/\d+)$/;

/** Public URL of a lecturer photo attachment, or '' for an empty / invalid id. @param {unknown} id @returns {string} */
export function lecturerPhotoUrl(id) {
  const n = Number(id);
  return Number.isInteger(n) && n > 0 ? `/api/public/catalog-attachments/${n}` : '';
}

/** Opens the lightbox with an enlarged image (data URL or catalog attachment URL). @param {string} url @param {string} [name] */
export function openImageLightbox(url, name = 'Obrázek') {
  if (typeof document === 'undefined') return;
  const safeUrl = String(url || '').trim();
  if (!SAFE_IMG_URL_RE.test(safeUrl)) return;
  const titleEl = document.getElementById('fbImageModalTitle');
  const imgEl = document.getElementById('fbImageModalImg');
  const dlEl = document.getElementById('fbImageModalDownload');
  if (titleEl) titleEl.textContent = name || 'Obrázek';
  if (imgEl) { imgEl.src = safeUrl; imgEl.alt = name || 'Obrázek'; }
  // Data URLs need a file name; attachments get theirs from the server's Content-Disposition.
  if (dlEl) { dlEl.href = safeUrl; dlEl.download = safeUrl.startsWith('data:') ? (name || 'priloha.jpg') : ''; }
  if (document.getElementById('fbImageModalBackdrop')) openModal('fbImageModalBackdrop');
}

/** Closes the image lightbox. */
export function closeImageLightbox() {
  if (typeof document !== 'undefined') closeModal('fbImageModalBackdrop');
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (e) => {
    const el = e.target?.closest?.('[data-lightbox-src]');
    if (el) openImageLightbox(el.dataset.lightboxSrc, el.dataset.lightboxName);
  });
}
