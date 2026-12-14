// =============================================================================
//  Layer 0 Domain: výdej příloh číselníků (fotky lektorů, PDF k workshopům).
//  Veřejně jdou jen obrázky; PDF lektorů jen přes admin s canCatalogs (ADR-003).
// =============================================================================

const PUBLIC_ATTACHMENT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);

/** Smí se příloha s tímto MIME vydat bez přihlášení? (fotky lektorů pro veřejný program) */
export const isPublicAttachmentMime = (mimeType) => PUBLIC_ATTACHMENT_MIMES.has(String(mimeType ?? ''));

const toSafeAsciiFilename = (name) => String(name ?? 'attachment')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'attachment';

const encodeRfc5987 = (value) => encodeURIComponent(value)
  .replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Hlavička Content-Disposition s ASCII náhradou a původním názvem v UTF-8 (RFC 6266 / 5987).
 * @param {string} filename původní název souboru
 * @param {'inline'|'attachment'} type
 * @returns {string}
 */
export function attachmentContentDisposition(filename, type) {
  const original = String(filename ?? '').trim() || 'attachment';
  return `${type}; filename="${toSafeAsciiFilename(original)}"; filename*=UTF-8''${encodeRfc5987(original)}`;
}
