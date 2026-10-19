import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, capitalizeTitle, normalizeValue, validateRegistration, fold } from '../src/validate.js';
import { FIELDS, COLUMN_BY_KEY } from '../src/fields.js';

test('Telefonní čísla: normalizePhone()', async (t) => {
  await t.test('Doplní +420 a naformátuje 9místné české číslo', () => {
    assert.deepEqual(normalizePhone('777123456'), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('777 123 456'), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('  777-123-456  '), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('(777) 123.456'), { ok: true, value: '+420 777 123 456' });
  });

  await t.test('Správně zpracuje číslo s již existující předvolbou +420', () => {
    assert.deepEqual(normalizePhone('+420777123456'), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('+420 777 123 456'), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('00420 777 123 456'), { ok: true, value: '+420 777 123 456' });
    assert.deepEqual(normalizePhone('420777123456'), { ok: true, value: '+420 777 123 456' });
  });

  await t.test('Podporuje zahraniční čísla (+421 Slovensko, +1 USA, atd.)', () => {
    assert.deepEqual(normalizePhone('+421905123456'), { ok: true, value: '+421 905 123 456' });
    assert.deepEqual(normalizePhone('00421 905 123 456'), { ok: true, value: '+421 905 123 456' });
    assert.deepEqual(normalizePhone('+1 (555) 123-4567'), { ok: true, value: '+1 555 123 4567' });
    assert.deepEqual(normalizePhone('+447911123456'), { ok: true, value: '+44 791 112 3456' });
  });

  await t.test('Odmítne neplatná telefonní čísla', () => {
    assert.equal(normalizePhone('').ok, false);
    assert.equal(normalizePhone('   ').ok, false);
    assert.equal(normalizePhone('12345').ok, false);
    assert.equal(normalizePhone('abc123456789').ok, false);
    assert.equal(normalizePhone('++420123').ok, false);
  });
});

test('Title Case a jména: capitalizeTitle()', async (t) => {
  await t.test('Správně zvětší první písmena ve jménech i s diakritikou', () => {
    assert.equal(capitalizeTitle('jan'), 'Jan');
    assert.equal(capitalizeTitle('jan novák'), 'Jan Novák');
    assert.equal(capitalizeTitle('JAN NOVÁK'), 'Jan Novák');
    assert.equal(capitalizeTitle('   petr   pavel   '), 'Petr Pavel');
    assert.equal(capitalizeTitle('marie nováková-svobodová'), 'Marie Nováková-Svobodová');
    assert.equal(capitalizeTitle('štěpánka čermáková'), 'Štěpánka Čermáková');
    assert.equal(capitalizeTitle('úpice'), 'Úpice');
    assert.equal(capitalizeTitle('české budějovice'), 'České Budějovice');
  });

  await t.test('Zachová prázdné a speciální řetězce', () => {
    assert.equal(capitalizeTitle(''), '');
    assert.equal(capitalizeTitle(null), '');
    assert.equal(capitalizeTitle('praha 1 - staré město'), 'Praha 1 - Staré Město');
  });
});

