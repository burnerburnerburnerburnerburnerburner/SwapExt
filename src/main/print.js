'use strict';

const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

/** Prints a page to PDF in a hidden window with scripts off and all outside requests blocked. */
module.exports = async function printPdf(html, output) {
  const page = path.join(os.tmpdir(), `swapext-${randomUUID()}.html`);
  const url = pathToFileURL(page).href;
  const isolated = session.fromPartition(`print-${randomUUID()}`);
  isolated.webRequest.onBeforeRequest((request, callback) => {
    callback({ cancel: request.url !== url && !request.url.startsWith('data:') });
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: isolated, javascript: false, sandbox: true },
  });
  try {
    await fs.writeFile(page, html);
    await window.loadURL(url);
    const usesLetter = ['US', 'CA', 'MX'].includes(app.getLocaleCountryCode());
    const pdf = await window.webContents.printToPDF({
      pageSize: usesLetter ? 'Letter' : 'A4',
      printBackground: true,
      margins: { top: 0.8, bottom: 0.8, left: 0.8, right: 0.8 },
    });
    await fs.writeFile(output, pdf);
  } finally {
    window.destroy();
    await fs.rm(page, { force: true });
  }
};
