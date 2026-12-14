import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { db, tx, getCurrentEditionFormId } from '../src/db.js';
import { createRow, deleteRow } from '../src/db/repos/catalog-rows.repo.js';
import { createCatalogAttachment, deleteCatalogAttachment } from '../src/db/repos/lecturer-portal.repo.js';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const FORM_ID = getCurrentEditionFormId();

async function devLogin(email) {
  const res = await fetch(`${BASE}/auth/dev/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `dev-login failed for ${email}`);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

const get = (cookie, url) => fetch(`${BASE}${url}`, { headers: cookie ? { Cookie: cookie } : {} });

function createTempAdmin(email, canCatalogs) {
  return tx(() => Number(db.prepare(`
    INSERT INTO users (email, name, role, status, columns, can_catalogs, access_admin, is_test, created_at)
    VALUES (?, 'Attachment Download Test', 'admin', 'active', '["first_name"]', ?, 1, 1, datetime('now'))
  `).run(email, canCatalogs ? 1 : 0).lastInsertRowid));
}

test('Admin: přílohy workshopu v detailu a stažení pod původním názvem jen s canCatalogs', async () => {
  const stamp = Date.now();
  const readerEmail = `att.reader.${stamp}@test.local`;
  const editorEmail = `att.editor.${stamp}@test.local`;
  const userIds = [createTempAdmin(readerEmail, false), createTempAdmin(editorEmail, true)];
  const pdf = Buffer.from('%PDF-1.4 příloha');
  let workshopId = null;
  let attachmentId = null;
  try {
    workshopId = createRow('workshops', { name: `WS přílohy ${stamp}` }, 'Test', { formId: FORM_ID }).id;
    attachmentId = createCatalogAttachment({
      ownerSlug: 'workshops', ownerRowId: workshopId, filename: 'Program – účastníci.pdf', mimeType: 'application/pdf', dataBase64: pdf.toString('base64'),
    }).id;
    const url = `/api/admin/catalogs/attachments/${attachmentId}`;

    assert.equal((await get(null, url)).status, 401);
    assert.equal((await fetch(`${BASE}/api/public/catalog-attachments/${attachmentId}`)).status, 404, 'interní PDF není veřejně');

    const readerCookie = await devLogin(readerEmail);
    assert.equal((await get(readerCookie, url)).status, 403);
    const readerDetail = await (await get(readerCookie, `/api/admin/catalogs/workshops?formId=${FORM_ID}`)).json();
    assert.equal('attachments' in readerDetail, false);

    const editorCookie = await devLogin(editorEmail);
    const editorDetail = await (await get(editorCookie, `/api/admin/catalogs/workshops?formId=${FORM_ID}`)).json();
    const meta = editorDetail.attachments.find((a) => a.id === attachmentId);
    assert.deepEqual(
      { filename: meta?.filename, mimeType: meta?.mimeType, ownerRowId: meta?.ownerRowId, sizeBytes: meta?.sizeBytes },
      { filename: 'Program – účastníci.pdf', mimeType: 'application/pdf', ownerRowId: workshopId, sizeBytes: pdf.byteLength },
    );
    assert.equal('dataBase64' in meta, false);

    const dl = await get(editorCookie, url);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/pdf');
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      dl.headers.get('content-disposition'),
      "attachment; filename=\"Program_ucastnici.pdf\"; filename*=UTF-8''Program%20%E2%80%93%20%C3%BA%C4%8Dastn%C3%ADci.pdf",
    );
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), pdf);

    assert.equal((await get(editorCookie, '/api/admin/catalogs/attachments/99999999')).status, 404);
    assert.equal((await get(await devLogin('superadmin@test.local'), url)).status, 200);
  } finally {
    if (attachmentId) deleteCatalogAttachment(attachmentId);
    if (workshopId) { try { deleteRow('workshops', workshopId, 'Test cleanup', { formId: FORM_ID }); } catch {} }
    tx(() => { for (const id of userIds) db.prepare('DELETE FROM users WHERE id = ?').run(id); });
  }
});
