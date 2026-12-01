import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYMENT_STATUSES,
  foldText,
  nameTokens,
  normalizePayerText,
  surnameStem,
  hasSponsorSupport,
  computePaymentState,
  splitAmount,
  matchStatementRow,
  parseStatementSheet,
  rowFingerprint,
  formatCzk,
  formatCzDate,
  paymentNoteLine,
  isOverdue,
  formatClipboardReport,
} from '../src/domain/payment-matching.js';

const S = PAYMENT_STATUSES;

test('foldText / nameTokens: diacritics, noise tokens, order preserved', () => {
  assert.equal(foldText('  Nováková '), 'novakova');
  assert.equal(foldText(null), '');
  assert.equal(foldText(undefined), '');
  assert.deepEqual(nameTokens('Mission Camp, Novakova Jana'), ['novakova', 'jana']);
  assert.deepEqual(nameTokens('Jana Nováková - MC2026'), ['jana', 'novakova']);
  assert.deepEqual(nameTokens('J Novak'), ['novak']);
});

test('normalizePayerText is independent of order and diacritics', () => {
  const a = normalizePayerText('Mission Camp, Novakova Jana');
  const b = normalizePayerText('Jana Nováková - MC2026');
  assert.equal(a, 'jana novakova');
  assert.equal(a, b);
  assert.equal(normalizePayerText('Mission Camp'), '');
});

test('surnameStem', () => {
  assert.equal(surnameStem('novakova'), 'novak');
  assert.equal(surnameStem('novak'), 'novak');
  assert.equal(surnameStem('mala'), 'mal');
  assert.equal(surnameStem('maly'), 'mal');
  assert.equal(surnameStem('svoboda'), 'svobod');
});

test('hasSponsorSupport', () => {
  assert.equal(hasSponsorSupport(''), false);
  assert.equal(hasSponsorSupport('Ne'), false);
  assert.equal(hasSponsorSupport('ne '), false);
  assert.equal(hasSponsorSupport(null), false);
  assert.equal(hasSponsorSupport('Ano, 1-2 lidem'), true);
  assert.equal(hasSponsorSupport('Upřednostňuji osobní domluvu'), true);
});

test('computePaymentState: nothing paid -> pending', () => {
  const r = computePaymentState({ price: 2300, paid: 0 });
  assert.equal(r.status, S.PENDING);
  assert.equal(r.sponsorCovered, false);
});

test('computePaymentState: tolerance, overpayment, sponsor, underpayment', () => {
  assert.equal(computePaymentState({ price: 2300, paid: 2305 }).status, S.PAID);
  assert.equal(computePaymentState({ price: 2300, paid: 2309 }).status, S.PAID);
  assert.equal(computePaymentState({ price: 2300, paid: 2300 }).status, S.PAID);
  assert.equal(computePaymentState({ price: 2300, paid: 2350 }).status, S.OVERPAID);
  const sponsor = computePaymentState({ price: 2300, paid: 3140, sponsorSupport: 'Ano, 1-2 lidem' });
  assert.equal(sponsor.status, S.PAID);
  assert.equal(sponsor.sponsorCovered, true);
  assert.equal(sponsor.diff, 840);
  const under = computePaymentState({ price: 2300, paid: 2200 });
  assert.equal(under.status, S.UNDERPAID);
  assert.equal(under.diff, -100);
  assert.equal(under.sponsorCovered, false);
});

test('computePaymentState: price 0 / null edge cases', () => {
  assert.equal(computePaymentState({ price: 0, paid: 400 }).status, S.OVERPAID);
  assert.equal(computePaymentState({ price: null, paid: 400 }).status, null);
  assert.equal(computePaymentState({ price: null, paid: 0 }).status, null);
  assert.equal(computePaymentState({ price: 0, paid: 0 }).status, null);
});

