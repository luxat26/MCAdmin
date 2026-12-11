import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmtpTransport } from '../src/email.js';

test('SMTP transport ověřuje TLS certifikát serveru (#271)', () => {
  const transport = buildSmtpTransport({ smtpUser: 'u@test.local', smtpPass: 'x', smtpPort: 465 });
  assert.notEqual(transport.options.tls?.rejectUnauthorized, false);
  assert.equal(transport.options.host, 'smtp.gmail.com');
  assert.equal(transport.options.secure, true);
  assert.equal(buildSmtpTransport({ smtpPort: 587 }).options.secure, false);
});
