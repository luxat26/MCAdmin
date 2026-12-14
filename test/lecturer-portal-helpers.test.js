import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, I18N, normalizeLang, t, countWords, formatFileSize,
} from '../public/js/lecturer/i18n.js';
import {
  serializeEquipmentNote, parseEquipmentNote, serializePreferredSlots, parsePreferredSlots,
  renderPortalField, formatFieldForSummary, readFieldFromDom, emptyFieldValue,
} from '../public/js/lecturer/schema-fields.js';
import { buildDefaultLecturerPortalSchema, listVisibleLecturerPortalFields } from '../src/domain/lecturer-portal-schema.js';
import { computeScaledDimensions, compressImageFile } from '../public/js/lecturer.js';

const DEFAULT_FIELDS = listVisibleLecturerPortalFields(buildDefaultLecturerPortalSchema());
const SLOT_OPTIONS = DEFAULT_FIELDS.find((f) => f.key === 'preferred_slots').options;

describe('Lecturer Portal i18n, word counter, equipment & slots helpers', () => {
  it('maintains 100% key parity between cs/en and keeps field texts out of the frame dictionary', () => {
    const csKeys = Object.keys(I18N.cs).sort();
    const enKeys = Object.keys(I18N.en).sort();
    assert.deepEqual(enKeys, csKeys);
    for (const key of ['wsAudienceLabel', 'profNameLabel', 'wsRecordingHint', 'errBriefWordsExceeded']) assert.equal(key in I18N.cs, false, key);
    assert.equal(t('cs', 'errRequired', { label: 'Jméno' }), 'Vyplňte prosím „Jméno“.');
    assert.equal(normalizeLang('en-US'), 'en');
    assert.equal(normalizeLang('cs'), 'cs');
    assert.equal(MAX_IMAGE_SIDE, 1200);
    assert.equal(MAX_ATTACHMENT_BYTES, 2 * 1024 * 1024);
    assert.equal(MAX_WORKSHOP_ATTACHMENTS, 5);
  });

  it('counts words and round-trips equipment & preferred slots bidirectionally', () => {
    assert.equal(countWords(''), 0);
    assert.equal(countWords('  jedna   dva\ntři  '), 3);
    assert.equal(formatFileSize(1536), '2 KB');

    assert.equal(serializeEquipmentNote({ selectedItems: ['Projektor'], otherText: '' }), 'Projektor');
    assert.equal(serializeEquipmentNote({ hasProjector: true, otherText: 'HDMI' }), 'Projektor; HDMI');
    assert.equal(serializeEquipmentNote({ hasProjector: false, otherText: 'Flipchart' }), 'Flipchart');
    assert.deepEqual(parseEquipmentNote('Projector, 2 mics'), { selectedItems: ['Projektor'], otherText: '2 mics' });
    assert.deepEqual(parseEquipmentNote('Projektor; HDMI kabel'), { selectedItems: ['Projektor'], otherText: 'HDMI kabel' });
    assert.deepEqual(parseEquipmentNote('Mikrofon'), { selectedItems: [], otherText: 'Mikrofon' });

    const serialized = serializePreferredSlots({ selectedSlots: ['Sobota dopoledne', 'Pátek dopoledne'], extraNote: 'jen do 17:00', options: SLOT_OPTIONS });
    assert.equal(serialized, 'Pátek dopoledne, Sobota dopoledne, jen do 17:00');
    assert.deepEqual(parsePreferredSlots('FRIDAY MORNING, saturday morning, jen do 17:00', SLOT_OPTIONS), {
      selectedSlots: ['Pátek dopoledne', 'Sobota dopoledne'],
      extraNote: 'jen do 17:00',
    });
  });

  it('offers Saturday morning (not afternoon) among the default preferred slots', () => {
    assert.deepEqual(SLOT_OPTIONS.map((o) => o.value), ['Pátek dopoledne', 'Pátek odpoledne', 'Sobota dopoledne', 'Neděle dopoledne', 'Neděle odpoledne']);
    assert.equal(SLOT_OPTIONS.find((o) => o.value === 'Sobota dopoledne').label.en, 'Saturday morning');
  });

  it('supports multiple custom equipment checkboxes (CS/EN) and 0-checkbox mode (options: [])', () => {
    const equipOptions = [
      { value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' } },
      { value: 'Flipchart', label: { cs: 'Flipchart', en: 'Flipchart' } },
      { value: 'Ozvučení', label: { cs: 'Ozvučení sálu', en: 'Sound system' } },
    ];
    const equipField = {
      entity: 'workshop', key: 'note', type: 'equipment',
      label: { cs: 'Technika', en: 'Equipment' }, help: { cs: '', en: '' },
      placeholder: { cs: 'Jiné', en: 'Other' }, options: equipOptions,
    };

    assert.deepEqual(emptyFieldValue(equipField), { selectedItems: [], otherText: '' });
    assert.equal(
      serializeEquipmentNote({ selectedItems: ['Ozvučení', 'Projektor'], otherText: 'prodlužka', options: equipOptions }),
      'Projektor; Ozvučení; prodlužka',
    );
    assert.deepEqual(parseEquipmentNote('Sound system; flipchart; prodlužka', equipOptions), {
      selectedItems: ['Flipchart', 'Ozvučení'],
      otherText: 'prodlužka',
    });

    const val = { selectedItems: ['Projektor', 'Ozvučení'], otherText: 'prodlužka' };
    assert.equal(formatFieldForSummary(equipField, val, 'cs'), 'Projektor; Ozvučení sálu; prodlužka');
    assert.equal(formatFieldForSummary(equipField, val, 'en'), 'Projector; Sound system; prodlužka');

    const htmlCs = renderPortalField(equipField, val, { id: 'lec-ws0-note', errKey: 'ws.0.note', lang: 'cs' });
    assert.ok(htmlCs.includes('<div class="lec-equip-checks">'));
    assert.ok(htmlCs.includes('data-equip-of="lec-ws0-note" value="Projektor" checked'));
    assert.ok(htmlCs.includes('data-equip-of="lec-ws0-note" value="Flipchart">'));
    assert.ok(htmlCs.includes('<span class="checkbox-card-text">Ozvučení sálu</span>'));
    assert.ok(htmlCs.includes('<label class="field-label" for="lec-ws0-note-other">'));

    const domMock = {
      getElementById: (id) => (id === 'lec-ws0-note-other' ? { value: 'HDMI' } : null),
      querySelectorAll: (sel) => (sel === 'input[data-equip-of="lec-ws0-note"]'
        ? [{ value: 'Projektor', checked: false }, { value: 'Flipchart', checked: true }, { value: 'Ozvučení', checked: true }]
        : []),
    };
    assert.deepEqual(readFieldFromDom(equipField, 'lec-ws0-note', domMock), {
      selectedItems: ['Flipchart', 'Ozvučení'],
      otherText: 'HDMI',
    });

    // 0 checkboxes (options: []) -> renders only the text input without .lec-equip-checks and without other label
    const emptyOptsField = { ...equipField, options: [] };
    assert.deepEqual(parseEquipmentNote('Projektor; HDMI', []), { selectedItems: [], otherText: 'Projektor; HDMI' });
    const htmlEmpty = renderPortalField(emptyOptsField, { selectedItems: [], otherText: 'Mikrofon' }, { id: 'lec-ws0-note', errKey: 'ws.0.note', lang: 'cs' });
    assert.equal(htmlEmpty.includes('lec-equip-checks'), false);
    assert.equal(htmlEmpty.includes('for="lec-ws0-note-other"'), false);
    assert.ok(htmlEmpty.includes('id="lec-ws0-note-other" type="text"'));
    assert.equal(formatFieldForSummary(emptyOptsField, { selectedItems: [], otherText: 'Mikrofon' }, 'cs'), 'Mikrofon');
  });
});

describe('Image scaling & <canvas> compression (CSP data URLs)', () => {
  let origDoc, origFileReader, origImage;
  beforeEach(() => {
    origDoc = globalThis.document;
    origFileReader = globalThis.FileReader;
    origImage = globalThis.Image;
  });
  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.FileReader = origFileReader;
    globalThis.Image = origImage;
  });

  it('computes scaled dimensions and compresses via FileReader + <canvas> with JPEG fallback', async () => {
    assert.deepEqual(computeScaledDimensions(800, 600), { width: 800, height: 600 });
    assert.deepEqual(computeScaledDimensions(2400, 1600), { width: 1200, height: 800 });
    assert.deepEqual(computeScaledDimensions(900, 1800), { width: 600, height: 1200 });

    const canvasDims = [];
    const bigB64 = 'A'.repeat(400);
    const smallB64 = 'B'.repeat(40);
    globalThis.FileReader = class {
      readAsDataURL() { this.result = 'data:image/png;base64,AAAA'; this.onload?.(); }
    };
    globalThis.Image = class {
      set src(_v) { this.naturalWidth = 2400; this.naturalHeight = 1200; this.onload?.(); }
    };
    globalThis.document = {
      createElement: () => ({
        set width(v) { this._w = v; },
        get width() { return this._w; },
        set height(v) { this._h = v; },
        get height() { return this._h; },
        getContext: () => ({ drawImage: (_i, _x, _y, w, h) => canvasDims.push({ w, h }) }),
        toDataURL: (mime, q) => {
          if (mime === 'image/webp') return 'data:image/png;base64,FALLBACK'; // Simulate browser without WebP encode
          return q > 0.7 ? `data:image/jpeg;base64,${bigB64}` : `data:image/jpeg;base64,${smallB64}`;
        },
      }),
    };

    const out = await compressImageFile({ name: 'portret.png', type: 'image/png' }, { maxBytes: 100 });
    assert.deepEqual(canvasDims, [{ w: 1200, h: 600 }]);
    assert.equal(out.mimeType, 'image/jpeg');
    assert.equal(out.filename, 'portret.jpg');
    assert.equal(out.dataBase64, smallB64);
    assert.ok(out.dataUrl.startsWith('data:image/jpeg;base64,'));
  });
});
