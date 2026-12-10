import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMAGE_SIDE, MAX_ATTACHMENT_BYTES, MAX_WORKSHOP_ATTACHMENTS, I18N, normalizeLang, t, countWords, formatFileSize,
} from '../public/js/lecturer/i18n.js';
import {
  serializeEquipmentNote, parseEquipmentNote, serializePreferredSlots, parsePreferredSlots,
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

    assert.equal(serializeEquipmentNote({ hasProjector: true, otherText: '' }), 'Projektor');
    assert.equal(serializeEquipmentNote({ hasProjector: true, otherText: 'HDMI kabel' }), 'Projektor; HDMI kabel');
    assert.equal(serializeEquipmentNote({ hasProjector: false, otherText: 'Flipchart' }), 'Flipchart');
    assert.deepEqual(parseEquipmentNote('Projector, 2 mics'), { hasProjector: true, otherText: '2 mics' });
    assert.deepEqual(parseEquipmentNote('Projektor; HDMI kabel'), { hasProjector: true, otherText: 'HDMI kabel' });
    assert.deepEqual(parseEquipmentNote('Mikrofon'), { hasProjector: false, otherText: 'Mikrofon' });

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
