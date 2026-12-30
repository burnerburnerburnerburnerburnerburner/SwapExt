'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, utilityProcess } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { CATEGORIES, detect } = require('../converter/formats');
const printPdf = require('./print');

const MAX_FILES = 1000;
const BACKGROUND = '#111113';

let window;
let engine;
let quitting = false;
const active = new Set(); // ids of jobs the engine still owes an answer for

const notify = (message) => {
  if (window && !window.isDestroyed()) window.webContents.send('job', message);
};

function startEngine() {
  const child = utilityProcess.fork(path.join(__dirname, 'engine.js'), [], { serviceName: 'SwapExt converter' });
  child.on('message', async (message) => {
    if (message.type === 'print') {
      let error;
      try { await printPdf(message.html, message.output); } catch (reason) { error = reason.message; }
      child.postMessage({ type: 'printed', id: message.id, error });
      return;
    }
    if (['done', 'failed', 'cancelled'].includes(message.type)) active.delete(message.id);
    notify(message);
  });
  child.on('exit', () => {
    if (engine === child) engine = undefined;
    if (quitting) return;
    for (const id of active) notify({ type: 'failed', id, message: 'The converter stopped unexpectedly' });
    active.clear();
  });
  return child;
}

/** Lists the files behind dropped paths, looking inside folders. */
async function inspect(paths) {
  const files = [];
  const skipped = [];
  let truncated = false;
  const visit = async (file, depth) => {
    if (files.length >= MAX_FILES) { truncated = true; return; }
    let stat;
    try { stat = await fs.stat(file); } catch { skipped.push(path.basename(file)); return; }
    if (stat.isDirectory()) {
      const entries = await fs.readdir(file, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink() || depth >= 8) continue;
        await visit(path.join(file, entry.name), depth + 1);
      }
      return;
    }
    const type = detect(file);
    if (type) files.push({ path: file, name: path.basename(file), size: stat.size, ...type });
    else skipped.push(path.basename(file));
  };
  for (const file of paths) await visit(file, 0);
  return { files, skipped, truncated };
}

ipcMain.handle('inspect', (_, paths) => inspect(paths));

ipcMain.handle('choose-files', async () => {
  const extensions = Object.values(CATEGORIES).flatMap(({ inputs }) => Object.keys(inputs))
    .map((ext) => ext.split('.').pop());
  const { filePaths } = await dialog.showOpenDialog(window, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Supported files', extensions: [...new Set(extensions)] }, { name: 'All files', extensions: ['*'] }],
  });
  return inspect(filePaths);
});

ipcMain.handle('choose-folder', async () => {
  const { filePaths } = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
  return filePaths[0] ?? null;
});

ipcMain.on('convert', (_, jobs) => {
  engine ??= startEngine();
  for (const { id } of jobs) active.add(id);
  engine.postMessage({ type: 'convert', jobs });
});
ipcMain.on('cancel', (_, id) => engine?.postMessage({ type: 'cancel', id }));
ipcMain.on('reveal', (_, file) => shell.showItemInFolder(file));

function createWindow() {
  window = new BrowserWindow({
    width: 760,
    height: 620,
    minWidth: 520,
    minHeight: 420,
    show: false,
    backgroundColor: BACKGROUND,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: { color: BACKGROUND, symbolColor: '#8b8b93', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  window.once('ready-to-show', () => window.show());
  // The window only ever shows its own page, even if a file is dropped somewhere unexpected.
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.loadFile(path.join(__dirname, '../renderer/index.html'));
}

if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

// Opening the app again brings up the window that is already there.
if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
} else {
  app.quit();
}

app.on('window-all-closed', () => app.quit());

// Lets running conversions stop and remove their unfinished files before the app closes.
app.on('will-quit', (event) => {
  if (!engine || quitting) return;
  event.preventDefault();
  quitting = true;
  const child = engine;
  const timer = setTimeout(() => child.kill(), 4000);
  child.once('exit', () => { clearTimeout(timer); app.quit(); });
  child.postMessage({ type: 'close' });
});
