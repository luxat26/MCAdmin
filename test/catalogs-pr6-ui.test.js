import test from 'node:test';
import assert from 'node:assert/strict';
import { renderParticipantCardHtml } from '../public/js/kiosk.js';
import { adminState } from '../public/js/admin/core/state.js';
import { populateTableVariableSelects } from '../public/js/admin/core/template-var-picker.js';
import { migrationDialogBody } from '../public/js/admin/windows/catalog-migration.js';

test('PR6 UI: renderParticipantCardHtml vykresluje workshop_details včetně XSS ochrany i zpětné kompatibility', () => {
  const withDetails = renderParticipantCardHtml({
    id: 1,
    seq_id: 10,
    first_name: 'Jan',
    last_name: 'Novák',
    ws_block1: 'Síla příběhu',
    ws_block2: 'Modlitba',
    workshop_details: {
      ws_block1: {
        title: 'Síla příběhu',
        label: 'Síla příběhu – Jana <script>xss</script>',
        lecturer: 'Jana <script>xss</script>',
        room: 'Velký sál <b>1</b>',
        location: '1. patro & vlevo',
        time: '09:30–10:30 <img src=x>',
      },
      ws_block2: {
        title: 'Modlitba',
        label: '',
        lecturer: '',
        room: '',
        location: 'Kaple',
        time: '',
      },
    },
  });

  assert.ok(withDetails.includes('Síla příběhu – Jana &lt;script&gt;xss&lt;/script&gt;'));
  assert.ok(withDetails.includes('<div class="lg-ws-meta">'));
  assert.ok(withDetails.includes('🕐 09:30–10:30 &lt;img src=x&gt;'));
  assert.ok(withDetails.includes('📍 Velký sál &lt;b&gt;1&lt;/b&gt; (1. patro &amp; vlevo)'));
  assert.ok(withDetails.includes('📍 Kaple'));
  assert.equal(withDetails.includes('<script>xss</script>'), false);
  assert.equal(withDetails.includes('<img src=x>'), false);

  const legacy = renderParticipantCardHtml({
    id: 2,
    seq_id: 11,
    first_name: 'Eva',
    last_name: 'Klasická',
    ws_block1: 'Workshop A - Lektor <1>',
  });

  assert.ok(legacy.includes('Workshop A - Lektor &lt;1&gt;'));
  assert.equal(legacy.includes('lg-ws-meta'), false);
});

test('PR6 UI: populateTableVariableSelects přidá číselníkové proměnné jen když je ws_blockN v availableColumns (ADR-003)', () => {
  const prevDoc = globalThis.document;
  const prevAvail = adminState.availableColumns;
  const prevMeta = adminState.allMetaColumns;

  const selectEl = { innerHTML: '', value: 'stale' };
  globalThis.document = {
    querySelectorAll: (sel) => (sel === 'select[data-table-var-select="1"]' ? [selectEl] : []),
  };

  try {
    adminState.allMetaColumns = [
      { key: 'first_name', label: 'Jméno', isCustom: false },
      { key: 'ws_block1', label: 'Blok 1', isCustom: false },
    ];
    adminState.availableColumns = ['first_name', 'ws_block1'];
    populateTableVariableSelects();

    assert.ok(selectEl.innerHTML.includes('<optgroup label="📚 Workshopy – číselníky">'));
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_lektor"'));
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_mistnost"'));
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_cas"'));
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_kde"'));
    assert.ok(selectEl.innerHTML.includes('value="ws_block1_popisek"'));
    assert.equal(selectEl.value, '');

    adminState.availableColumns = ['first_name'];
    populateTableVariableSelects();

    assert.equal(selectEl.innerHTML.includes('Workshopy – číselníky'), false);
    assert.equal(selectEl.innerHTML.includes('ws_block1_lektor'), false);
  } finally {
    adminState.availableColumns = prevAvail;
    adminState.allMetaColumns = prevMeta;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('PR6 UI: migrationDialogBody v varování pro šablony doporučuje nové proměnné {{ws_block1_*}}', () => {
  const html = migrationDialogBody({
    state: null,
    live: false,
    summary: { ok: 0, auto: 0, suggest: 0, orphan: 0 },
    fields: [],
    templates: [{ kind: 'E-mailová šablona', name: 'Potvrzení' }],
  }, { isSuperadmin: true });

  assert.ok(html.includes('Po migraci v nich nebude jméno lektora'));
  assert.ok(html.includes('{{ws_block1_lektor}}'));
  assert.ok(html.includes('{{ws_block1_mistnost}}'));
  assert.ok(html.includes('{{ws_block1_cas}}'));
});
