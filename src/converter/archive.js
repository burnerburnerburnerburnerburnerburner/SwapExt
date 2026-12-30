'use strict';

const fs = require('node:fs');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const { createGunzip, createGzip } = require('node:zlib');
const tar = require('tar-stream');
const yauzl = require('yauzl');
const yazl = require('yazl');

// Entries stream straight from one archive to the other. Nothing is unpacked to disk, so an
// archive with hostile paths can't write anywhere.

async function zipToTar(input, pack, signal) {
  const zip = await yauzl.openPromise(input);
  let skipped = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      if (entry.isEncrypted?.() ?? (entry.generalPurposeBitFlag & 1)) throw new Error('This archive is password-protected');
      const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
      if ((mode & 0o170000) === 0o120000) { skipped += 1; continue; }
      const isDirectory = entry.fileName.endsWith('/');
      const header = {
        name: entry.fileName,
        mtime: entry.getLastModDate(),
        mode: (mode & 0o777) || (isDirectory ? 0o755 : 0o644),
        size: isDirectory ? 0 : entry.uncompressedSize,
        type: isDirectory ? 'directory' : 'file',
      };
      if (isDirectory) pack.entry(header);
      else await pipeline(await zip.openReadStreamPromise(entry), pack.entry(header), { signal });
    }
  } finally {
    zip.close();
  }
  pack.finalize();
  return skipped;
}

async function tarToZip(extract, zip) {
  let skipped = 0;
  for await (const entry of extract) {
    const { name, mtime, mode, type } = entry.header;
    // yazl refuses absolute and parent paths, so they are made relative first.
    const safe = name.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.' && part !== '..' && !/^[a-z]:$/i.test(part)).join('/');
    if (safe && type === 'directory') {
      zip.addEmptyDirectory(safe, { mtime, mode: 0o040000 | (mode & 0o777) });
      entry.resume();
    } else if (safe && (type === 'file' || type === 'contiguous-file')) {
      zip.addReadStream(entry, safe, { mtime, mode: 0o100000 | (mode & 0o777) });
      await once(entry, 'end');
    } else {
      if (safe) skipped += 1;
      entry.resume();
    }
  }
  zip.end();
  return skipped;
}

module.exports = async function convertArchive({ input, output, from, to, signal }) {
  const sink = fs.createWriteStream(output);
  let skipped = 0;
  try {
    if (from === 'zip') {
      const pack = tar.pack();
      const writing = to === 'tar.gz' ? pipeline(pack, createGzip(), sink, { signal }) : pipeline(pack, sink, { signal });
      const reading = zipToTar(input, pack, signal).catch((error) => { pack.destroy(error); throw error; });
      [skipped] = await Promise.all([reading, writing]);
    } else if (to === 'zip') {
      const extract = tar.extract();
      const zip = new yazl.ZipFile();
      const source = fs.createReadStream(input);
      const feeding = from === 'tar.gz' ? pipeline(source, createGunzip(), extract, { signal }) : pipeline(source, extract, { signal });
      const writing = pipeline(zip.outputStream, sink, { signal });
      const reading = tarToZip(extract, zip).catch((error) => { zip.outputStream.destroy(error); throw error; });
      [skipped] = await Promise.all([reading, feeding, writing]);
    } else {
      await pipeline(fs.createReadStream(input), from === 'tar' ? createGzip() : createGunzip(), sink, { signal });
    }
  } catch (error) {
    if (!sink.closed) { sink.destroy(); await once(sink, 'close').catch(() => {}); }
    if (/password/.test(error.message) || error.name === 'AbortError') throw error;
    throw new Error('This archive is damaged or isn’t what its extension says', { cause: error });
  }
  return { note: skipped ? `${skipped} link${skipped > 1 ? 's' : ''} inside the archive left out` : undefined };
};