test('computePaymentState: price change after payment recomputes to underpaid', () => {
  assert.equal(computePaymentState({ price: 2300, paid: 2300 }).status, S.PAID);
  const r = computePaymentState({ price: 2600, paid: 2300 });
  assert.equal(r.status, S.UNDERPAID);
  assert.equal(r.diff, -300);
});

test('splitAmount', () => {
  assert.deepEqual(splitAmount(6850, [3700, 3700]), [3700, 3150]);
  assert.deepEqual(splitAmount(8000, [3700, 3700]), [3700, 4300]);
  assert.deepEqual(splitAmount(1000, [3700, 3700]), [1000, 0]);
  assert.deepEqual(splitAmount(500, []), []);
});

const REGS = [
  { id: 1, firstName: 'Jana', lastName: 'Nováková', price: 2300, paid: 0 },
  { id: 2, firstName: 'Milan', lastName: 'Kovář', price: 2300, paid: 0 },
  { id: 3, firstName: 'Petr', lastName: 'Svoboda', price: 2300, paid: 0 },
];
const rowOf = (text, amount) => ({ text, payerKey: normalizePayerText(text), amount });

test('matchStatementRow: alias wins over name matching', () => {
  const row = rowOf('Mission Camp, Bendl Milan', 2300);
  const aliases = new Map([[row.payerKey, [3]]]);
  const r = matchStatementRow(row, REGS, aliases);
  assert.equal(r.kind, 'alias');
  assert.deepEqual(r.registrationIds, [3]);
  assert.deepEqual(r.candidates, []);
});

test('matchStatementRow: unique exact name -> auto', () => {
  const r = matchStatementRow(rowOf('Mission Camp, Novakova Jana', 2300), REGS);
  assert.equal(r.kind, 'auto');
  assert.deepEqual(r.registrationIds, [1]);
});

test('matchStatementRow: same name twice is disambiguated by remaining amount', () => {
  const regs = [
    { id: 10, firstName: 'Jan', lastName: 'Novák', price: 2300, paid: 2300 },
    { id: 11, firstName: 'Jan', lastName: 'Novák', price: 2300, paid: 0 },
  ];
  const auto = matchStatementRow(rowOf('Novak Jan', 2300), regs);
  assert.equal(auto.kind, 'auto');
  assert.deepEqual(auto.registrationIds, [11]);

  const regs2 = [
    { id: 10, firstName: 'Jan', lastName: 'Novák', price: 2300, paid: 0 },
    { id: 11, firstName: 'Jan', lastName: 'Novák', price: 2300, paid: 0 },
  ];
  const amb = matchStatementRow(rowOf('Novak Jan', 2300), regs2);
  assert.equal(amb.kind, 'candidates');
  assert.deepEqual(amb.registrationIds, []);
  assert.deepEqual(amb.candidates.map((c) => c.id), [10, 11]);
  assert.ok(amb.candidates.every((c) => c.score === 3 && c.reason === 'jméno'));

  const none = matchStatementRow(rowOf('Novak Jan', 500), regs);
  assert.equal(none.kind, 'candidates');
});

test('matchStatementRow: parent with same surname stem -> candidates, never auto', () => {
  const noAmount = matchStatementRow(rowOf('Mission Camp, Novak Petr', 500), REGS);
  assert.equal(noAmount.kind, 'candidates');
  assert.deepEqual(noAmount.registrationIds, []);
  assert.equal(noAmount.candidates.length, 1);
  assert.equal(noAmount.candidates[0].id, 1);
  assert.equal(noAmount.candidates[0].score, 1);
  assert.equal(noAmount.candidates[0].reason, 'příjmení');

  const fits = matchStatementRow(rowOf('Mission Camp, Novak Petr', 2300), REGS);
  assert.equal(fits.kind, 'candidates');
  assert.equal(fits.candidates[0].id, 1);
  assert.equal(fits.candidates[0].score, 2);
  assert.equal(fits.candidates[0].reason, 'příjmení + částka');
});

