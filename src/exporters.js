import ExcelJS from 'exceljs';

const DANGEROUS_PREFIX_RE = /^(?:\s*[=+\-@]|[\t\r\n])/;
const PHONE_EXCEPTION_RE = /^\+\d[\d\s]*$/;
const NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

/**
 * Předřadí apostrof textu, který by tabulkový procesor vyhodnotil jako vzorec (i po úvodních mezerách).
 * Telefonní číslo a záporné číslo zůstanou beze změny.
 * @param {string} s
 * @returns {string}
 */
function neutralizeFormula(s) {
  if (!DANGEROUS_PREFIX_RE.test(s) || PHONE_EXCEPTION_RE.test(s) || NEGATIVE_NUMBER_RE.test(s)) return s;
  return `'${s}`;
}

/**
 * Sanitizuje buňku pro CSV export proti útokům typu Formula Injection (CSV Injection).
 * Pokud hodnota (i po úvodních mezerách) začíná znakem =, +, -, @, \t, \r nebo \n a nejedná se o validní telefonní
 * číslo ani o záporné číslo, prefixuje ji apostrofem (') a obalí do CSV uvozovek.
 *
 * @param {unknown} val - Hodnota buňky
 * @returns {string} Sanitizovaný a CSV escapovaný řetězec
 */
export function sanitizeCsvCell(val) {
  const raw = String(val ?? '');
  const s = neutralizeFormula(raw);

  if (s !== raw || /[";\r\n]/.test(s)) {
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

/** Název listu, který Excel přijme: bez \ / ? * [ ] : a krajních apostrofů, nejvýš 31 znaků. */
function safeSheetName(name) {
  const clean = String(name ?? '').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).replace(/^[\s']+|[\s']+$/g, '');
  return clean || 'Registrace';
}

export async function toXLSX(columns, rows, sheetName = 'Registrace') {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MC Registrace';
  const ws = wb.addWorksheet(safeSheetName(sheetName), { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: neutralizeFormula(c.label), key: c.key, width: Math.max(10, Math.min(40, c.label.length + 6)) }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0C0C0' } };
  for (const r of rows) {
    ws.addRow(Object.fromEntries(columns.map((c) => {
      const value = r[c.key] ?? '';
      return [c.key, typeof value === 'string' ? neutralizeFormula(value) : value];
    })));
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
