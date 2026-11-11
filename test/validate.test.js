import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, capitalizeTitle, normalizeValue, validateRegistration, fold } from '../src/validate.js';
import { FIELDS, COLUMN_BY_KEY } from '../src/fields.js';
import { sanitizeCsvCell, toCSV } from '../src/exporters.js';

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

test('CSV export: Ochrana proti Formula Injection (sanitizeCsvCell)', async (t) => {
  await t.test('Neutralizuje nebezpečné vzorce začínající =, +, -, @, \\t, \\r prefixem apostrofu a uvozovkami', () => {
    // Vzorce začínající =
    assert.equal(sanitizeCsvCell('=CMD(...)'), '"\'=CMD(...)"');
    assert.equal(sanitizeCsvCell('=SUM(A1:A10)'), '"\'=SUM(A1:A10)"');
    assert.equal(sanitizeCsvCell("=cmd|' /C calc'!A0"), `"\'=cmd|\' /C calc\'!A0"`);

    // Vzorce začínající +
    assert.equal(sanitizeCsvCell('+SUM(...)'), '"+SUM(...)"'.replace('+', '\'+'));
    assert.equal(sanitizeCsvCell('+SUM(1,2)'), '"+SUM(1,2)"'.replace('+', '\'+'));
    assert.equal(sanitizeCsvCell("+cmd|' /C calc'!A0"), `"'+cmd|' /C calc'!A0"`);

    // Výrazy a vzorce začínající -
    assert.equal(sanitizeCsvCell('-1+1'), '"\'-1+1"');
    assert.equal(sanitizeCsvCell('-2+3+cmd|...'), '"\'-2+3+cmd|..."');
    assert.equal(sanitizeCsvCell('-abc'), '"\'-abc"');
    assert.equal(sanitizeCsvCell('-'), '"\'-\"');
    assert.equal(sanitizeCsvCell('--1'), '"\'--1"');

    // Nebezpečné nečíselné řetězce začínající + (ne telefonní čísla)
    assert.equal(sanitizeCsvCell('+abc'), '"\'+abc"');
    assert.equal(sanitizeCsvCell('+'), '"\'+"');
    assert.equal(sanitizeCsvCell('++1'), '"\'++1"');

    // Vzorce začínající @
    assert.equal(sanitizeCsvCell('@SUM(...)'), '"\'@SUM(...)"');
    assert.equal(sanitizeCsvCell('@SUM(1,2)'), '"\'@SUM(1,2)"');
    assert.equal(sanitizeCsvCell('@HYPERLINK(...)'), '"\'@HYPERLINK(...)"');

    // Vzorce a řídicí znaky začínající \\t a \\r
    assert.equal(sanitizeCsvCell('\t=1'), '"\'\t=1"');
    assert.equal(sanitizeCsvCell('\talert(1)'), '"\'\talert(1)"');
    assert.equal(sanitizeCsvCell('\r=1'), '"\'\r=1"');

    // Kombinace nebezpečného vzorce s vnitřními uvozovkami
    assert.equal(sanitizeCsvCell('="a""b"'), '"\'=""a""""b"""');
  });

  await t.test('Výjimka pro telefonní čísla: nepřidává apostrof ani zbytečné uvozovky', () => {
    assert.equal(sanitizeCsvCell('+420 777 123 456'), '+420 777 123 456');
    assert.equal(sanitizeCsvCell('+421 905 123 456'), '+421 905 123 456');
    assert.equal(sanitizeCsvCell('+1 555 123 4567'), '+1 555 123 4567');
    assert.equal(sanitizeCsvCell('+420777123456'), '+420777123456');
  });

  await t.test('Výjimka pro záporná čísla: nepřidává apostrof ani uvozovky', () => {
    assert.equal(sanitizeCsvCell('-15'), '-15');
    assert.equal(sanitizeCsvCell('-42'), '-42');
    assert.equal(sanitizeCsvCell('-100'), '-100');
    assert.equal(sanitizeCsvCell('-3.14'), '-3.14');
    assert.equal(sanitizeCsvCell('-45.50'), '-45.50');
    assert.equal(sanitizeCsvCell(-42), '-42');
    assert.equal(sanitizeCsvCell(-3.14), '-3.14');
  });

  await t.test('Běžné texty, čísla, prázdné hodnoty a standardní CSV escapování', () => {
    assert.equal(sanitizeCsvCell('Jan Novák'), 'Jan Novák');
    assert.equal(sanitizeCsvCell('Příliš žluťoučký kůň'), 'Příliš žluťoučký kůň');
    assert.equal(sanitizeCsvCell(42), '42');
    assert.equal(sanitizeCsvCell(0), '0');
    assert.equal(sanitizeCsvCell(''), '');
    assert.equal(sanitizeCsvCell(null), '');
    assert.equal(sanitizeCsvCell(undefined), '');

    // Standardní CSV escapování (středník, uvozovky, nové řádky)
    assert.equal(sanitizeCsvCell('Novák; Jan'), '"Novák; Jan"');
    assert.equal(sanitizeCsvCell('Jan "Kluk" Novák'), '"Jan ""Kluk"" Novák"');
    assert.equal(sanitizeCsvCell('Řádek 1\r\nŘádek 2'), '"Řádek 1\r\nŘádek 2"');
  });
});