test('matchStatementRow: unknown payer -> unmatched', () => {
  const r = matchStatementRow(rowOf('Zcela Neznamy', 2300), REGS);
  assert.equal(r.kind, 'unmatched');
  assert.deepEqual(r.registrationIds, []);
  assert.deepEqual(r.candidates, []);
});

test('matchStatementRow: stale alias falls back to normal matching', () => {
  const row = rowOf('Mission Camp, Novakova Jana', 2300);
  const aliases = new Map([[row.payerKey, [999]]]);
  const r = matchStatementRow(row, REGS, aliases);
  assert.equal(r.kind, 'auto');
  assert.deepEqual(r.registrationIds, [1]);
});

const HEADER = ['Datum účt.', 'Číslo dokladu', 'Text účetního zápisu', 'Částka (dokl.)', 'Měna'];

test('parseStatementSheet: realistic file', () => {
  const rows = [
    ['Výpis z účtu'],
    HEADER,
    [46080, 'BM1-2/2026', 'Mission Camp, Novakova Jana', 2300, 'CZK', null, 'poznámka organizátora'],
    [46080, 'BM1-2/2026', 'Mission Camp, Svoboda Petr', '1 300,00', 'CZK', null, 'další poznámka'],
    [46080, 'BM1-2/2026', 'Mission Camp, Kovar Milan', 700, 'CZK'],
    [46080, 'BM1-2/2026', 'Mission Camp, Kovar Milan', 700, 'CZK'],
    ['max 30 lidí v mailu'],
  ];
  const r = parseStatementSheet(rows);
  assert.deepEqual(r.errors, []);
  assert.equal(r.rows.length, 4);
  assert.equal(r.docNumber, 'BM1-2/2026');
  assert.equal(r.statementDate, '2026-02-27');

  const [a, b, c, d] = r.rows;
  assert.equal(a.bookingDate, '2026-02-27');
  assert.equal(a.docNumber, 'BM1-2/2026');
  assert.equal(a.text, 'Mission Camp, Novakova Jana');
  assert.equal(a.payerKey, 'jana novakova');
  assert.equal(a.amount, 2300);
  assert.equal(a.currency, 'CZK');
  assert.equal(a.rowNumber, 3);
  assert.equal(a.fingerprint, '2026-02-27|BM1-2/2026|jana novakova|2300.00|CZK|1');
  assert.equal(b.amount, 1300);

  assert.equal(c.payerKey, d.payerKey);
  assert.notEqual(c.fingerprint, d.fingerprint);
  assert.ok(c.fingerprint.endsWith('|1'));
  assert.ok(d.fingerprint.endsWith('|2'));
});

test('parseStatementSheet: missing header -> error', () => {
  const r = parseStatementSheet([['a', 'b'], [1, 2]]);
  assert.deepEqual(r.errors, ['Ve výpisu chybí hlavička se sloupci Text a Částka.']);
  assert.deepEqual(r.rows, []);
});

test('rowFingerprint format', () => {
  assert.equal(
    rowFingerprint({ bookingDate: '2026-02-27', docNumber: 'BM1-2/2026', payerKey: 'jana novakova', amount: 700, currency: 'CZK' }, 2),
    '2026-02-27|BM1-2/2026|jana novakova|700.00|CZK|2',
  );
  assert.ok(
    rowFingerprint({ bookingDate: '', docNumber: '', payerKey: 'x', amount: 1.5, currency: 'CZK' }).endsWith('|1.50|CZK|1'),
  );
});

test('formatCzk', () => {
  assert.equal(formatCzk(2300), '2 300 Kč');
  assert.equal(formatCzk(-100), '-100 Kč');
  assert.equal(formatCzk(0), '0 Kč');
  assert.equal(formatCzk(1234567), '1 234 567 Kč');
});

