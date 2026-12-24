// #430: Servis / XSS — escapování a delegované handlery v audit.js, backups.js, sync.js a users.js.
import test from 'node:test';
import assert from 'node:assert/strict';

function makeEl(id = '') {
  const listeners = new Map();
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    className: '',
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() {},
    appendChild() {},
    closest() { return null; },
  };
}

function installDom(t, ids) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevConfirm = globalThis.confirm;
  const elements = new Map(ids.map((id) => [id, makeEl(id)]));
  const win = {
    location: { origin: 'http://127.0.0.1:3000', pathname: '/service' },
    MCAdminCore: { adminState: { driveBackup: { connected: true } } },
    reloadAdminDataIfLoaded: async () => {},
    addEventListener() {},
  };
  globalThis.window = win;
  globalThis.document = {
    documentElement: makeEl('html'),
    getElementById: (id) => elements.get(id) || null,
    createElement: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: makeEl('body'),
    addEventListener() {},
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
    globalThis.confirm = prevConfirm;
  });
  return { elements, win };
}

test('#430: servisní okna escapují nebezpečné hodnoty a používají delegované listenery', async (t) => {
  const XSS = `<img src=x onerror=alert(1)>');alert(1);//`;

  await t.test('audit.js escapuje ts/action/reverted_at/registration_id a používá delegovaný click', async (st) => {
    const { elements } = installDom(st, ['auditTableBody', 'auditActionTh', 'clearAuditLogBtn']);
    const { adminState } = await import('../public/js/admin/core/index.js');
    const prevUser = adminState.currentUser;
    adminState.currentUser = { id: 1, permissions: { superadmin: true, canAudit: true } };
    st.after(() => { adminState.currentUser = prevUser; });

    const requests = [];
    const confirms = [];
    globalThis.confirm = (msg) => { confirms.push(msg); return true; };
    globalThis.fetch = async (url, opts = {}) => {
      const pathOnly = String(url).split('?')[0];
      requests.push({ url: pathOnly, method: opts.method || 'GET' });
      if (pathOnly === '/api/admin/audit' && (!opts.method || opts.method === 'GET')) {
        return {
          ok: true,
          json: async () => ({
            rows: [{
              id: 42,
              registration_id: XSS,
              ts: XSS,
              actor: 'tester',
              action: 'update',
              reverted_at: '',
              field: 'note',
              old_value: '',
              new_value: '',
              note: '',
            }, {
              id: 43,
              registration_id: 7,
              ts: '2026-12-01 10:00:00',
              actor: 'tester',
              action: XSS,
              reverted_at: XSS,
              reverted_by: 'admin',
              field: 'note',
              old_value: '',
              new_value: '',
              note: '',
            }],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true, result: { count: 1, skipped: 0 } }) };
    };

    const { loadAuditLog } = await import('../public/js/admin/windows/audit.js');
    await loadAuditLog();
    const tbody = elements.get('auditTableBody');
    const html = tbody.innerHTML;

    assert.equal(html.includes('<img src=x'), false, 'raw <img tag nesmí být v HTML');
    assert.equal(html.includes('onclick="rollbackToAuditEntry'), false, 'inline onclick rollback nesmí existovat');
    assert.equal(html.includes('onclick="revertAuditEntry'), false, 'inline onclick revert nesmí existovat');
    assert.equal(html.includes('onclick="deleteAuditEntry'), false, 'inline onclick delete nesmí existovat');
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'payload musí být HTML-escapován');
    assert.ok(html.includes('data-reg-id="&lt;img src=x onerror=alert(1)&gt;'), 'registration_id musí být escapováno v data-reg-id');
    assert.ok(html.includes('vrácena &lt;img src=x onerror=alert(1)&gt;'), 'reverted_at musí být escapováno v title');
    assert.ok(html.includes('data-audit-action="rollback"'), 'rollback musí mít data-audit-action');
    assert.ok(html.includes('data-audit-action="revert"'), 'revert musí mít data-audit-action');
    assert.ok(html.includes('data-audit-action="delete"'), 'delete musí mít data-audit-action');

    const fireBtn = (dataset) => {
      const btn = { dataset };
      tbody.dispatch('click', { target: { closest: (sel) => (sel === 'button[data-audit-action]' ? btn : null) } });
    };
    fireBtn({ auditAction: 'revert', auditId: '42' });
    fireBtn({ auditAction: 'rollback', auditId: '42', auditTs: XSS });
    fireBtn({ auditAction: 'delete', auditId: '42' });
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(requests.some((r) => r.method === 'POST' && r.url === '/api/admin/audit/42/revert'));
    assert.ok(requests.some((r) => r.method === 'POST' && r.url === '/api/admin/audit/42/rollback-to'));
    assert.ok(requests.some((r) => r.method === 'DELETE' && r.url === '/api/admin/audit/42'));
    assert.ok(confirms.some((m) => m.includes(XSS)), 'rollback confirm musí dostat původní ts');
  });

  await t.test('backups.js escapuje b.name a používá delegovaný click pro upload', async (st) => {
    const { elements, win } = installDom(st, ['backupsTableBody']);
    const { renderBackupsTable } = await import('../public/js/admin/windows/backups.js');
    const uploaded = [];
    win.uploadBackupToDriveNow = (name) => uploaded.push(name);
    renderBackupsTable([{ name: XSS, size: 2048 }, { name: 'bad-size.db', size: XSS }]);
    const tbody = elements.get('backupsTableBody');
    const html = tbody.innerHTML;

    assert.equal(html.includes('<img src=x'), false);
    assert.equal(html.includes('onclick="uploadBackupToDriveNow'), false, 'inline onclick nesmí existovat');
    assert.ok(html.includes('data-backup-upload="'));

    const btn = { disabled: false, dataset: { backupUpload: XSS } };
    tbody.dispatch('click', { target: { closest: (sel) => (sel === 'button[data-backup-upload]' ? btn : null) } });
    assert.deepEqual(uploaded, [XSS]);

    const disabledBtn = { disabled: true, dataset: { backupUpload: 'ignored.db' } };
    tbody.dispatch('click', { target: { closest: (sel) => (sel === 'button[data-backup-upload]' ? disabledBtn : null) } });
    assert.deepEqual(uploaded, [XSS], 'disabled upload tlačítko musí být ignorováno');
  });

  await t.test('sync.js escapuje s.lastSyncAt', async (st) => {
    const { elements } = installDom(st, ['syncStateTitle', 'syncDetails', 'syncNowBtn', 'forcePushBtn', 'syncCountdownText', 'syncProgressFill']);
    const prevSetInterval = globalThis.setInterval;
    const prevClearInterval = globalThis.clearInterval;
    globalThis.setInterval = () => 1;
    globalThis.clearInterval = () => {};
    st.after(() => {
      globalThis.setInterval = prevSetInterval;
      globalThis.clearInterval = prevClearInterval;
    });
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        configured: true,
        intervalSeconds: 3600,
        lastSyncAt: XSS,
        lastResult: 'ok',
        editions: [],
        lastStats: { appended: XSS, toSheets: 2, deletedRows: 3 },
      }),
    });
    const { loadSyncStatus } = await import('../public/js/admin/windows/sync.js');
    await loadSyncStatus();
    const html = elements.get('syncDetails').innerHTML;
    assert.equal(html.includes('<img src=x'), false);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(html.includes('<b>NaN</b> nových, <b>2</b> úprav, <b>3</b> smazaných řádků'), 'lastStats počty musí projít přes Number()');
  });

  await t.test('users.js escapuje c.key a sanitizuje u.id', async (st) => {
    const { elements } = installDom(st, ['usersTableBody', 'permUserColsGrid', 'userPermModalTitle', 'permUserId', 'userPermIsApproving', 'permUserEmail', 'permUserRole', 'permUserStatus', 'permUserCanEdit', 'permUserCanDelete', 'permUserCanCreate', 'permUserCanExport', 'permUserCanStats', 'permUserCanEmail', 'permUserCanLiveMail', 'permUserCanPayments', 'permUserCanPrint', 'permUserCanService', 'permUserCanCatalogs', 'permAccessKiosk', 'permCanEditKiosk', 'permAccessDatabases', 'permCanManageDatabases', 'permAccessStudio', 'permCanManageStudio', 'permAccessAdmin']);
    const { adminState } = await import('../public/js/admin/core/index.js');
    const prevUser = adminState.currentUser;
    const prevCols = adminState.allMetaColumns;
    adminState.currentUser = { id: 1, permissions: { superadmin: true } };
    adminState.allMetaColumns = [{ key: `"><img src=x onerror=alert(1)>`, label: 'Test', sensitive: false }];
    st.after(() => {
      adminState.currentUser = prevUser;
      adminState.allMetaColumns = prevCols;
    });

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ([{
        id: '1" onclick="alert(1)',
        email: 'u@test.local',
        name: 'Test',
        role: 'admin',
        status: 'active',
        rawColumns: [],
      }]),
    });

    const { loadUsers, openUserPermModal } = await import('../public/js/admin/windows/users.js');
    await loadUsers();
    assert.equal(elements.get('usersTableBody').innerHTML.includes('onclick="alert(1)'), false, 'u.id nesmí umožnit attribute breakout');

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ([{ id: 5, email: 'x@test.local', role: 'admin', status: 'active', rawColumns: [] }]),
    });
    await openUserPermModal(5, false);
    const gridHtml = elements.get('permUserColsGrid').innerHTML;
    assert.equal(gridHtml.includes('<img src=x'), false, 'c.key nesmí vložit <img tag');
    assert.ok(gridHtml.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  });
});
