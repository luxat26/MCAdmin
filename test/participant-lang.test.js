// Jazyk účastníka CS/EN (TODOLIST P3): pole na přihlášce, anglická karta /kiosk a zvýrazněný odkaz pro angličtinu.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FIELDS } from '../src/fields.js';
import { KIOSK_PUBLIC_FIELDS } from '../src/db/repos/kiosk.repo.js';
import { normalizeKioskLinks } from '../src/domain/kiosk-links.js';
import { escapeHtml, kioskState, renderParticipantCardHtml } from '../public/js/kiosk.js';
import { kioskLang, kt, kv, kDayPart } from '../public/js/kiosk-i18n.js';
import { renderKioskLinksHtml } from '../public/js/kiosk-links.js';
import { kioskDayBannerText } from '../public/js/kiosk-day.js';
import { kioskOfflineBannerText } from '../public/js/kiosk-offline.js';
import { renderKioskLiveMessagesHtml } from '../public/js/kiosk-live-mail.js';

const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const baseCard = {
  id: 7, seq_id: 12, first_name: 'John', last_name: 'Smith', participant_group: 'Účastník', ticket_type: 'Standard',
  payment_status: 'Čeká na platbu', accommodation_house: '', accommodation_bed: '', stay_dates: '', diet: '',
  meals: '', tshirt_wanted: 'Ano', tshirt_size: 'M', tshirt_color: 'Černá', ws_block1: 'Zpěv',
  workshop_group: 'Skupina 1', small_group_pref: 'Ne',
  workshop_details: { ws_block1: { label: 'Zpěv', day: 'Pátek', part: 'dopoledne', time: '9:00', whatToBring: 'Bible' } },
  quick_links: [
    { label: 'Registrovna', icon: '📝', url: 'https://example.org/reg' },
    { label: 'Linkstream', icon: '🎧', url: 'https://example.org/live', en: true },
  ],
};

test('Pole preferred_lang: výběr Čeština / English, ve výchozím stavu vypnuté, na veřejné kartě kiosku', () => {
  const field = FIELDS.find((f) => f.key === 'preferred_lang');
  assert.ok(field, 'pole existuje');
  assert.equal(field.type, 'select');
  assert.deepEqual(field.options, ['Čeština', 'English']);
  assert.equal(field.defaultEnabled, false);
  assert.match(field.label, /Preferred language/, 'výběr vykresluje label – dvojjazyčný text musí být v něm');
  assert.ok(KIOSK_PUBLIC_FIELDS.includes('preferred_lang'));
});

test('kiosk-i18n: jazyk z karty, texty, pevné hodnoty a dny', () => {
  assert.equal(kioskLang({ preferred_lang: 'English' }), 'en');
  assert.equal(kioskLang({ preferred_lang: 'en' }), 'en');
  assert.equal(kioskLang({ preferred_lang: 'Čeština' }), 'cs');
  assert.equal(kioskLang({}), 'cs');
  assert.equal(kioskLang(null), 'cs');
  assert.equal(kt('en', 'accommodation'), 'Accommodation');
  assert.equal(kt('cs', 'accommodation'), 'Ubytování');
  assert.equal(kt('en', 'returnIn', { seconds: 5 }), 'Back in 5 s');
  assert.equal(kv('en', 'Ano'), 'Yes');
  assert.equal(kv('en', 'Čeká na platbu'), 'Awaiting payment');
  assert.equal(kv('en', 'Vegetarián'), 'Vegetarián', 'obsah organizátorů zůstává');
  assert.equal(kv('cs', 'Ano'), 'Ano');
  assert.equal(kDayPart('en', 'Pátek dopoledne 1. část (Blok 1)'), 'Friday morning part 1 (Block 1)');
  assert.equal(kv('en', 'Skupina 2'), 'Group 2');
  assert.equal(kv('en', 'Jsem účastník MC (přijedu na celou dobu)'), 'MC participant (whole event)');
  assert.equal(kv('en', 'Zelené'), 'Green');
  assert.equal(kv('en', 'Vegetariánská/Veganská'), 'Vegetarian/Vegan');
  assert.equal(kv('en', 'Sobotár'), 'Saturday only');
  assert.equal(kv('en', 'Zpráva z MC 2026'), 'Message from MC 2026');
  assert.equal(kv('cs', 'Zpráva z MC 2026'), 'Zpráva z MC 2026');
  assert.equal(kDayPart('cs', 'Pátek dopoledne'), 'Pátek dopoledne');
});

