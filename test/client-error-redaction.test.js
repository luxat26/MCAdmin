// #439: Lineární O(n) odstranění citlivých query parametrů (?token=, ?uid=, ?q=...) z error reportů.
import test from 'node:test';
import assert from 'node:assert/strict';

let reporterImportSeq = 0;

function installWindow(t, fetchImpl = null) {
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const listeners = new Map();
  const sent = [];

  globalThis.window = {
    location: { pathname: '/lektori', href: 'https://mc.example.cz/lektori?token=PAGE_SECRET' },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/api/client-error')) {
      sent.push({ url: u, opts, body: opts.body ? JSON.parse(opts.body) : null });
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (fetchImpl) return fetchImpl(u, opts);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  t.after(() => {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  });
  return {
    sent,
    emit: (type, event) => (listeners.get(type) || []).forEach((fn) => fn(event)),
  };
}

test('#439: client-error-reporter odstraní query parametry (Chrome, Firefox/Safari, email v hlavičce stacku)', async (t) => {
  const { sent, emit } = installWindow(t);
  await import(`../public/js/client-error-reporter.js?v=${++reporterImportSeq}`);

  emit('error', {
    message: 'Selhalo načtení https://mc.example.cz/lektori?token=MSG_SECRET&uid=04:12:34:56',
    filename: 'https://mc.example.cz/lektori?token=SECRET123',
    lineno: 42,
    colno: 10,
    error: {
      stack: [
        'Error: user@example.cz on https://mc.example.cz/kiosk?uid=04:12:34:56',
        '    at render (https://mc.example.cz/lektori?token=SECRET123:42:10)',
        '    at scan (https://mc.example.cz/kiosk?uid=NFC999&mode=1:12:5)',
        "    at quote (https://mc.example.cz/lektori?a='1)&token=UNENC_SECRET:7:8)",
        'render@https://mc.example.cz/lektori?token=FF_SECRET1:42:10',
        '@https://mc.example.cz/lektori?token=FF_SECRET2:42:10',
        'scan@https://mc.example.cz/kiosk?uid=04:12:34:56:12:5',
        'fn@/lektori?token=FF_SECRET3:42:10',
        'fn@kiosk.js?v=1&token=FF_SECRET4:42:10',
        'fn@public/kiosk.js?v=1&token=FF_SECRET5:42:10',
      ].join('\n'),
    },
  });

  emit('error', {
    message: 'Fallback filename error',
    filename: 'https://mc.example.cz/kiosk?uid=04:12:34:56',
    lineno: 42,
    colno: 10,
  });

  emit('unhandledrejection', {
    reason: {
      message: 'Failed https://mc.example.cz/lektori?token=SECRET456',
      stack: 'Error: user@example.cz on https://mc.example.cz/kiosk?uid=04:12:34:56\nrender@https://mc.example.cz/lektori?token=FF_SECRET:42:10',
    },
  });

  assert.equal(sent.length, 3);
  const allJson = JSON.stringify(sent);
  for (const secret of [
    'MSG_SECRET', '04:12:34:56', '34:56', 'SECRET123', 'NFC999', 'UNENC_SECRET',
    'FF_SECRET1', 'FF_SECRET2', 'FF_SECRET3', 'FF_SECRET4', 'FF_SECRET5', 'FF_SECRET',
    'SECRET456', 'PAGE_SECRET',
  ]) {
    assert.equal(allJson.includes(secret), false, `payload nesmí obsahovat ${secret}: ${allJson}`);
  }
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/lektori:42:10/);
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/kiosk:12:5/);
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/lektori:7:8/);
  assert.match(sent[0].body.stack, /render@https:\/\/mc\.example\.cz\/lektori:42:10/);
  assert.match(sent[0].body.stack, /@https:\/\/mc\.example\.cz\/lektori:42:10/);
  assert.match(sent[0].body.stack, /scan@https:\/\/mc\.example\.cz\/kiosk:12:5/);
  assert.match(sent[0].body.stack, /fn@\/lektori:42:10/);
  assert.match(sent[0].body.stack, /fn@kiosk\.js:42:10/);
  assert.match(sent[0].body.stack, /fn@public\/kiosk\.js:42:10/);
  assert.match(sent[1].body.stack, /^https:\/\/mc\.example\.cz\/kiosk:42:10$/);
  assert.match(sent[2].body.stack, /render@https:\/\/mc\.example\.cz\/lektori:42:10/);
});

