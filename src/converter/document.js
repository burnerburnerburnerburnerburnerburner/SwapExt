'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const cheerio = require('cheerio');
const { readText } = require('./text');

// Every document is read into HTML and written from HTML, so each format needs one reader and one writer.

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const textToHtml = (text) => text.replace(/\r\n?/g, '\n').split(/\n{2,}/).filter((block) => block.trim())
  .map((block) => `<p>${escapeHtml(block.replace(/^\n+|\n+$/g, '')).replace(/\n/g, '<br>')}</p>`).join('\n');

async function pdfToText(input) {
  const { getDocumentProxy } = await import('unpdf');
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(await fs.readFile(input)));
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('This PDF is password-protected');
    throw new Error('This PDF couldn’t be read', { cause: error });
  }
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    let text = '';
    let lastY;
    let lastHeight = 0;
    for (const item of items) {
      if (item.str === undefined) continue;
      const y = item.transform[5];
      if (item.str && lastY !== undefined && Math.abs(lastY - y) > 1) {
        // A gap clearly taller than a line starts a new paragraph.
        const gap = Math.abs(lastY - y) > 1.9 * (lastHeight || item.height);
        text = text.replace(/\n*$/, gap ? '\n\n' : '\n');
      }
      text += item.str;
      if (item.str) { lastY = y; lastHeight = item.height || lastHeight; }
    }
    pages.push(text.trim());
  }
  await pdf.destroy?.();
  const text = pages.filter(Boolean).join('\n\n');
  if (!text) throw new Error('This PDF has no text in it (it may be a scan)');
  return text;
}

const readers = {
  html: readText,
  md: async (input) => require('marked').marked.parse(await readText(input), { gfm: true }),
  txt: async (input) => textToHtml(await readText(input)),
  pdf: async (input) => textToHtml(await pdfToText(input)),
  docx: async (input) => (await require('mammoth').convertToHtml({ path: input })).value,
};

const IMAGE_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

/** Embeds an image only if it sits in or below the document's own folder. */
async function embed(src, baseDir) {
  if (/^data:image\//i.test(src)) return src;
  let relative;
  try { relative = decodeURIComponent(src.split(/[?#]/)[0]); } catch { return null; }
  const type = IMAGE_TYPES[path.extname(relative).toLowerCase()];
  if (!type || /^[\\/]|:/.test(relative)) return null;
  const file = path.resolve(baseDir, relative);
  if (path.relative(baseDir, file).startsWith('..')) return null;
  try { return `data:${type};base64,${await fs.readFile(file, 'base64')}`; } catch { return null; }
}

/** Removes active content and anything that would be fetched from elsewhere. */
async function clean(html, baseDir) {
  const $ = cheerio.load(html);
  let missing = 0;
  $('script, noscript, iframe, object, embed, link, base, meta, template').remove();
  $('[srcset]').removeAttr('srcset');
  for (const element of $('img').toArray()) {
    const src = await embed($(element).attr('src') || '', baseDir);
    if (src) $(element).attr('src', src);
    else { missing += 1; $(element).replaceWith($('<span></span>').text($(element).attr('alt') || '')); }
  }
  return { $, missing };
}

const PAGE_STYLE = `
  body { font: 11pt/1.55 "Segoe UI", system-ui, sans-serif; color: #1a1a1a; overflow-wrap: break-word; }
  h1, h2, h3, h4 { line-height: 1.25; break-after: avoid; }
  pre, code { font-family: Consolas, Menlo, monospace; font-size: .92em; }
  pre { background: #f5f5f5; padding: 10px 12px; white-space: pre-wrap; }
  table { border-collapse: collapse; } th, td { border: 1px solid #ccc; padding: 4px 9px; text-align: left; }
  img { max-width: 100%; } blockquote { margin-left: 0; padding-left: 14px; border-left: 3px solid #ccc; }`;

/** Produces a complete page, adding our default look only if the source had no styles. */
function toPage($, title) {
  if (!$('style').length) $('head').append(`<style>${PAGE_STYLE}</style>`);
  if (!$('title').length) $('head').append($('<title></title>').text(title));
  $('head').prepend('<meta charset="utf-8">');
  return `<!doctype html>\n${$.html($('html'))}`;
}

function toMarkdown($) {
  const TurndownService = require('turndown');
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  service.use(require('turndown-plugin-gfm').gfm);
  service.remove('style');
  // Word tables arrive without header cells or with paragraphs inside cells; Markdown needs plain cells and a header.
  $('table').each((_, table) => {
    $(table).find('td > p, th > p').each((__, p) => { $(p).replaceWith($(p).contents()); });
    const first = $(table).find('tr').first();
    if (!first.find('th').length) first.find('td').each((__, cell) => { cell.tagName = 'th'; });
  });
  return `${service.turndown($('body').html() || '').trim()}\n`;
}

function toText($) {
  const { convert } = require('html-to-text');
  return `${convert($('body').html() || '', {
    wordwrap: false,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
      { selector: 'table', format: 'dataTable' },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ selector: `h${n}`, options: { uppercase: false } })),
    ],
  }).trim()}\n`;
}

module.exports = async function convertDocument({ input, output, from, to, printPdf }) {
  const notes = [];
  if (from === 'pdf') notes.push('Text only: PDF layout and images aren’t carried over');

  // Plain text needs no detour through HTML.
  if (to === 'txt' && from === 'pdf') {
    await fs.writeFile(output, `${await pdfToText(input)}\n`);
    return { note: notes[0] };
  }
  if (to === 'md' && from === 'txt') {
    await fs.writeFile(output, await readText(input));
    return undefined;
  }

  const { $, missing } = await clean(await readers[from](input), path.dirname(input));
  if (missing && to !== 'txt') notes.push(`${missing} linked image${missing > 1 ? 's' : ''} left out`);
  const title = path.parse(input).name;

  if (to === 'html') await fs.writeFile(output, toPage($, title));
  else if (to === 'md') await fs.writeFile(output, toMarkdown($));
  else if (to === 'txt') await fs.writeFile(output, toText($));
  else if (to === 'docx') {
    $('style').remove();
    const docx = await require('@turbodocx/html-to-docx')($('body').html() || '<p></p>', null, {
      title, font: 'Calibri', table: { row: { cantSplit: true } },
    });
    await fs.writeFile(output, Buffer.from(docx.arrayBuffer ? await docx.arrayBuffer() : docx));
  } else {
    if (!printPdf) throw new Error('PDF output is only available inside the app');
    await printPdf(toPage($, title), output);
  }
  return { note: notes.join('. ') || undefined };
};