test('formatCzDate', () => {
  assert.equal(formatCzDate('2026-12-01'), '1. 12. 2026');
  assert.equal(formatCzDate('2026-12-01 10:00:00'), '1. 12. 2026');
  assert.equal(formatCzDate(new Date(2026, 11, 1, 10)), '1. 12. 2026');
  assert.equal(formatCzDate('nonsense'), '');
  assert.equal(formatCzDate(''), '');
});

test('paymentNoteLine', () => {
  const d = '1. 12. 2026';
  assert.equal(
    paymentNoteLine({ dateLabel: d, price: 2300, paid: 2200 }),
    '[Platby 1. 12. 2026] cena 2 300 Kč, zaplaceno 2 200 Kč → nedoplatek 100 Kč',
  );
  assert.equal(
    paymentNoteLine({ dateLabel: d, price: 2300, paid: 2350 }),
    '[Platby 1. 12. 2026] cena 2 300 Kč, zaplaceno 2 350 Kč → přeplatek 50 Kč',
  );
  assert.equal(
    paymentNoteLine({ dateLabel: d, price: 2300, paid: 3140, sponsorCovered: true }),
    '[Platby 1. 12. 2026] cena 2 300 Kč, zaplaceno 3 140 Kč → přeplatek 840 Kč (podpora ostatních)',
  );
  assert.equal(
    paymentNoteLine({ dateLabel: d, price: 2300, paid: 2305 }),
    '[Platby 1. 12. 2026] cena 2 300 Kč, zaplaceno 2 305 Kč → zaplaceno',
  );
});

test('isOverdue', () => {
  const nowMs = new Date(2026, 11, 1, 12, 0, 0).getTime();
  const base = { createdAt: '2026-11-01 10:00:00', status: 'Čeká na platbu', price: 2300, paid: 0 };
  assert.equal(isOverdue(base, 14, nowMs), true);
  assert.equal(isOverdue({ ...base, createdAt: '2026-11-25 10:00:00' }, 14, nowMs), false);
  assert.equal(isOverdue({ ...base, paid: 500 }, 14, nowMs), false);
  assert.equal(isOverdue({ ...base, status: 'Zaplaceno' }, 14, nowMs), false);
  assert.equal(isOverdue({ ...base, status: 'Přeplatek' }, 14, nowMs), false);
  assert.equal(isOverdue({ ...base, price: 0 }, 14, nowMs), false);
  assert.equal(isOverdue({ ...base, createdAt: 'garbage' }, 14, nowMs), false);
});

test('formatClipboardReport', () => {
  const items = [
    { name: 'Jana Nováková', price: 2300, paid: 2200, createdAt: '2026-12-01 10:00:00' },
    { name: 'Petr Svoboda', price: 2300, paid: 2400, createdAt: '2026-11-20 08:00:00' },
    { name: 'Milan Kovář', price: 2300, paid: 2300, createdAt: '2026-11-20 08:00:00' },
  ];
  const plain = formatClipboardReport({ title: 'Nedoplatky', asOfLabel: '1. 12. 2026', items });
  assert.equal(
    plain,
    [
      'Platby podle výpisu k 1. 12. 2026 – Nedoplatky (3)',
      'Jana Nováková | cena 2 300 Kč | zaplaceno 2 200 Kč | −100 Kč (nedoplatek)',
      'Petr Svoboda | cena 2 300 Kč | zaplaceno 2 400 Kč | +100 Kč (přeplatek)',
      'Milan Kovář | cena 2 300 Kč | zaplaceno 2 300 Kč | 0 Kč (sedí)',
    ].join('\n'),
  );
  const withCreated = formatClipboardReport({ title: 'X', asOfLabel: 'L', items: items.slice(0, 1), includeCreated: true });
  assert.equal(
    withCreated.split('\n')[1],
    'Jana Nováková | cena 2 300 Kč | zaplaceno 2 200 Kč | −100 Kč (nedoplatek) | registrace 1. 12. 2026',
  );
});