test('#439: admin/core/api.js redactUrlQuery (O(n), prefixy, podadresáře, velká písmena), window.error, reportClientTrouble i apiFetch 5xx', async (t) => {
  const apiCalls = [];
  const { sent, emit } = installWindow(t, async (u) => {
    apiCalls.push(u);
    return { ok: false, status: 500, json: async () => ({ error: 'Internal' }) };
  });

  const apiMod = await import(`../public/js/admin/core/api.js?v=${++reporterImportSeq}`);
  assert.equal(typeof apiMod.redactUrlQuery, 'function', 'api.js musí exportovat redactUrlQuery');

  const cases = [
    ['https://mc.example.cz/lektori?token=SECRET:12:3', { preserveLineCol: true }, 'https://mc.example.cz/lektori:12:3'],
    ['render@https://mc.example.cz/lektori?token=SECRET123:42:10', { preserveLineCol: true }, 'render@https://mc.example.cz/lektori:42:10'],
    ['@https://mc.example.cz/lektori?token=SECRET123:42:10', { preserveLineCol: true }, '@https://mc.example.cz/lektori:42:10'],
    ['scan@https://mc.example.cz/kiosk?uid=04:12:34:56:12:5', { preserveLineCol: true }, 'scan@https://mc.example.cz/kiosk:12:5'],
    ['fn@/lektori?token=SECRET123:42:10', { preserveLineCol: true }, 'fn@/lektori:42:10'],
    ['fn@kiosk.js?v=1&token=SECRET123:42:10', { preserveLineCol: true }, 'fn@kiosk.js:42:10'],
    ['fn@public/kiosk.js?v=1&token=SECRET123:42:10', { preserveLineCol: true }, 'fn@public/kiosk.js:42:10'],
    ['kiosk.js?v=123:5:1', { preserveLineCol: true }, 'kiosk.js:5:1'],
    ['fetch("https://mc.example.cz/lektori?token=SECRET123")', undefined, 'fetch("https://mc.example.cz/lektori")'],
    ["Error('https://mc.example.cz/lektori?token=SECRET123')", undefined, "Error('https://mc.example.cz/lektori')"],
    ['url=https://mc.example.cz/lektori?token=SECRET123', undefined, 'url=https://mc.example.cz/lektori'],
    ['href=https://mc.example.cz/lektori?token=SECRET123', undefined, 'href=https://mc.example.cz/lektori'],
    ['url:https://mc.example.cz/lektori?token=SECRET123', undefined, 'url:https://mc.example.cz/lektori'],
    ['Error [https://mc.example.cz/lektori?token=SECRET123]', undefined, 'Error [https://mc.example.cz/lektori]'],
    ['js/app.js?token=SECRET123', undefined, 'js/app.js'],
    ['public/kiosk.js?v=1&token=SECRET123', undefined, 'public/kiosk.js'],
    ['HTTPS://mc.example.cz/lektori?token=SECRET123', undefined, 'HTTPS://mc.example.cz/lektori'],
    ['https://mc.example.cz/kiosk?uid=04:12:34:56', undefined, 'https://mc.example.cz/kiosk'],
    ['https://mc.example.cz/lektori?token=999:12:34', undefined, 'https://mc.example.cz/lektori'],
    ['/api/admin/registrations?next=https://h:8080', undefined, '/api/admin/registrations'],
    ['/api/admin/registrations?q=Tajne&token=X', undefined, '/api/admin/registrations'],
    ['https://mc.example.cz/lektori?next=https://a.b/c&token=S#top', undefined, 'https://mc.example.cz/lektori#top'],
    ["https://mc.example.cz/lektori?a='1)&token=SECRET", undefined, 'https://mc.example.cz/lektori'],
    ['data.json?token=SECRET', undefined, 'data.json'],
    ['Opravdu? Ano', undefined, 'Opravdu? Ano'],
    ['Pomer 1/2?', undefined, 'Pomer 1/2?'],
    ['Chyba na /lektori?', undefined, 'Chyba na /lektori?'],
  ];
  for (const [input, opts, expected] of cases) {
    assert.equal(apiMod.redactUrlQuery(input, opts), expected, `input=${input}`);
  }

  // ReDoS regrese: lineární čas na škodlivých vstupech
  for (const [label, input, expected] of [
    ['a.js x400', `${'a.js'.repeat(400)} ?ok=1`, `${'a.js'.repeat(400)} ?ok=1`],
    ['slashes x50000', `${'/'.repeat(50000)}?a=1`, '/'.repeat(50000)],
    ['long basename', `${'a'.repeat(20000)}.js?token=1`, `${'a'.repeat(20000)}.js`],
    ['at dots x50000', `@${'.'.repeat(50000)}?a=1`, `@${'.'.repeat(50000)}?a=1`],
  ]) {
    const start = performance.now();
    const out = apiMod.redactUrlQuery(input);
    const ms = performance.now() - start;
    assert.equal(out, expected, label);
    assert.ok(ms < 50, `${label} trval ${ms.toFixed(2)} ms (limit 50 ms)`);
  }

  // Přímý test admin window.error listeneru (Firefox stack + filename)
  emit('error', {
    message: 'Admin error',
    filename: 'https://mc.example.cz/lektori?token=ADMIN_FILE_SECRET',
    lineno: 15,
    colno: 3,
    error: {
      stack: 'Error: user@example.cz on https://mc.example.cz/kiosk?uid=04:12:34:56\nrender@https://mc.example.cz/lektori?token=ADMIN_STACK_SECRET:15:3',
    },
  });

  apiMod.reportClientTrouble({
    context: 'test',
    path: '/api/admin/registrations?q=TajnePath&token=PATH_SECRET',
    message: 'Chyba na fetch("https://mc.example.cz/lektori?token=TROUBLE_MSG&next=https://h:8080")',
    stack: 'Error: top https://mc.example.cz/kiosk?uid=04:12:34:56\n    at f (https://mc.example.cz/kiosk?uid=UID_STACK:9:4)',
  });

  await apiMod.apiFetch('/api/admin/registrations?q=TajneJmeno&token=SECRET789', { retryDelays: [] });

  assert.equal(apiCalls.length, 1);
  assert.match(apiCalls[0], /\/api\/admin\/registrations\?q=TajneJmeno&token=SECRET789&_t=\d+$/, 'vlastní API požadavek musí zachovat query');

  assert.equal(sent.length, 3);
  const allJson = JSON.stringify(sent);
  for (const secret of [
    'ADMIN_FILE_SECRET', 'ADMIN_STACK_SECRET', 'TajnePath', 'PATH_SECRET',
    'TROUBLE_MSG', '8080', '04:12:34:56', '34:56', 'UID_STACK', 'TajneJmeno', 'SECRET789',
  ]) {
    assert.equal(allJson.includes(secret), false, `client-error nesmí obsahovat ${secret}: ${allJson}`);
  }
  assert.match(sent[0].body.stack, /render@https:\/\/mc\.example\.cz\/lektori:15:3/);
  assert.equal(sent[1].body.path, '/api/admin/registrations');
  assert.match(sent[1].body.stack, /https:\/\/mc\.example\.cz\/kiosk:9:4/);
  assert.equal(sent[2].body.path, '/api/admin/registrations');
  assert.match(sent[2].body.message, /GET \/api\/admin\/registrations$/);
});