test('Karta /kiosk: anglicky pro English, česky beze změny pro ostatní', () => {
  const prevState = { ...kioskState };
  try {
    Object.assign(kioskState, { isDirectPassMode: false, showAllDays: false, offlineSavedAt: null });
    const en = renderParticipantCardHtml({ ...baseCard, preferred_lang: 'English' });
    for (const text of ['Accommodation', 'Meals', 'Workshops', 'Time block', 'Not checked in', 'Payment: Awaiting payment', 'Next participant', 'Friday morning', 'Bring: Bible', 'Yes (M, Black)', 'Participant', 'Workshops (Group 1)', '<td>No</td>']) {
      assert.ok(en.includes(text), `EN karta obsahuje „${text}“`);
    }
    for (const text of ['Ubytování', 'Strava', 'Časový blok', 'Další účastník', 'Nepřítomen', 'Skupina 1', 'Černá']) {
      assert.ok(!en.includes(text), `EN karta neobsahuje „${text}“`);
    }
    assert.match(en, /lang="en"/);
    assert.ok(en.indexOf('Linkstream') < en.indexOf('Registrovna'), 'EN odkaz je první');
    assert.match(en, /kiosk-quick-link is-highlight"[^>]*>\s*<span aria-hidden="true">🎧/);

    const cs = renderParticipantCardHtml({ ...baseCard, preferred_lang: 'Čeština' });
    for (const text of ['Ubytování', 'Strava', 'Časový blok', 'Další účastník', 'Nepřítomen', 'Platba: Čeká na platbu', 'Pátek dopoledne']) {
      assert.ok(cs.includes(text), `CS karta obsahuje „${text}“`);
    }
    assert.ok(!cs.includes('is-highlight') && cs.indexOf('Registrovna') < cs.indexOf('Linkstream'), 'CS karta: pořadí odkazů beze změny');
    assert.doesNotMatch(cs, /lang="en"/);
  } finally {
    Object.assign(kioskState, prevState);
  }
});

test('Odkazy kiosku: příznak en se uloží jen jako true, render escapuje a CS nic nezvýrazní', () => {
  assert.deepEqual(normalizeKioskLinks([
    { label: 'Linkstream', url: 'https://example.org/live', icon: '🎧', en: true },
    { label: 'Registrovna', url: 'https://example.org/reg', icon: '📝', en: 'yes' },
  ]), [
    { label: 'Linkstream', icon: '🎧', url: 'https://example.org/live', en: true },
    { label: 'Registrovna', icon: '📝', url: 'https://example.org/reg' },
  ]);
  const links = [{ label: 'A', url: 'https://a.cz' }, { label: '<b>B</b>', url: 'https://b.cz', en: true }];
  assert.ok(!renderKioskLinksHtml(links, escapeHtml).includes('is-highlight'));
  const en = renderKioskLinksHtml(links, escapeHtml, { lang: 'en' });
  assert.ok(en.indexOf('&lt;b&gt;B') < en.indexOf('>A<'), 'zvýrazněný odkaz první');
  assert.match(en, /aria-label="Useful links"/);
  assert.match(read('public/js/admin/windows/nfc-links-modal.js'), /data-field="en"/);
  assert.match(read('public/css/kiosk.css'), /\.kiosk-quick-link\.is-highlight/);
});

test('Pomocné texty karty v angličtině: proužek dne, offline a vzkazy', () => {
  assert.equal(kioskDayBannerText({ date: '2027-03-26', day: 'Pátek' }, { today: '2027-03-26', lang: 'en' }), '📅 Today · Friday 26 Mar');
  assert.equal(kioskDayBannerText({ date: '2027-03-26', day: 'Pátek' }, { today: '2027-03-25', showAll: true, lang: 'en' }), '🗓️ Rest of the event from 26 Mar');
  assert.equal(kioskDayBannerText({ date: '2027-03-26', day: 'Pátek' }, { today: '2027-03-26' }), '📅 Dnes · Pátek 26. 3.');
  const now = new Date(2027, 2, 26, 15, 0);
  assert.equal(kioskOfflineBannerText(new Date(2027, 2, 26, 14, 5).toISOString(), now, 'en'), 'Offline – data as of 14:05');
  assert.equal(kioskOfflineBannerText(new Date(2027, 2, 26, 14, 5).toISOString(), now), 'Offline – data k 14:05');
  assert.equal(kioskOfflineBannerText(new Date(2027, 2, 25, 14, 5).toISOString(), now, 'en'), 'Offline – data as of 25 Mar 14:05');
  const inbox = renderKioskLiveMessagesHtml({ preferred_lang: 'English', kiosk_message: 'Hi', live_messages: [] }, escapeHtml);
  assert.match(inbox, /Personal message from the organizers/);
  // Server always sends a subject; its Czech default is translated, an organizer's own subject stays
  const serverMsgs = [
    { id: 2, subject: 'Osobní vzkaz od organizátorů', body: 'Come to the info desk', sent_at: '' },
    { id: 1, subject: 'Změna místnosti', body: 'B2', sent_at: '' },
  ];
  const enInbox = renderKioskLiveMessagesHtml({ preferred_lang: 'English', live_messages: serverMsgs }, escapeHtml);
  assert.match(enInbox, /📡 Personal message from the organizers/);
  assert.match(enInbox, /Older messages \(1\)/);
  assert.match(enInbox, /Změna místnosti/);
  assert.match(renderKioskLiveMessagesHtml({ live_messages: serverMsgs }, escapeHtml), /📡 Osobní vzkaz od organizátorů/);
});

test('kiosk.js rozdělen: karta v kiosk-card.js, oba moduly pod 600 řádků', () => {
  assert.ok(read('public/js/kiosk.js').split('\n').length < 450);
  assert.ok(read('public/js/kiosk-card.js').split('\n').length < 600);
  assert.match(read('public/js/kiosk-staff.js'), /from '\.\/kiosk\.js'/, 'kiosk.html načítá kiosk.js přes kiosk-staff.js');
});