test('Jednotlivá pole: normalizeValue()', async (t) => {
  await t.test('E-mail se převede na malá písmena a ořízne', () => {
    const col = COLUMN_BY_KEY.email;
    assert.deepEqual(normalizeValue(col, '  Jan.Novak@Email.CZ  '), { ok: true, value: 'jan.novak@email.cz' });
    assert.equal(normalizeValue(col, 'spatny-email').ok, false);
    assert.equal(normalizeValue(col, '@chybi-uzivatel.cz').ok, false);
  });

  await t.test('PSČ se naformátuje na XXX XX', () => {
    const col = COLUMN_BY_KEY.zip;
    assert.deepEqual(normalizeValue(col, '11000'), { ok: true, value: '110 00' });
    assert.deepEqual(normalizeValue(col, ' 602 00 '), { ok: true, value: '602 00' });
    assert.equal(normalizeValue(col, '1234').ok, false);
    assert.equal(normalizeValue(col, '123456').ok, false);
    assert.equal(normalizeValue(col, 'abcde').ok, false);
  });

  await t.test('Boolean pole rozpoznají Ano / Ne v různých formátech', () => {
    const col = COLUMN_BY_KEY.accommodation;
    assert.deepEqual(normalizeValue(col, 'Ano'), { ok: true, value: 'Ano' });
    assert.deepEqual(normalizeValue(col, 'ano'), { ok: true, value: 'Ano' });
    assert.deepEqual(normalizeValue(col, '1'), { ok: true, value: 'Ano' });
    assert.deepEqual(normalizeValue(col, 'true'), { ok: true, value: 'Ano' });
    assert.deepEqual(normalizeValue(col, 'Ne'), { ok: true, value: 'Ne' });
    assert.deepEqual(normalizeValue(col, '0'), { ok: true, value: 'Ne' });
    assert.deepEqual(normalizeValue(col, 'false'), { ok: true, value: 'Ne' });
    assert.deepEqual(normalizeValue(col, ''), { ok: true, value: 'Ne' });
    assert.equal(normalizeValue(col, 'mozna').ok, false);
  });

  await t.test('Datumy podporují RRRR-MM-DD i D.M.RRRR a kontrolují existenci', () => {
    const col = COLUMN_BY_KEY.birth_date;
    assert.deepEqual(normalizeValue(col, '2000-05-15'), { ok: true, value: '2000-05-15' });
    assert.deepEqual(normalizeValue(col, '15. 5. 2000'), { ok: true, value: '2000-05-15' });
    assert.deepEqual(normalizeValue(col, '15.05.2000'), { ok: true, value: '2000-05-15' });
    // Neexistující datum (30. února)
    assert.equal(normalizeValue(col, '2000-02-30').ok, false);
    // Budoucí datum narození
    assert.equal(normalizeValue(col, '2099-01-01').ok, false);
  });

  await t.test('Výběr ze seznamu (select) kontroluje povolené hodnoty case-insensitive', () => {
    const col = COLUMN_BY_KEY.gender;
    assert.deepEqual(normalizeValue(col, 'žena'), { ok: true, value: 'Žena' });
    assert.deepEqual(normalizeValue(col, 'MUŽ'), { ok: true, value: 'Muž' });
    assert.equal(normalizeValue(col, 'Mimozemšťan').ok, false);
  });
});

test('Celý záznam: validateRegistration()', async (t) => {
  await t.test('Validní registrace projde a normalizuje hodnoty', () => {
    const validPayload = {
      first_name: 'tomas',
      last_name: 'luksik',
      email: 'Tomas@Gmail.COM',
      phone: '777 888 999',
      birth_date: '1995-10-25',
      gender: 'muž',
      street: 'Hlavní 123',
      city: 'brno',
      zip: '60200',
      ticket_type: 'Standard',
      tshirt_size: 'L',
      diet: 'Bez omezení',
      transport: 'Vlak',
      emergency_name: 'jana luksikova',
      emergency_phone: '608 111 222',
      accommodation: 'ano',
      photo_consent: 'ano',
    };

    const res = validateRegistration(validPayload);
    assert.equal(res.ok, true);
    assert.equal(res.data.first_name, 'Tomas');
    assert.equal(res.data.last_name, 'Luksik');
    assert.equal(res.data.email, 'tomas@gmail.com');
    assert.equal(res.data.phone, '+420 777 888 999');
    assert.equal(res.data.city, 'Brno');
    assert.equal(res.data.zip, '602 00');
    assert.equal(res.data.emergency_name, 'Jana Luksikova');
    assert.equal(res.data.emergency_phone, '+420 608 111 222');
    assert.equal(res.data.accommodation, 'Ano');
  });

  await t.test('Chybějící povinná pole vrátí patřičné chyby', () => {
    const invalidPayload = {
      first_name: '',
      email: 'neplatny',
      phone: '123',
    };

    const res = validateRegistration(invalidPayload);
    assert.equal(res.ok, false);
    assert.ok(res.errors.first_name);
    assert.ok(res.errors.email);
    assert.ok(res.errors.phone);
  });
});

test('Vyhledávání fold() odstraňuje diakritiku a velikost', () => {
  assert.equal(fold('Příliš žluťoučký kůň'), 'prilis zlutoucky kun');
  assert.equal(fold('BRNO'), 'brno');
});
