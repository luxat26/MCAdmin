// Tickety #23 (stavy načítání mapy lůžek) a #22 (zrušení výběru kliknutím na vybrané lůžko).
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  participantAccState,
  loadAccommodationData,
  renderAccommodationPicker,
} from '../public/js/participant/accommodation-picker.js';

const HOUSE = {
  id: 'house_1', name: 'Fara', shortName: 'Fara', subtitle: '', priceCzk: 500, priceEur: 20, freeBeds: 1,
  rooms: [{
    name: 'P1', priceCzk: 500, priceEur: 20, freeCount: 1, bedsCount: 1,
    beds: [{ bedIndex: 1, bedLabel: 'P1 / Lůžko 1', isOccupied: false }],
  }],
};
const OWN = { id: 'vlastni', name: 'Vlastní ubytování', shortName: 'Vlastní', unlimited: true, priceCzk: 0, priceEur: 0 };

describe('Mapa lůžek na přihlášce – stavy načítání (#23) a zrušení výběru (#22)', () => {
  let root;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    root = { innerHTML: '' };
    globalThis.document = { getElementById: (id) => (id === 'accommodationPickerRoot' ? root : null) };
    Object.assign(participantAccState, { houses: [], selectedHouseId: null, selectedBed: null, status: 'loading' });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete globalThis.document;
  });

  it('před odpovědí serveru ukazuje načítání', () => {
    renderAccommodationPicker();
    assert.match(root.innerHTML, /Načítám/);
  });

  it('ročník bez ubytovacích objektů už neukazuje nekonečné „Načítám…“', async () => {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, houses: [] }) });
    await loadAccommodationData('mc-2027');
    assert.equal(participantAccState.status, 'ready');
    assert.doesNotMatch(root.innerHTML, /Načítám/);
    assert.match(root.innerHTML, /není k dispozici/);
  });

  it('chyba serveru ukáže chybovou hlášku', async () => {
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    await loadAccommodationData('mc-2027');
    assert.equal(participantAccState.status, 'error');
    assert.match(root.innerHTML, /nepodařilo načíst/);
  });

  it('vybrané lůžko ✓ je stisknuté tlačítko, které má kliknutí na zrušení výběru', () => {
    Object.assign(participantAccState, {
      houses: [HOUSE], selectedHouseId: 'house_1', status: 'ready',
      selectedBed: { houseName: 'Fara', bedLabel: 'P1 / Lůžko 1', roomName: 'P1', priceCzk: 500, priceEur: 20 },
    });
    renderAccommodationPicker();
    assert.match(root.innerHTML, /<button type="button" class="acc-bed-item" data-acc="bed:0:0:0" aria-pressed="true"/);
  });

  it('vybraná karta Vlastní ubytování výběr po kliknutí zruší', () => {
    Object.assign(participantAccState, {
      houses: [OWN], selectedHouseId: 'vlastni', status: 'ready',
      selectedBed: { houseName: 'Vlastní ubytování', bedLabel: 'Vlastní ubytování', priceCzk: 0, priceEur: 0 },
    });
    renderAccommodationPicker();
    assert.match(root.innerHTML, /data-acc="own:0">\s*✓ Vybráno \(kliknutím zrušit\)/);
  });
});
