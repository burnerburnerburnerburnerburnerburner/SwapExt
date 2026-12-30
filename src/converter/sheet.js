'use strict';

const fs = require('node:fs/promises');
const XLSX = require('@e965/xlsx');
const { readText } = require('./text');

/** Turns "42" into a number but leaves "007", phone numbers and long IDs exactly as written. */
function restoreNumbers(sheet) {
  for (const [ref, cell] of Object.entries(sheet)) {
    if (ref[0] === '!' || cell.t !== 's') continue;
    const number = Number(cell.v);
    if (cell.v !== '' && Number.isFinite(number) && String(number) === cell.v && cell.v.length <= 15) {
      sheet[ref] = { t: 'n', v: number };
    }
  }
}

async function read(input, from) {
  if (from !== 'csv' && from !== 'tsv') {
    try {
      return XLSX.read(await fs.readFile(input), { cellDates: true, cellNF: true });
    } catch (error) {
      throw new Error(/password|encrypt/i.test(error.message)
        ? 'This spreadsheet is password-protected' : 'This spreadsheet couldn’t be read', { cause: error });
    }
  }
  const text = (await readText(input)).replace(/^\uFEFF/, '');
  const book = XLSX.read(text, { type: 'string', raw: true, ...(from === 'tsv' ? { FS: '\t' } : {}) });
  restoreNumbers(book.Sheets[book.SheetNames[0]]);
  return book;
}

module.exports = async function convertSheet({ input, output, from, to }) {
  const book = await read(input, from);
  const notes = [];
  if (to === 'csv' || to === 'tsv') {
    const sheet = book.Sheets[book.SheetNames[0]];
    await fs.writeFile(output, XLSX.utils.sheet_to_csv(sheet, { FS: to === 'tsv' ? '\t' : ',' }));
    if (book.SheetNames.length > 1) notes.push(`Only the first of ${book.SheetNames.length} sheets was kept`);
  } else {
    await fs.writeFile(output, XLSX.write(book, { type: 'buffer', bookType: to === 'xls' ? 'biff8' : to, compression: true }));
    if (!['csv', 'tsv'].includes(from)) notes.push('Values and formulas kept; styling and charts aren’t');
  }
  return { note: notes[0] };
};
