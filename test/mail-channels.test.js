// Odesílací schránky Pošty (Apps Script × SMTP): čisté funkce v src/domain/mail-channels.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeChannels, isSendingConfigured, mergeRelaySettings, replyToOf, resolveRelay, sendMethodOf,
} from '../src/domain/mail-channels.js';

const env = { EMAIL_RELAY_URL: 'https://script.google.com/team', EMAIL_RELAY_SECRET: 'team-secret' };

test('způsob odesílání: uložená volba, jinak Apps Script při nastaveném relay, jinak SMTP', () => {
  assert.equal(sendMethodOf({}, env), 'relay');
  assert.equal(sendMethodOf({}, {}), 'smtp');
  assert.equal(sendMethodOf({ sendMethod: 'smtp' }, env), 'smtp');
  assert.equal(isSendingConfigured({ sendMethod: 'smtp' }, env), false);
  assert.equal(isSendingConfigured({ sendMethod: 'smtp', smtpUser: 'a', smtpPass: 'b' }, {}), true);
  assert.equal(isSendingConfigured({ sendMethod: 'relay' }, {}), false);
});

test('schránka bez vlastního relaye posílá přes další v pořadí, odpovědi podle schránky', () => {
  const cfg = { senderEmail: 'info@x.cz' };
  assert.equal(resolveRelay(cfg, 'lecturers', env).via, 'team');
  assert.equal(resolveRelay(cfg, 'lecturers', env).replyTo, 'info@x.cz');
  assert.equal(replyToOf(cfg, 'team', env), 'info@x.cz');
  const own = { ...cfg, relays: { lecturers: { url: 'https://script.google.com/l', secret: 's' } } };
  assert.equal(resolveRelay(own, 'lecturers', env).via, 'lecturers');
  assert.equal(resolveRelay(own, 'lecturers', env).replyTo, '');
});

test('uložení: maskované heslo zůstane, popis pro UI neobsahuje hesla', () => {
  const merged = mergeRelaySettings(
    { forms: { url: 'https://script.google.com/f', secret: 'stare-heslo' } },
    { forms: { url: 'https://script.google.com/f2', secret: '••••••••', replyTo: 'info@x.cz' } },
  );
  assert.deepEqual(merged.forms, { url: 'https://script.google.com/f2', secret: 'stare-heslo', replyTo: 'info@x.cz' });
  const described = describeChannels({ relays: merged }, env);
  assert.equal(JSON.stringify(described).includes('stare-heslo'), false);
  assert.equal(JSON.stringify(described).includes('team-secret'), false);
  assert.equal(described.forms.hasSecret, true);
  assert.equal(described.team.fromEnv, true);
});
