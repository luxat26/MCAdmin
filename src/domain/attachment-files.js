// =============================================================================
//  Layer 0 Domain: výdej příloh číselníků (fotky lektorů, PDF k workshopům).
//  Veřejně jdou jen obrázky; PDF lektorů jen přes admin s canCatalogs (ADR-003).
// =============================================================================

const PUBLIC_ATTACHMENT_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);

/** Smí se příloha s tímto MIME vydat bez přihlášení? (fotky lektorů pro veřejný program) */
export const isPublicAttachmentMime = (mimeType) => PUBLIC_ATTACHMENT_MIMES.has(String(mimeType ?? ''));

const startsWithBytes = (buf, bytes, offset = 0) => bytes.every((b, i) => buf[offset + i] === b);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

/**
 * Do the first bytes of the file match its declared MIME type? Unknown types never match.
 * @param {Uint8Array} buf @param {string} mimeType @returns {boolean}
 */
export function matchesAttachmentMime(buf, mimeType) {
  switch (mimeType) {
    case 'application/pdf': return startsWithBytes(buf, ascii('%PDF-'));
    case 'image/png': return startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg': return startsWithBytes(buf, [0xff, 0xd8, 0xff]); // SOI + any segment (JFIF, Exif, or none of them)
    case 'image/webp': return startsWithBytes(buf, ascii('RIFF')) && startsWithBytes(buf, ascii('WEBP'), 8);
    default: return false;
  }
}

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
