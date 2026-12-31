import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = async (name) => readFile(`public/js/admin/windows/${name}`, 'utf8');

test('Issue #428: historie chrání detail před odpovědí starší kampaně', async () => {
  for (const name of ['email-history.js', 'live-mail-history.js']) {
    const code = await source(name);
    assert.match(code, /DetailLoadSeq/);
    assert.match(code, /if \(detailLoadSeq !== .*DetailLoadSeq\) return/);
    assert.match(code, /isDeleting.*History/);
  }
});

test('Issue #428: šablony mají aktivní řádek, zámek mutace a uklidí pending výběr', async () => {
  const email = await source('email.js');
  const live = await source('live-mail.js');
  assert.match(email, /classList\.add\('active'\)/);
  assert.match(email, /finally \{\n\s+pendingTemplateKey = ''/);
  assert.match(email, /isEmailTemplateMutating/);
  assert.match(live, /isLiveMailTemplateMutating/);
  assert.match(email, /clearTimeout\(emailProgressHideTimer\)/);
  assert.match(live, /clearTimeout\(liveMailProgressHideTimer\)/);
});
