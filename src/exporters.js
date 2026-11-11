import ExcelJS from 'exceljs';

const DANGEROUS_PREFIX_RE = /^[=+\-@\t\r]/;
const PHONE_EXCEPTION_RE = /^\+\d[\d\s]*$/;
const NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

/**
 * Sanitizuje buňku pro CSV export proti útokům typu Formula Injection (CSV Injection).
 * Pokud hodnota začíná znakem =, +, -, @, \t nebo \r a nejedná se o validní telefonní
 * číslo ani o záporné číslo, prefixuje ji apostrofem (') a obalí do CSV uvozovek.
 *
 * @param {unknown} val - Hodnota buňky
 * @returns {string} Sanitizovaný a CSV escapovaný řetězec
 */
export function sanitizeCsvCell(val) {
  let s = String(val ?? '');
  let isSanitized = false;

  if (DANGEROUS_PREFIX_RE.test(s)) {
    const isPhone = PHONE_EXCEPTION_RE.test(s);
    const isNegativeNumber = NEGATIVE_NUMBER_RE.test(s);

    if (!isPhone && !isNegativeNumber) {
      s = `'${s}`;
      isSanitized = true;
    }
  }

  if (isSanitized || /[";\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** CSV ve formátu, který česky nastavený Excel otevře správně (UTF-8 BOM, středník). */
export function toCSV(columns, rows) {
  const lines = [columns.map((c) => sanitizeCsvCell(c.label)).join(';')];
  for (const r of rows) lines.push(columns.map((c) => sanitizeCsvCell(r[c.key])).join(';'));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export async function toXLSX(columns, rows, sheetName = 'Registrace') {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MC Registrace';
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: c.label, key: c.key, width: Math.max(10, Math.min(40, c.label.length + 6)) }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0C0C0' } };
  for (const r of rows) ws.addRow(Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? ''])));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
