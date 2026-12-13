// Shared admin image lightbox: ticket attachments and lecturer photos.
import test from 'node:test';
import assert from 'node:assert/strict';

test('shared image lightbox accepts only data images and catalog attachment URLs', async () => {
  const { lecturerPhotoUrl, openImageLightbox } = await import('../public/js/admin/core/image-lightbox.js');
  assert.equal(lecturerPhotoUrl(7), '/api/public/catalog-attachments/7');
  assert.equal(lecturerPhotoUrl('0'), '');
  assert.equal(lecturerPhotoUrl(null), '');
  assert.equal(lecturerPhotoUrl('1.5'), '');
  const els = {};
  const mk = (id) => (els[id] = { id, style: {}, textContent: '', src: '', alt: '', href: '', download: 'x' });
  ['fbImageModalTitle', 'fbImageModalImg', 'fbImageModalDownload', 'fbImageModalBackdrop'].forEach(mk);
  const prevDoc = globalThis.document;
  globalThis.document = { getElementById: (id) => els[id] || null, activeElement: null };
  try {
    openImageLightbox('javascript:alert(1)', 'X');
    assert.equal(els.fbImageModalImg.src, '');
    openImageLightbox('/api/public/catalog-attachments/3', 'Jana');
    assert.equal(els.fbImageModalImg.src, '/api/public/catalog-attachments/3');
    assert.equal(els.fbImageModalTitle.textContent, 'Jana');
    assert.equal(els.fbImageModalDownload.download, '');
    assert.equal(els.fbImageModalBackdrop.style.display, 'flex');
  } finally {
    globalThis.document = prevDoc;
  }
});
