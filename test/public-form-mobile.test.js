// The public form (/f/:slug) on narrow phones (#386): step bar, meals, footer, summary and long texts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderWizardStepView, centerActiveStep } from '../public/js/participant/wizard-ui.js';
import { changeWizardStep, getWizardState, resetForAnotherRegistration } from '../public/js/participant.js';
import { withEdition, withPage } from './helpers/participant-page.js';

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('public/css/participant.css');

/** The body of `@media (max-width: <px>px)` up to its closing brace in the first column. */
const media = (px) => {
  const [, body] = css.match(new RegExp(`\\n@media \\(max-width: ${px}px\\) \\{\\n([\\s\\S]*?)\\n\\}`)) || [];
  assert.ok(body, `chybí @media ${px}px`);
  return body;
};
const withoutMedia = css.replace(/\n@media [^\n]*\{\n[\s\S]*?\n\}/g, '');

/** A step bar 300 px wide with pills of 120 px; positions follow scrollLeft like in a browser. */
function withStepBar(run) {
  const original = { document: globalThis.document, window: globalThis.window };
  const BAR = { left: 10, width: 300 };
  const PILL = 120;
  const calls = [];
  let html = '';
  let scrollLeft = 0;
  const count = () => (html.match(/class="step-indicator/g) || []).length;
  const maxScroll = () => Math.max(0, count() * PILL - BAR.width);
  const activeIndex = () => [...html.matchAll(/class="step-indicator ([a-z]*)"/g)].findIndex(([, state]) => state === 'active');
  const bar = {
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; scrollLeft = 0; },
    get scrollLeft() { return scrollLeft; },
    set scrollLeft(v) { scrollLeft = Math.min(maxScroll(), Math.max(0, v)); },
    getBoundingClientRect: () => BAR,
    querySelector: (sel) => (sel === '.step-indicator.active' && activeIndex() >= 0 ? {
      getBoundingClientRect: () => ({ left: BAR.left + activeIndex() * PILL - scrollLeft, width: PILL }),
      scrollIntoView() { calls.push('scrollIntoView'); },
      focus() { calls.push('focus'); },
    } : null),
  };
  const other = {};
  globalThis.document = { getElementById: (id) => (id === 'stepsProgressBar' ? bar : (other[id] ??= { style: {} })) };
  globalThis.window = { scrollTo() { calls.push('scrollTo'); }, scrollBy() { calls.push('scrollBy'); } };
  const pill = () => { const left = activeIndex() * PILL - scrollLeft; return [left, left + PILL]; };
  try { run({ bar, pill, calls, BAR }); } finally { Object.assign(globalThis, original); }
}

const steps = () => ['Osobní údaje', 'Ubytování', 'Strava', 'Workshopy', 'Platba & tričko', 'Dokončení']
  .map((title) => ({ title, element: { style: {}, classList: { add() {}, remove() {} } } }));

test('#386 aktivní krok je po každém překreslení celý v liště, stránka se neposune a fokus zůstane', () => {
  withStepBar(({ bar, pill, calls, BAR }) => {
    for (const i of [0, 1, 2, 3, 4, 5, 2, 5, 0]) {
      renderWizardStepView({ wizardSteps: steps(), currentStepIndex: i });
      const [left, right] = pill();
      assert.ok(left >= 0 && right <= BAR.width, `krok ${i + 1}: ${left}–${right}`);
    }
    renderWizardStepView({ wizardSteps: steps(), currentStepIndex: 5 });
    bar.scrollLeft = 0; // e.g. the phone was turned
    centerActiveStep();
    assert.ok(pill()[1] <= BAR.width);
    assert.deepEqual(calls, []);
  });
  assert.match(read('public/js/participant.js'), /addEventListener\('resize', centerActiveStep\)/);
});

/** Gives the real page a step bar like in Chromium: no size while the form is hidden, but the offset is kept over a redraw. */
function layOutStepBar(document) {
  const BAR = { left: 10, width: 300 };
  const PILL = 120;
  const bar = document.getElementById('stepsProgressBar');
  const isShown = () => document.getElementById('activeFormView').style.display === 'block';
  const pills = () => bar.querySelectorAll('.step-indicator');
  let offset = 0;
  Object.defineProperty(bar, 'scrollLeft', {
    get: () => offset,
    set: (v) => { if (isShown()) offset = Math.min(Math.max(0, pills().length * PILL - BAR.width), Math.max(0, v)); },
  });
  bar.getBoundingClientRect = () => (isShown() ? BAR : { left: 0, width: 0 });
  const find = bar.querySelector.bind(bar);
  const placed = (pill) => ({ left: BAR.left + pills().indexOf(pill) * PILL - offset, width: PILL });
  bar.querySelector = (sel) => {
    const pill = find(sel);
    if (pill) pill.getBoundingClientRect = () => (isShown() ? placed(pill) : { left: 0, width: 0 });
    return pill;
  };
  return () => {
    const { left } = placed(find('.step-indicator.active'));
    return left >= BAR.left && left + PILL <= BAR.left + BAR.width;
  };
}

test('#386 po „Nová přihláška“ je krok 1 v liště vidět, i když se lišta překreslila skrytá', async () => {
  await withEdition({}, async (ctx) => {
    await withPage(ctx, async ({ document }) => {
      const isActiveVisible = layOutStepBar(document);
      const last = getWizardState().stepCount - 1;
      assert.ok(last >= 4);
      for (let i = 0; i < last; i += 1) {
        changeWizardStep(1);
        assert.ok(isActiveVisible(), `krok ${i + 2}`);
      }
      assert.ok(document.getElementById('stepsProgressBar').scrollLeft > 0);
      document.getElementById('activeFormView').style.display = 'none'; // the confirmation replaced the form
      await resetForAnotherRegistration();
      assert.equal(getWizardState().currentStepIndex, 0);
      assert.ok(isActiveVisible(), 'krok 1 po nové přihlášce');
    });
  });
});

test('#386 mobilní rozvržení je jen v @media a sdílené třídy nemění lektorský portál', () => {
  const tablet = media(600);
  const phone = media(440);
  assert.match(tablet, /#mainContainer \.fields-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(tablet, /\.lg-steps-footer \{[^}]*flex-wrap: wrap/);
  assert.match(tablet, /\.acc-room-header-main \{ flex-wrap: wrap/);
  assert.match(tablet, /\.acc-house-tile-meta \{ flex-wrap: wrap/);
  assert.match(phone, /#mainContainer \.meal-picker-row \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(phone, /#mainContainer \.meal-picker-cell \{ flex-direction: column/);
  assert.match(phone, /\.lg-step-counter \{ order: -1; width: 100%/);
  assert.match(phone, /#mainContainer \.reg-summary-row \{ flex-direction: column/);
  for (const line of phone.split('\n')) assert.match(line, /^ {2}(#mainContainer|\.lg-step)/, 'pravidla jen pro /f/:slug');
  assert.doesNotMatch(withoutMedia, /\.lg-steps-footer \{[^}]*flex-wrap|\.lg-step-counter \{[^}]*order|\.reg-summary-row \{[^}]*flex-direction|\.meal-picker-cell \{[^}]*flex-direction/);
  assert.match(read('public/participant.html'), /id="mainContainer"/);
  assert.doesNotMatch(read('public/lecturer.html'), /id="mainContainer"/);
});

test('#386 dlouhý text bez mezer se zalomí uvnitř karty', () => {
  assert.match(withoutMedia, /#mainContainer \{ overflow-wrap: break-word; \}/);
  assert.match(withoutMedia, /#mainContainer :is\(\.checkbox-card-text, \.reg-summary-val\) \{ min-width: 0; \}/);
  assert.match(withoutMedia, /#mainContainer :is\(\.ws-badge, \.card-unlimited \.btn\) \{ max-width: 100%; overflow-wrap: anywhere; \}/);
  assert.match(withoutMedia, /\.lg-select-option-label \{[^}]*min-width: 0; overflow-wrap: break-word/);
});

test('#386 obě tlačítka odeslání mají stejný popisek ve stránce i po neúspěšném odeslání', () => {
  const labels = [...read('public/participant.html').matchAll(/<button type="submit"[^>]*>([^<]*)</g)].map(([, text]) => text);
  assert.deepEqual(labels, ['Odeslat přihlášku', 'Odeslat přihlášku']);
  assert.equal(read('public/js/participant.js').match(/textContent = 'Odeslat přihlášku'/g).length, 2);
});

test('#388 kroky průvodce jsou tlačítka, aktivní má aria-current a po překreslení drží fokus', () => {
  withStepBar(({ bar }) => {
    renderWizardStepView({ wizardSteps: steps(), currentStepIndex: 1 });
    assert.equal(bar.innerHTML.match(/<button type="button" class="step-indicator/g).length, 6);
    assert.equal(bar.innerHTML.match(/aria-current="step"/g).length, 1);
    assert.match(bar.innerHTML, /class="step-indicator active" aria-current="step"/);
  });
});

test('#388 #387 dotykové cíle a výška seznamu pokojů se mění jen na malých displejích', () => {
  const tablet = media(600);
  assert.match(tablet, /\.ws-cards-toggle-btn, \.ws-cards-mode-btn, \.ws-card-choose-btn, \.lg-theme-btn, \.step-indicator, \.lg-date-trigger-btn \{ min-height: 44px; \}/);
  assert.match(read('public/css/participant.css'), /@media \(max-width: 600px\), \(max-height: 500px\) \{\s*\.acc-rooms-canvas \{ max-height: 55vh; \}/);
  assert.match(withoutMedia, /\.lg-calendar-popover \{[^}]*max-height: var\(--lg-pop-max-h, 360px\); overflow-y: auto;/);
});
