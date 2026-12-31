// #397: anglická karta (role, jídla, přepínač motivu), entita ve slovníku a ikona stránek.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { kMeals, kt } from '../public/js/kiosk-i18n.js';
import { applyKioskTheme, syncKioskThemeButton } from '../public/js/kiosk-theme.js';
import { renderParticipantCardHtml } from '../public/js/kiosk.js';

test('#397: role v týmu a jídla se na anglické kartě přeloží, česká karta zůstane', () => {
  const card = { first_name: 'Eva', team_role: 'Lektor', meals: 'Pátek (S, O, V), Neděle (O)' };
  const en = renderParticipantCardHtml({ ...card, preferred_lang: 'English' });
  assert.match(en, />Lecturer</);
  assert.match(en, />Friday \(B, L, D\), Sunday \(L\)</);
  assert.match(en, /T-shirt &amp; team/);
  assert.match(renderParticipantCardHtml(card), />Pátek \(S, O, V\), Neděle \(O\)</);
  assert.equal(kMeals('en', 'Standardní'), 'Standard');
  assert.equal(kMeals('en', 'Vlastní text (SOV)'), 'Vlastní text (SOV)');
  assert.equal(kt('cs', 'tshirtTeam'), 'Tričko & tým');
  assert.equal(kt('en', 'tshirtTeam'), 'T-shirt & team');
});

test('#397: popisek přepínače motivu je v jazyce karty i po přepnutí', (t) => {
  const attrs = {};
  const root = {};
  const previous = globalThis.document;
  t.after(() => { globalThis.document = previous; });
  globalThis.document = {
    documentElement: { setAttribute: (k, v) => { root[k] = v; }, removeAttribute: (k) => { delete root[k]; }, getAttribute: (k) => root[k] ?? null },
    getElementById: () => ({ setAttribute: (k, v) => { attrs[k] = v; } }),
  };
  applyKioskTheme('light');
  assert.equal(attrs.title, 'Tmavý režim');
  syncKioskThemeButton('en');
  assert.equal(attrs.title, 'Dark mode');
  applyKioskTheme('dark');
  assert.equal(attrs.title, 'Light mode');
  assert.equal(attrs['aria-label'], 'Light mode');
  syncKioskThemeButton('cs');
  assert.equal(attrs.title, 'Světlý režim');
});

test('#397: každá stránka má vlastní ikonu, takže prohlížeč nežádá /favicon.ico', () => {
  for (const page of ['admin', 'index', 'kiosk', 'lecturer', 'participant']) {
    assert.match(fs.readFileSync(`public/${page}.html`, 'utf8'), /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/, page);
  }
});
