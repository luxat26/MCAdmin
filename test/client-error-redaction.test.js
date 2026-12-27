// #439: Odstranění citlivých query parametrů (?token=, ?uid=, ?q=...) z error reportů.
import test from 'node:test';
import assert from 'node:assert/strict';

let reporterImportSeq = 0;

function installWindow(t) {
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
    sent.push({ url: String(url), opts, body: opts.body ? JSON.parse(opts.body) : null });
    return { ok: true, status: 200, json: async () => ({}) };
  };
  t.after(() => {
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  });
  return {
    sent,
    emit: (type, event) => (listeners.get(type) || []).forEach((fn) => fn(event)),
  };
}

test('#439: client-error-reporter odstraní query parametry z filename, stack i message (error i unhandledrejection)', async (t) => {
  const { sent, emit } = installWindow(t);
  await import(`../public/js/client-error-reporter.js?v=${++reporterImportSeq}`);

  emit('error', {
    message: 'Selhalo načtení https://mc.example.cz/lektori?token=MSG_SECRET',
    filename: 'https://mc.example.cz/lektori?token=SECRET123',
    lineno: 42,
    colno: 10,
    error: {
      stack: [
        'Error: boom',
        '    at render (https://mc.example.cz/lektori?token=SECRET123:42:10)',
        '    at scan (https://mc.example.cz/kiosk?uid=NFC999&mode=1:12:5)',
      ].join('\n'),
    },
  });

  emit('error', {
    message: 'Fallback filename error',
    filename: 'https://mc.example.cz/lektori?token=FILE_SECRET',
    lineno: 42,
    colno: 10,
  });

  emit('unhandledrejection', {
    reason: {
      message: 'Failed https://mc.example.cz/lektori?token=SECRET456',
      stack: 'Error: reject\n    at go (https://mc.example.cz/lektori?token=SECRET456:7:9)',
    },
  });

  assert.equal(sent.length, 3);
  const allJson = JSON.stringify(sent);
  for (const secret of ['MSG_SECRET', 'SECRET123', 'NFC999', 'FILE_SECRET', 'SECRET456', 'PAGE_SECRET']) {
    assert.equal(allJson.includes(secret), false, `payload nesmí obsahovat ${secret}: ${allJson}`);
  }
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/lektori:42:10/);
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/kiosk:12:5/);
  assert.match(sent[1].body.stack, /https:\/\/mc\.example\.cz\/lektori:42:10/);
  assert.match(sent[2].body.stack, /https:\/\/mc\.example\.cz\/lektori:7:9/);
});

test('#439: admin/core/api.js redactUrlQuery, reportClientTrouble i apiFetch 5xx neodhalí query parametry', async (t) => {
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const sent = [];

  globalThis.window = {
    location: { pathname: '/admin', href: 'https://mc.example.cz/admin' },
    addEventListener() {},
  };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/api/client-error')) {
      sent.push({ url: u, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({}) };
    }
    return { ok: false, status: 500, json: async () => ({ error: 'Internal' }) };
  };
  t.after(() => {
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  });

  const apiMod = await import(`../public/js/admin/core/api.js?v=${++reporterImportSeq}`);
  assert.equal(typeof apiMod.redactUrlQuery, 'function', 'api.js musí exportovat redactUrlQuery');

  assert.equal(
    apiMod.redactUrlQuery('https://mc.example.cz/lektori?token=SECRET:12:3'),
    'https://mc.example.cz/lektori:12:3',
  );
  assert.equal(
    apiMod.redactUrlQuery('/api/admin/registrations?q=Tajne&token=X'),
    '/api/admin/registrations',
  );
  assert.equal(
    apiMod.redactUrlQuery('https://mc.example.cz/lektori?next=https://a.b/c&token=S#top'),
    'https://mc.example.cz/lektori#top',
  );
  assert.equal(
    apiMod.redactUrlQuery('kiosk.js?v=123:5:1'),
    'kiosk.js:5:1',
  );
  assert.equal(
    apiMod.redactUrlQuery('Opravdu? Ano'),
    'Opravdu? Ano',
  );

  apiMod.reportClientTrouble({
    context: 'test',
    path: '/api/admin/registrations?q=TajnePath&token=PATH_SECRET',
    message: 'Chyba na https://mc.example.cz/lektori?token=TROUBLE_MSG',
    stack: 'at f (https://mc.example.cz/kiosk?uid=UID_STACK:9:4)',
  });

  await apiMod.apiFetch('/api/admin/registrations?q=TajneJmeno&token=SECRET789', { retryDelays: [] });

  assert.equal(sent.length, 2);
  const allJson = JSON.stringify(sent);
  for (const secret of ['TajnePath', 'PATH_SECRET', 'TROUBLE_MSG', 'UID_STACK', 'TajneJmeno', 'SECRET789']) {
    assert.equal(allJson.includes(secret), false, `client-error nesmí obsahovat ${secret}: ${allJson}`);
  }
  assert.equal(sent[0].body.path, '/api/admin/registrations');
  assert.match(sent[0].body.stack, /https:\/\/mc\.example\.cz\/kiosk:9:4/);
  assert.equal(sent[1].body.path, '/api/admin/registrations');
  assert.match(sent[1].body.message, /GET \/api\/admin\/registrations$/);
});
