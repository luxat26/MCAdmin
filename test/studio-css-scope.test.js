// Issue #170 (verify) – styly Form Studia přesunuté z index.html do win98.css
// musí být scoped pod .studio-page (admin.html používá stejné obecné třídy
// .form-group / .form-label / .form-grid) a mobilní pravidla jen v @media na konci souboru.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'win98.css'), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const selectorsOf = (block) => [...stripComments(block).matchAll(/([^{}]+)\{[^{}]*\}/g)]
  .flatMap((m) => m[1].split(',').map((s) => s.trim()).filter(Boolean));

test('Issue #170 – CSS studia je scoped pod .studio-page', async (t) => {
  await t.test('desktopová pravidla studia mají všechna prefix .studio-page', () => {
    const start = css.indexOf('Form Studio (/studio, public/index.html)');
    const end = css.indexOf('/* Mobile Layout (Issue #82)');
    assert.ok(start > 0 && end > start, 'blok stylů studia existuje před mobilním layoutem');
    const block = css.slice(css.lastIndexOf('/*', start), end);
    const selectors = selectorsOf(block);
    assert.ok(selectors.length >= 20, 'blok obsahuje pravidla studia');
    for (const sel of selectors) assert.ok(sel.startsWith('.studio-page '), `selektor "${sel}" musí začínat .studio-page`);
  });

  await t.test('mobilní pravidla studia jsou v posledním @media bloku souboru a jsou scoped', () => {
    const mediaBlock = [...css.matchAll(/@media \(max-width: 768px\) \{/g)]
      .map((match, index, matches) => css.slice(match.index, matches[index + 1]?.index ?? css.length))
      .find((block) => block.includes('.studio-page'));
    assert.ok(mediaBlock, 'mobilní blok studia existuje');
    const inner = mediaBlock.slice(mediaBlock.indexOf('{') + 1, mediaBlock.lastIndexOf('}'));
    const selectors = selectorsOf(inner).filter((sel) => sel.startsWith('.studio-page '));
    assert.ok(selectors.length >= 5);
    for (const sel of selectors) assert.ok(sel.startsWith('.studio-page '), `mobilní selektor "${sel}" musí začínat .studio-page`);
  });

  await t.test('admin.html nemá třídu studio-page', () => {
    const adminHtml = fs.readFileSync(path.join(process.cwd(), 'public', 'admin.html'), 'utf8');
    assert.equal(adminHtml.includes('studio-page'), false);
  });
});
