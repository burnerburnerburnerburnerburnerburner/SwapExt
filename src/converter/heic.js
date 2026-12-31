'use strict';

const { crc32, deflateSync } = require('node:zlib');
const sharp = require('sharp');

const PNG_HEADER_END = 33; // signature plus the IHDR chunk

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Returns bare EXIF data marked as upright, because the decoder has already turned the pixels. */
function uprightExif(exif) {
  const tiff = Buffer.from(exif.subarray(0, 6).toString('latin1') === 'Exif\0\0' ? exif.subarray(6) : exif);
  try {
    const little = tiff.toString('latin1', 0, 2) === 'II';
    const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    for (let i = 0; i < u16(start); i += 1) {
      const entry = start + 2 + i * 12;
      if (u16(entry) !== 0x0112) continue;
      if (little) tiff.writeUInt16LE(1, entry + 8);
      else tiff.writeUInt16BE(1, entry + 8);
    }
    return tiff;
  } catch {
    return null; // Malformed EXIF isn't worth failing a photo over.
  }
}

/**
 * Decodes HEIC to PNG. The decoder returns bare pixels, so the photo's colour profile and EXIF
 * are put back: without the profile, iPhone colours (Display P3) would look washed out.
 */
module.exports = async function decodeHeic(bytes) {
  const png = Buffer.from(await require('heic-convert')({ buffer: bytes, format: 'PNG' }));
  // sharp can't decode HEIC pixels here, but it can read what describes them.
  const { icc, exif, hasAlpha } = await sharp(bytes).metadata().catch(() => ({ hasAlpha: true }));
  const extras = [];
  if (icc) extras.push(chunk('iCCP', Buffer.concat([Buffer.from('icc\0\0', 'latin1'), deflateSync(icc)])));
  const tiff = exif && uprightExif(exif);
  if (tiff) extras.push(chunk('eXIf', tiff));
  const image = sharp(Buffer.concat([png.subarray(0, PNG_HEADER_END), ...extras, png.subarray(PNG_HEADER_END)]));
  return hasAlpha ? image : image.removeAlpha();
};
