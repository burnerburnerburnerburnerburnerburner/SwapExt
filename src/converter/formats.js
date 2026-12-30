'use strict';

// The single source of truth for what SwapExt can read and write.
// `inputs` maps a file extension to its canonical format name.
const CATEGORIES = {
  image: {
    label: 'Image',
    inputs: {
      jpg: 'jpg', jpeg: 'jpg', jfif: 'jpg', png: 'png', webp: 'webp', avif: 'avif',
      gif: 'gif', tif: 'tiff', tiff: 'tiff', bmp: 'bmp', ico: 'ico', svg: 'svg',
      heic: 'heic', heif: 'heic', psd: 'psd', tga: 'tga',
    },
    outputs: ['jpg', 'png', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico'],
  },
  audio: {
    label: 'Audio',
    inputs: {
      mp3: 'mp3', wav: 'wav', flac: 'flac', ogg: 'ogg', oga: 'ogg', opus: 'opus', m4a: 'm4a',
      aac: 'aac', aif: 'aiff', aiff: 'aiff', wma: 'wma', amr: 'amr', ac3: 'ac3',
    },
    outputs: ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'opus', 'aac', 'aiff', 'wma'],
  },
  video: {
    label: 'Video',
    inputs: {
      mp4: 'mp4', m4v: 'm4v', mov: 'mov', mkv: 'mkv', webm: 'webm', avi: 'avi', wmv: 'wmv',
      flv: 'flv', mpg: 'mpg', mpeg: 'mpg', '3gp': '3gp', ogv: 'ogv', mts: 'mts', m2ts: 'mts', ts: 'ts',
    },
    outputs: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv'],
  },
  document: {
    label: 'Document',
    inputs: {
      docx: 'docx', pdf: 'pdf', md: 'md', markdown: 'md', html: 'html', htm: 'html', txt: 'txt',
    },
    outputs: ['pdf', 'docx', 'md', 'html', 'txt'],
  },
  sheet: {
    label: 'Spreadsheet',
    inputs: { xlsx: 'xlsx', xlsm: 'xlsm', xls: 'xls', ods: 'ods', csv: 'csv', tsv: 'tsv' },
    outputs: ['xlsx', 'xls', 'ods', 'csv', 'tsv'],
  },
  data: {
    label: 'Data',
    inputs: { json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml' },
    outputs: ['json', 'yaml', 'toml', 'xml'],
  },
  subtitle: {
    label: 'Subtitles',
    inputs: { srt: 'srt', vtt: 'vtt', ass: 'ass', ssa: 'ass' },
    outputs: ['srt', 'vtt', 'ass'],
  },
  archive: {
    label: 'Archive',
    inputs: { zip: 'zip', tar: 'tar', 'tar.gz': 'tar.gz', tgz: 'tar.gz' },
    outputs: ['zip', 'tar', 'tar.gz'],
  },
};

const byExtension = new Map();
for (const [category, { inputs }] of Object.entries(CATEGORIES)) {
  for (const [ext, format] of Object.entries(inputs)) byExtension.set(ext, { category, format });
}

/** Splits "a/photo.final.png" into its base name and extension, knowing about ".tar.gz". */
function splitName(fileName) {
  const base = fileName.split(/[\\/]/).pop();
  const match = /^(.+?)\.(tar\.gz)$/i.exec(base) || /^(.+)\.([^.]+)$/.exec(base);
  return match ? { stem: match[1], ext: match[2].toLowerCase() } : { stem: base, ext: '' };
}

/** Returns { category, label, format, ext, targets }, or null when the file isn't supported. */
function detect(fileName) {
  const { ext } = splitName(fileName);
  const hit = byExtension.get(ext);
  if (!hit) return null;
  const { label, outputs } = CATEGORIES[hit.category];
  return { ...hit, ext, label, targets: outputs.filter((out) => out !== hit.format) };
}

module.exports = { CATEGORIES, detect, splitName };
