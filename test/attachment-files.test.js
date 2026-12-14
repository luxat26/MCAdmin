import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentContentDisposition, isPublicAttachmentMime } from '../src/domain/attachment-files.js';

test('attachmentContentDisposition: ASCII náhrada a UTF-8 název podle RFC 5987', () => {
  assert.equal(
    attachmentContentDisposition('Přihláška – program.pdf', 'attachment'),
    "attachment; filename=\"Prihlaska_program.pdf\"; filename*=UTF-8''P%C5%99ihl%C3%A1%C5%A1ka%20%E2%80%93%20program.pdf",
  );
  assert.equal(attachmentContentDisposition('osnova.pdf', 'inline'), "inline; filename=\"osnova.pdf\"; filename*=UTF-8''osnova.pdf");
});

test('attachmentContentDisposition: uvozovky, zalomení řádků a apostrofy neproniknou do hlavičky', () => {
  const header = attachmentContentDisposition('a"b\r\nX-Evil: 1\'(c)*.pdf', 'attachment');
  assert.doesNotMatch(header, /[\r\n]/);
  assert.match(header, /^attachment; filename="a_b_X-Evil_1_c_\.pdf"; filename\*=UTF-8''a%22b%0D%0AX-Evil%3A%201%27%28c%29%2A\.pdf$/);
  assert.equal(attachmentContentDisposition('', 'attachment'), "attachment; filename=\"attachment\"; filename*=UTF-8''attachment");
});

test('isPublicAttachmentMime: veřejně jen obrázky (fotky lektorů), PDF ne', () => {
  for (const mime of ['image/webp', 'image/jpeg', 'image/png']) assert.equal(isPublicAttachmentMime(mime), true);
  for (const mime of ['application/pdf', '', 'text/html', 'image/svg+xml']) assert.equal(isPublicAttachmentMime(mime), false);
});
