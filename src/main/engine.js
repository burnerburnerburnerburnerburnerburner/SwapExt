'use strict';

// Runs in its own process so that a heavy or crashing conversion never freezes the window.

const { convert } = require('../converter');

const MAX_PARALLEL = 2;
const port = process.parentPort;
const queue = [];
const running = new Map(); // job id -> AbortController
const prints = new Map(); // job id -> { resolve, reject }
let closing = false;

const send = (message) => port.postMessage(message);

// PDFs are printed by Chromium, which only the main process can do.
const printPdf = (id) => (html, output) => new Promise((resolve, reject) => {
  prints.set(id, { resolve, reject });
  send({ type: 'print', id, html, output });
});

async function start(job) {
  const controller = new AbortController();
  running.set(job.id, controller);
  send({ type: 'started', id: job.id });
  try {
    const result = await convert({
      ...job,
      signal: controller.signal,
      onProgress: (value) => send({ type: 'progress', id: job.id, value }),
      printPdf: printPdf(job.id),
    });
    send({ type: 'done', id: job.id, ...result });
  } catch (error) {
    if (controller.signal.aborted) send({ type: 'cancelled', id: job.id });
    else {
      console.error(error);
      send({ type: 'failed', id: job.id, message: describe(error) });
    }
  } finally {
    running.delete(job.id);
    next();
  }
}

function describe(error) {
  switch (error.code) {
    case 'ENOENT': return 'The file or folder no longer exists';
    case 'EACCES': case 'EPERM': return 'No permission to read the file or save in this folder';
    case 'EBUSY': return 'The file is in use by another program';
    case 'ENOSPC': return 'The disk is full';
    default: return error.message || 'Conversion failed';
  }
}

function next() {
  if (closing) {
    if (!running.size) process.exit(0);
    return;
  }
  while (running.size < MAX_PARALLEL && queue.length) start(queue.shift());
}

function cancel(id) {
  const waiting = queue.findIndex((job) => job.id === id);
  if (waiting >= 0) {
    queue.splice(waiting, 1);
    send({ type: 'cancelled', id });
  } else running.get(id)?.abort();
}

port.on('message', ({ data }) => {
  if (data.type === 'convert') { queue.push(...data.jobs); next(); }
  if (data.type === 'cancel') cancel(data.id);
  if (data.type === 'printed') {
    const print = prints.get(data.id);
    prints.delete(data.id);
    if (data.error) print?.reject(new Error(data.error));
    else print?.resolve();
  }
  if (data.type === 'close') {
    closing = true;
    queue.length = 0;
    for (const controller of running.values()) controller.abort();
    next();
  }
});
