import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Issue #435: Form Studio uses the valid default group and removes dead references', () => {
  const customModal = fs.readFileSync('public/js/form/custom-field-modal.js', 'utf8');
  const formRoot = fs.readFileSync('public/js/form.js', 'utf8');
  const builderFields = fs.readFileSync('public/js/form/builder-fields.js', 'utf8');

  assert.match(customModal, /getElementById\('cfGroup'\)\.value = 'other'/);
  assert.match(customModal, /btn\.textContent = '💾 Vytvořit'/);
  assert.doesNotMatch(customModal, /deleteCustomQuestion|confirm\(/);
  assert.doesNotMatch(formRoot, /deleteCustomQuestion/);
  assert.doesNotMatch(builderFields, /builderLayoutMode/);
});

test('Issue #435: selecting bed 1 highlights only room 1, not room 10', async (t) => {
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  const root = { innerHTML: '', dataset: {}, addEventListener() {}, querySelector() { return null; } };
  globalThis.document = {
    getElementById(id) { return id === 'builderAccommodationPickerRoot' ? root : null; },
  };
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      houses: [{
        id: 'house-1', name: 'Dům', shortName: 'Dům', unlimited: false,
        rooms: [
          { name: '1', beds: [{ bedLabel: '1/1' }] },
          { name: '10', beds: [{ bedLabel: '10/1' }] },
        ],
      }],
    }),
  });
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  });

  const { loadInternalAccommodation, selectInternalBed } = await import('../public/js/form/accommodation-studio.js');
  await loadInternalAccommodation('issue-435');
  selectInternalBed('Dům', '1/1', 0, 0, '1', 'builderAccommodationPickerRoot', false);

  const selectedRooms = (root.innerHTML.match(/acc-room-card card-selected-red/g) || []).length;
  assert.equal(selectedRooms, 1);
  assert.match(root.innerHTML, /acc-room-title">1<\/span>/);
  assert.match(root.innerHTML, /acc-room-title">10<\/span>/);
});