test('CSV export: Celý export toCSV()', async (t) => {
  await t.test('Generuje CSV s UTF-8 BOM, středníky, CRLF a správnou sanitizací', () => {
    const cols = [
      { key: 'first_name', label: 'Jméno' },
      { key: 'last_name', label: 'Příjmení' },
      { key: 'phone', label: 'Telefon' },
      { key: 'balance', label: 'Zůstatek' },
      { key: 'note', label: 'Poznámka' },
    ];

    const rows = [
      {
        first_name: 'Jan',
        last_name: 'Novák',
        phone: '+420 777 123 456',
        balance: -100,
        note: '=cmd|\' /C calc\'!A0',
      },
      {
        first_name: 'Eva',
        last_name: 'Svobodová; st.',
        phone: '+421 905 123 456',
        balance: -45.5,
        note: '+SUM(1,2)',
      },
      {
        first_name: 'Petr',
        last_name: 'Dvořák',
        phone: '+1 555 123 4567',
        balance: 42,
        note: '="a""b"',
      },
    ];

    const csv = toCSV(cols, rows);

    // Začíná UTF-8 BOM
    assert.ok(csv.startsWith('\uFEFF'), 'CSV musí začínat UTF-8 BOM (\\uFEFF)');

    // Končí CRLF
    assert.ok(csv.endsWith('\r\n'), 'CSV musí končit CRLF (\\r\\n)');

    const lines = csv.slice(1).trim().split('\r\n');
    assert.equal(lines.length, 4, 'Hlavička + 3 datové řádky');

    // Hlavička
    assert.equal(lines[0], 'Jméno;Příjmení;Telefon;Zůstatek;Poznámka');

    // Řádek 1: telefon a záporné číslo neapostrofovány, poznámka neutralizována
    assert.equal(lines[1], 'Jan;Novák;+420 777 123 456;-100;"\'=cmd|\' /C calc\'!A0"');

    // Řádek 2: středník v příjmení escapován, telefon v pořádku, poznámka neutralizována
    assert.equal(lines[2], 'Eva;"Svobodová; st.";+421 905 123 456;-45.5;"\'+SUM(1,2)"');

    // Řádek 3: uvozovky a vzorec ve vnitřní poznámce správně escapovány
    assert.equal(lines[3], 'Petr;Dvořák;+1 555 123 4567;42;"\'=""a""""b"""');
  });

  await t.test('Sanitizuje i nebezpečné hlavičky sloupců', () => {
    const cols = [
      { key: 'col1', label: '=CMD(...) ' },
      { key: 'col2', label: '@SUM' },
    ];
    const rows = [{ col1: 'val1', col2: 'val2' }];
    const csv = toCSV(cols, rows);

    const lines = csv.slice(1).trim().split('\r\n');
    assert.equal(lines[0], '"\'=CMD(...) ";\'@SUM\''.replace('\'@SUM\'', '"\'@SUM"'));
    assert.equal(lines[1], 'val1;val2');
  });
});
