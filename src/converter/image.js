'use strict';

const fs = require('node:fs/promises');
const sharp = require('sharp');
const { decodeStill } = require('./ffmpeg');

const ANIMATED = ['gif', 'webp'];
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256];

async function open(input, from, to, signal) {
  if (from === 'heic') {
    const decode = require('heic-convert');
    const png = await decode({ buffer: await fs.readFile(input), format: 'PNG' });
    return sharp(Buffer.from(png));
  }
  if (['bmp', 'ico', 'psd', 'tga'].includes(from)) return sharp(await decodeStill(input, signal));

  const bytes = await fs.readFile(input);
  const animated = ANIMATED.includes(from) && ANIMATED.includes(to);
  if (from !== 'svg') return sharp(bytes, { animated }).autoOrient();

  // SVGs scale freely, so small ones are rendered at a useful size instead of, say, 24 px.
  const { width = 1024, height = 1024, density = 72 } = await sharp(bytes).metadata();
  const scale = Math.max(1, 1024 / Math.max(width, height));
  return sharp(bytes, { density: Math.min(density * scale, 100000) });
}

/** 24-bit bottom-up BMP, which every reader understands. */
async function toBmp(image) {
  const { data, info } = await image.flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bmp = Buffer.alloc(54 + stride * height);
  bmp.write('BM', 0, 'latin1');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y += 1) {
    let out = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * channels;
      bmp[out++] = data[at + Math.min(2, channels - 1)];
      bmp[out++] = data[at + (channels > 2 ? 1 : 0)];
      bmp[out++] = data[at];
    }
  }
  return bmp;
}

/** Icon holding a PNG for each standard size up to the size of the source. */
async function toIco(image) {
  const source = await image.png().toBuffer();
  const { width, height } = await sharp(source).metadata();
  const longest = Math.max(width, height);
  const sizes = ICON_SIZES.filter((size) => size <= longest);
  if (!sizes.length) sizes.push(ICON_SIZES[0]);
  const pngs = await Promise.all(sizes.map((size) => sharp(source)
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha().png().toBuffer()));

  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    header[at] = size % 256; // 256 is stored as 0
    header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(pngs[i].length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += pngs[i].length;
  });
  return Buffer.concat([header, ...pngs]);
}

const encoders = {
  jpg: (image) => image.flatten({ background: '#fff' }).keepExif().jpeg({ quality: 92, mozjpeg: true }).toBuffer(),
  png: (image) => image.keepExif().png().toBuffer(),
  webp: (image) => image.keepExif().webp({ quality: 90 }).toBuffer(),
  avif: (image) => image.keepExif().avif({ quality: 70 }).toBuffer(),
  tiff: (image) => image.keepExif().tiff({ compression: 'lzw' }).toBuffer(),
  gif: (image) => image.gif().toBuffer(),
  bmp: toBmp,
  ico: toIco,
};

module.exports = async function convertImage({ input, output, from, to, signal }) {
  let bytes;
  let note;
  try {
    const image = await open(input, from, to, signal);
    if (ANIMATED.includes(from) && !ANIMATED.includes(to)) {
      const { pages = 1 } = await image.metadata();
      if (pages > 1) note = 'Only the first frame was kept';
    }
    bytes = await encoders[to](image);
  } catch (error) {
    if (/unsupported image format|corrupt|not a HEIC/i.test(error.message)) {
      throw new Error('The file is damaged or isn’t what its extension says', { cause: error });
    }
    throw error;
  }
  await fs.writeFile(output, bytes);
  return { note };
};
