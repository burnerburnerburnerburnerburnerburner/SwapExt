'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { detect, splitName } = require('./formats');

// Loaded on first use so that starting the app stays quick.
const converters = {
  image: () => require('./image'),
  audio: () => require('./media').audio,
  video: () => require('./media').video,
  subtitle: () => require('./media').subtitle,
  document: () => require('./document'),
  sheet: () => require('./sheet'),
  data: () => require('./data'),
  archive: () => require('./archive'),
};

/** Claims an unused name such as "photo (2).webp" by creating it, so nothing is ever overwritten. */
async function reserveOutput(dir, stem, ext) {
  for (let n = 1; ; n += 1) {
    const candidate = path.join(dir, `${stem}${n === 1 ? '' : ` (${n})`}.${ext}`);
    try {
      await (await fs.open(candidate, 'wx')).close();
      return candidate;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

/**
 * Converts one file. The result is written to a temporary file beside its destination
 * and only takes the final name once it is complete.
 *
 * @param {object} job
 * @param {string} job.input      Absolute path of the source file
 * @param {string} job.target     Format to convert to
 * @param {string} [job.outputDir] Defaults to the source file's folder
 * @param {AbortSignal} [job.signal]
 * @param {(fraction: number) => void} [job.onProgress]
 * @param {(html: string, output: string) => Promise<void>} [job.printPdf]
 * @returns {Promise<{ output: string, note?: string }>}
 */
async function convert({ input, target, outputDir, signal, onProgress = () => {}, printPdf }) {
  const source = detect(input);
  if (!source) throw new Error('This file type isn’t supported');
  if (!source.targets.includes(target)) {
    throw new Error(`Can’t convert ${source.ext.toUpperCase()} to ${target.toUpperCase()}`);
  }

  const dir = outputDir || path.dirname(input);
  const temp = path.join(dir, `.swapext-${randomUUID()}.${target}`);
  let reserved;
  try {
    signal?.throwIfAborted();
    reserved = await reserveOutput(dir, splitName(input).stem, target);
    const result = await converters[source.category]()({
      input, output: temp, from: source.format, to: target, signal, onProgress, printPdf,
    });
    signal?.throwIfAborted();
    await fs.rename(temp, reserved);
    return { output: reserved, note: result?.note };
  } catch (error) {
    await fs.rm(temp, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    if (reserved) await fs.rm(reserved, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { convert };
