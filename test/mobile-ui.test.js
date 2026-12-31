import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const MEDIA_TABLET = /@media\s*\(\s*max-width\s*:\s*900px\s*\)\s*\{/;
const MEDIA_PHONE = /@media\s*\(\s*max-width\s*:\s*768px\s*\)\s*\{/;

const readSource = (...parts) => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8').replace(/\r\n/g, '\n');

/** Returns bodies of every `@media` block whose header matches headerPattern, brace-counted. */
function mediaBlocks(css, headerPattern) {
  const re = new RegExp(headerPattern.source, 'g');
  const bodies = [];
  let header;
  while ((header = re.exec(css)) !== null) {
    const start = header.index + header[0].length;
    let depth = 1;
    let i = start;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    bodies.push(css.slice(start, i - 1));
  }
  return bodies;
}

/** Removes every `@media { ... }` block so only unconditional (desktop) CSS remains. */
function stripMediaBlocks(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const next = css.indexOf('@media', i);
    if (next === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, next);
    let j = css.indexOf('{', next) + 1;
    let depth = 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    i = j;
  }
  return out;
}

test('Mobilní UI – bulk výběrová lišta je skrytá pod 768px, ale výběrové checkboxy v tabulce zůstávají viditelné', () => {
  const css = readSource('public', 'css', 'win98.css');
  const phone = mediaBlocks(css, MEDIA_PHONE).join('\n');
  const tablet = mediaBlocks(css, MEDIA_TABLET).join('\n');

  assert.match(phone, /#manualSelectionBar\s*\{[^}]*display\s*:\s*none\s*!important/);
  assert.doesNotMatch(phone, /\.row-select-cell|\.row-select-checkbox/, 'checkbox sloupec v Registracích musí zůstat na mobilu viditelný');
  assert.doesNotMatch(tablet, /\.row-select-cell|\.row-select-checkbox/, 'checkbox sloupec v Registracích musí zůstat na tabletu/mobilu viditelný');
});

test('Mobilní UI – shell používá 100dvh s 100vh fallbackem a scrolluje přes .admin-content-area', () => {
  const mobile = mediaBlocks(readSource('public', 'css', 'win98.css'), MEDIA_TABLET).join('\n');

  const shell = mobile.match(/\.win-window\.main-admin-window[^{]*\{([^}]*)\}/);
  assert.ok(shell, 'mobilní blok musí obsahovat pravidlo pro .win-window.main-admin-window');
  const fallbackAt = shell[1].indexOf('height: 100vh !important;');
  const dvhAt = shell[1].indexOf('height: 100dvh !important;');
  assert.ok(fallbackAt !== -1, 'chybí 100vh fallback pro prohlížeče bez podpory dvh');
  assert.ok(dvhAt > fallbackAt, '100dvh musí následovat za 100vh fallbackem, aby ho přebilo');

  const scroller = mobile.match(/\.win-window\s+\.admin-content-area\s*\{([^}]*)\}/);
  assert.ok(scroller, 'mobilní blok musí udělat z .admin-content-area scroll kontejner');
  assert.match(scroller[1], /overflow-y\s*:\s*auto\s*!important/);
  assert.match(scroller[1], /min-height\s*:\s*0/);
});

test('Mobilní UI – uvolněné výškové stropy pokrývají Poštu, Poštu Live, Servis i Tickety', () => {
  const mobile = mediaBlocks(readSource('public', 'css', 'win98.css'), MEDIA_TABLET).join('\n');

  assert.match(mobile, /\.email-subtab-panel/);
  assert.match(mobile, /\.live-mail-subtab-panel/);
  assert.match(mobile, /#view-service\s*>\s*div/);
  assert.match(mobile, /#view-tickets\s*>\s*div/);
  assert.match(mobile, /\.admin-content-area\s+\.view-panel\s*\{[^}]*height\s*:\s*auto\s*!important/);
});

test('Mobilní UI – vnější i vnitřní strop modalu se uvolňuje na stejném breakpointu', () => {
  const css = readSource('public', 'css', 'win98.css');
  const phone = mediaBlocks(css, MEDIA_PHONE).join('\n');
  const tablet = mediaBlocks(css, MEDIA_TABLET).join('\n');

  // Vnější rám okna (max-height: 90vh z inline <style> v admin.html) i vnitřní
  // strop formuláře musí padnout naráz, jinak obsah vyteče mimo Win98 rám.
  assert.match(phone, /\.win-window\.modal-content-window[^{]*\{[^}]*max-height\s*:\s*none\s*!important/);
  assert.match(phone, /#recordEditForm\s+\.win-tab-body\s*\{[^}]*max-height\s*:\s*none\s*!important/);
  assert.match(phone, /\.win-modal-backdrop:not\(\.fullscreen-modal-backdrop\)\s*\{[^}]*overflow-y\s*:\s*auto/);

  assert.doesNotMatch(tablet, /#recordEditForm/, 'uvolnění modalu nesmí platit dřív než uvolnění jeho rámu');
  assert.doesNotMatch(tablet, /\.win-modal-backdrop/, 'scroll backdropu nesmí platit dřív než uvolnění rámu modalu');
});

test('Mobilní UI – desktop zůstává 1:1, žádné mobilní pravidlo neuniklo mimo @media', () => {
  const desktopOnly = stripMediaBlocks(readSource('public', 'css', 'win98.css'));

  assert.doesNotMatch(desktopOnly, /dvh/, 'dynamické viewport jednotky nesmí platit na desktopu');

  // Každý selektor, kterým mobilní bloky uvolňují výšky nebo přepínají scroll.
  // Únik kteréhokoli z nich mimo @media by rozbil desktopový layout.
  const mobileOnlySelectors = [
    '#manualSelectionBar',
    '.row-select-cell',
    '.win-window .admin-content-area',
    '.admin-content-area .view-panel',
    '.email-subtab-panel',
    '.live-mail-subtab-panel',
    '#view-service > div',
    '#view-tickets > div',
    '#tableContainer',
    '.win-modal-backdrop:not(',
    '#recordEditForm'
  ];
  for (const selector of mobileOnlySelectors) {
    assert.ok(!desktopOnly.includes(selector), `selektor ${selector} nesmí platit mimo @media`);
  }
});

test('Mobilní UI – servisní okno zalamuje dlouhé hodnoty (#440)', () => {
  const css = readSource('public', 'css', 'win98.css');
  const mobile = mediaBlocks(css, MEDIA_TABLET).join('\n');
  assert.match(mobile, /#serviceWindow \.win-fieldset[^{]*\{[^}]*min-width: 0/);
  assert.match(mobile, /#srvFbDetailPane[^{]*\{[^}]*overflow-wrap: anywhere/);
  assert.match(mobile, /#driveStatusText[^{]*\{[^}]*overflow-wrap: anywhere/);
  assert.match(mobile, /#srvDetailMeta[^{]*\{[^}]*white-space: normal/);
});

test('Mobilní UI – Číselníky a Tiskárna se vejdou na šířku a pravidla neplatí na desktopu (#416)', () => {
  const css = readSource('public', 'css', 'win98.css');
  const mobile = mediaBlocks(css, MEDIA_TABLET).join('\n');
  const rules = [...mobile.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selectors, body]) => ({ selectors: selectors.split(',').map((s) => s.trim()), body }));
  const has = (selector, declaration) => rules.some((r) => r.selectors.includes(selector) && r.body.includes(declaration));

  for (const [selector, declaration] of [
    ['.catalogs-item', 'flex-shrink: 0'],
    ['.catalogs-new', 'flex-shrink: 0'],
    ['.catalogs-toolbar .win-select', 'max-width: 100%'],
    ['.catalogs-toolbar .win-input', 'max-width: 100%'],
    ['#importEditionSource', 'max-width: 100%'],
    ['.catalogs-status', 'flex-wrap: wrap'],
    ['.catalog-dialog-foot', 'flex-wrap: wrap'],
    ['.ws-detail-section', 'min-width: 0'],
    ['.catalog-dialog-body > .win-fieldset', 'min-width: 0'],
    ['.ws-detail-card-head > div', 'overflow-wrap: anywhere'],
    ['.catalog-warn', 'overflow-wrap: anywhere'],
    ['.catalog-meal-scroll', 'overflow-x: auto'],
    ['#printContent', 'overflow-wrap: break-word'],
    ['#printContent .ws-log-table td', 'white-space: normal']
  ]) assert.ok(has(selector, declaration), `${selector} musí mít na mobilu ${declaration}`);

  const desktopOnly = stripMediaBlocks(css);
  for (const selector of ['.catalog-meal-scroll', '#importEditionSource', '#catalogEditRowBtn', '.catalogs-toolbar .win-select']) {
    assert.ok(!desktopOnly.includes(selector), `selektor ${selector} nesmí platit mimo @media`);
  }
});

test('Mobilní UI – desktopová JS logika hromadného výběru zůstala nedotčená', () => {
  const gridJs = readSource('public', 'js', 'admin', 'windows', 'registrations-grid.js');
  const selectionJs = readSource('public', 'js', 'admin', 'windows', 'registrations-selection.js');

  assert.match(selectionJs, /bar\.style\.display = count > 0 \? 'flex' : 'none'/);
  assert.match(gridJs, /<th class="row-select-cell"/);
  assert.match(gridJs, /<td class="row-select-cell"/);

  // Skrytí na mobilu je čistě v CSS – updateManualSelectionUI nesmí větvit podle viewportu.
  const fnStart = selectionJs.indexOf('function updateManualSelectionUI');
  assert.ok(fnStart >= 0, 'updateManualSelectionUI musí být v registrations-selection.js');
  const fn = selectionJs.slice(fnStart);
  const body = fn.slice(0, fn.indexOf('\n}\n') + 2);
  assert.doesNotMatch(body, /matchMedia|innerWidth/, 'viewport se nesmí detekovat v JS');
});

test('Mobilní UI – cache-buster admin.html bumpnutý', () => {
  const adminVersion = Number(readSource('public', 'admin.html').match(/win98\.css\?v=(\d+)/)[1]);

  assert.ok(adminVersion >= 39, `admin.html musí mít win98.css?v >= 39, má ${adminVersion}`);
});

test('Mobilní UI – úzké Registrace a Sloupce a filtry se nezkracují (#405)', () => {
  const css = readSource('public', 'css', 'win98.css');
  const phone = mediaBlocks(css, MEDIA_PHONE).join('\n');
  const tablet = mediaBlocks(css, MEDIA_TABLET).join('\n');
  const admin = readSource('public', 'admin.html');

  assert.match(tablet, /\.win-dropdown-menu\s*\{[^}]*right\s*:\s*0/);
  assert.match(tablet, /\.win-hover-tooltip\s*\{[^}]*max-width\s*:\s*calc\(100vw\s*-\s*24px\)/);
  assert.match(tablet, /\.win-range-track\s*\{[^}]*overflow\s*:\s*hidden/);
  assert.match(tablet, /\[id\^="colFilterBtn_"\]\s*\{[^}]*text-overflow\s*:\s*ellipsis/);
  assert.match(phone, /#colChecklistModal\s*\{[^}]*max-height\s*:\s*none\s*!important/);
  assert.match(phone, /#tableContainer \+ div\s*\{[^}]*flex-wrap\s*:\s*wrap/);
  assert.match(admin, /win98\.css\?v=5[7-9]/);
});

test('Mobilní UI – Pošta, statistika, platby a kiosek se nezalamují mimo šířku (#426)', () => {
  const css = readSource('public', 'css', 'win98.css');
  const tablet = mediaBlocks(css, MEDIA_TABLET).join('\n');
  const phone = mediaBlocks(css, MEDIA_PHONE).join('\n');
  const admin = readSource('public', 'admin.html');

  for (const selector of ['#view-stats .win-fieldset', '#view-email .win-fieldset', '#view-live-mail .win-fieldset', '#view-payments .win-fieldset']) {
    assert.match(tablet, new RegExp(selector.replace(/[.#]/g, '\\$&') + '[^{]*\\{[^}]*min-width\\s*:\\s*0'));
  }
  for (const selector of ['.kiosk-link-row', '.email-recipient-toolbar', '.email-test-actions', '.smtp-preset-row', '.smtp-password-row', '.stats-toolbar', '.email-template-name-row', '.live-mail-template-name-row', '.email-history-detail-head']) {
    assert.match(tablet, new RegExp(selector.replace(/[.#]/g, '\\$&') + '[^{]*\\{[^}]*flex-wrap\\s*:\\s*wrap'));
  }
  assert.match(tablet, /#kioskWebNfcToggleBtn\s*\{[^}]*flex:\s*1 1 100% !important/);
  assert.match(tablet, /\.email-history-split\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(tablet, /\.pay-assign-info\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(phone, /\.stats-bar-label\s*\{[^}]*width:\s*auto/);
  assert.match(phone, /\.stats-bar-val\s*\{[^}]*width:\s*auto/);
  assert.match(admin, /win98\.css\?v=5[7-9]/);
});
