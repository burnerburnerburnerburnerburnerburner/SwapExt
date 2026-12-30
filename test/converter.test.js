'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const ffmpeg = require('ffmpeg-static');
const sharp = require('sharp');
const tar = require('tar-stream');
const XLSX = require('@e965/xlsx');
const { convert } = require('../src/converter');
const { CATEGORIES, detect, splitName } = require('../src/converter/formats');
const { probe } = require('../src/converter/ffmpeg');

// Otherwise sharp keeps files it opened by path locked, and Windows can't delete them.
sharp.cache(false);

let dir;
const at = (name) => path.join(dir, name);
const write = (name, content) => { fs.writeFileSync(at(name), content); return at(name); };
const read = (file) => fs.readFileSync(file, 'utf8');
const make = (name, ...args) => { execFileSync(ffmpeg, ['-v', 'error', '-y', ...args, at(name)]); return at(name); };

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swapext-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

/** Converts a seed to every output format, then each of those to every other one. */
async function everyPair(category, seed, check, skip = []) {
  const outputs = CATEGORIES[category].outputs.filter((format) => !skip.includes(format));
  const sources = [seed];
  for (const target of detect(seed).targets.filter((format) => outputs.includes(format))) {
    const { output } = await convert({ input: seed, target });
    await check(output, target);
    sources.push(output);
  }
  const outputDir = fs.mkdtempSync(at(`${category}-`));
  for (const input of sources.slice(1)) {
    for (const target of detect(input).targets.filter((format) => outputs.includes(format))) {
      const { output } = await convert({ input, target, outputDir });
      await check(output, target).catch((error) => { throw new Error(`${path.basename(input)} → ${target}: ${error.message}`); });
    }
  }
  assert.deepEqual(fs.readdirSync(outputDir).filter((name) => name.startsWith('.swapext-')), []);
}

test('detects formats, aliases and double extensions', () => {
  assert.equal(detect('a.JPEG').format, 'jpg');
  assert.ok(!detect('a.jpeg').targets.includes('jpg'));
  assert.deepEqual(splitName('C:\\x\\backup.v2.tar.gz'), { stem: 'backup.v2', ext: 'tar.gz' });
  assert.equal(detect('notes.xyz'), null);
  assert.equal(detect('README'), null);
});

test('images: every pair', { timeout: 120000 }, async () => {
  const seed = at('pic.png');
  await sharp({ create: { width: 301, height: 200, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toFile(seed);
  await everyPair('image', seed, async (output, target) => {
    const png = (await convert({ input: output, target: target === 'png' ? 'bmp' : 'png', outputDir: fs.mkdtempSync(at('check-')) })).output;
    const again = target === 'png' ? (await convert({ input: png, target: 'png' })).output : png;
    const { data, info } = await sharp(again).raw().toBuffer({ resolveWithObject: true });
    const middle = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    assert.ok(data[middle] > 240 && data[middle + 1] < 20 && data[middle + 2] < 20, `wrong colour in ${target}`);
  });
});

test('images: animation, transparency, SVG and orientation', async () => {
  const gif = make('anim.gif', '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=5:duration=1');
  const webp = (await convert({ input: gif, target: 'webp' })).output;
  assert.equal((await sharp(webp).metadata()).pages, 5);
  assert.match((await convert({ input: gif, target: 'png' })).note, /first frame/);

  const svg = write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="blue"/></svg>');
  const png = (await convert({ input: svg, target: 'png' })).output;
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, 1024);
  assert.ok(meta.hasAlpha);
  const jpg = (await convert({ input: svg, target: 'jpg' })).output;
  assert.deepEqual([...(await sharp(jpg).raw().toBuffer()).subarray(0, 3)], [255, 255, 255]);

  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } }).withMetadata({ orientation: 6 }).jpeg().toFile(at('turned.jpg'));
  const turned = await sharp((await convert({ input: at('turned.jpg'), target: 'png' })).output).metadata();
  assert.deepEqual([turned.width, turned.height], [20, 40]);
});

test('audio: every pair', { timeout: 180000 }, async () => {
  const seed = make('tone.wav', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2');
  await everyPair('audio', seed, async (output) => {
    const info = await probe(output);
    assert.ok(info.audio);
    // Raw AAC stores no duration, only an estimate.
    if (!output.endsWith('.aac')) assert.ok(Math.abs(info.duration - 2) < 0.3, `duration ${info.duration}`);
  });
});

test('video: every pair, with progress', { timeout: 300000 }, async () => {
  const seed = make('clip.mp4', '-f', 'lavfi', '-i', 'testsrc=size=321x241:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2',
    '-vf', 'crop=320:240', '-pix_fmt', 'yuv420p', '-shortest');
  await everyPair('video', seed, async (output) => {
    const info = await probe(output);
    assert.ok(info.video && info.audio, 'missing a stream');
    assert.ok(Math.abs(info.duration - 2) < 0.4, `duration ${info.duration}`);
  });
  const seen = [];
  await convert({ input: seed, target: 'webm', onProgress: (value) => seen.push(value) });
  assert.ok(seen.length && seen.every((value) => value >= 0 && value <= 1));
});

test('subtitles: every pair', async () => {
  const seed = write('film.srt', '1\n00:00:01,000 --> 00:00:03,500\nHello there\n\n2\n00:00:04,000 --> 00:00:05,000\nGoodbye\n');
  await everyPair('subtitle', seed, async (output) => {
    assert.match(read(output), /Hello there/);
    assert.match(read(output), /0?0:0?1[.,]0/);
  });
});

test('documents: every pair except PDF, which needs the app', { timeout: 60000 }, async () => {
  const seed = write('doc.md', '# Title é\n\nSome **bold** text.\n\n- one\n- two\n\n| A | B |\n|---|---|\n| c1 | c2 |\n');
  await everyPair('document', seed, async (output, target) => {
    const file = target === 'docx' ? (await convert({ input: output, target: 'txt', outputDir: fs.mkdtempSync(at('check-')) })).output : output;
    for (const text of ['Title é', 'bold', 'two', 'c1', 'c2']) assert.ok(read(file).includes(text), `${target} lost "${text}"`);
  }, ['pdf']);
  const docx = (await convert({ input: seed, target: 'docx', outputDir: fs.mkdtempSync(at('d-')) })).output;
  const back = read((await convert({ input: docx, target: 'md' })).output);
  assert.match(back, /^# Title é/m);
  assert.match(back, /\*\*bold\*\*/);
  assert.match(back, /\| c1 \| c2 \|/);
});

test('documents: active and remote content is removed, local images embedded', async () => {
  await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toFile(at('local.png'));
  const page = write('page.html', '<p>Hi</p><script>alert(1)</script><img src="https://example.com/x.png" alt="remote"><img src="local.png"><img src="../secret.png">');
  const { output, note } = await convert({ input: page, target: 'md' });
  assert.match(read(output), /data:image\/png;base64/);
  assert.doesNotMatch(read(output), /alert|example\.com|secret/);
  assert.match(note, /2 linked images/);
});

test('spreadsheets: every pair, keeping text such as leading zeros', async () => {
  const seed = write('table.csv', 'id,name,amount\n007,Zoë,12.5\n12345678901234567890,"a, b",3\n');
  await everyPair('sheet', seed, async (output, target) => {
    const book = ['csv', 'tsv'].includes(target)
      ? XLSX.read(read(output), { type: 'string', raw: true, ...(target === 'tsv' ? { FS: '\t' } : {}) })
      : XLSX.read(fs.readFileSync(output));
    const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
    assert.equal(String(rows[1][0]), '007');
    assert.equal(rows[1][1], 'Zoë');
    assert.equal(String(rows[1][2]), '12.5');
    assert.equal(String(rows[2][0]), '12345678901234567890');
    assert.equal(rows[2][1], 'a, b');
  });
});

test('data: every pair', async () => {
  const value = { config: { name: 'Zoë & co', count: 3, on: true, code: '007', list: ['a', 'b'], nested: { deep: 1.5 } } };
  const seed = write('config.json', JSON.stringify(value));
  await everyPair('data', seed, async (output, target) => {
    const json = target === 'json' ? output : (await convert({ input: output, target: 'json', outputDir: fs.mkdtempSync(at('check-')) })).output;
    assert.deepEqual(JSON.parse(read(json)), value);
  });
  const nulls = write('nulls.json', '{"a": null, "b": 1}');
  assert.match((await convert({ input: nulls, target: 'toml' })).note, /null/);
  const list = write('list.json', '[1, 2]');
  assert.match(read((await convert({ input: list, target: 'xml' })).output), /<item>1<\/item>/);
  await assert.rejects(convert({ input: write('bad.json', '{oops'), target: 'yaml' }), /Invalid JSON/);
});

test('archives: every pair', async () => {
  const pack = tar.pack();
  pack.entry({ name: 'folder', type: 'directory' });
  pack.entry({ name: 'folder/héllo.txt' }, 'hello');
  pack.entry({ name: 'empty.txt' }, '');
  pack.entry({ name: 'big.bin' }, Buffer.alloc(3_000_000, 7));
  pack.finalize();
  const chunks = [];
  for await (const chunk of pack) chunks.push(chunk);
  const seed = write('files.tar', Buffer.concat(chunks));
  await everyPair('archive', seed, async (output, target) => {
    const file = target === 'tar' ? output : (await convert({ input: output, target: 'tar', outputDir: fs.mkdtempSync(at('check-')) })).output;
    const found = {};
    const extract = tar.extract();
    fs.createReadStream(file).pipe(extract);
    for await (const entry of extract) {
      const parts = [];
      for await (const part of entry) parts.push(part);
      found[entry.header.name.replace(/\/$/, '')] = Buffer.concat(parts);
    }
    assert.deepEqual(Object.keys(found).sort(), ['big.bin', 'empty.txt', 'folder', 'folder/héllo.txt']);
    assert.equal(String(found['folder/héllo.txt']), 'hello');
    assert.equal(found['big.bin'].length, 3_000_000);
  });
});

test('never overwrites, and leaves nothing behind on failure or cancel', { timeout: 60000 }, async () => {
  const folder = fs.mkdtempSync(at('safe-'));
  const input = write('keep.json', '{"a":1}');
  fs.writeFileSync(path.join(folder, 'keep.yaml'), 'precious');
  const results = await Promise.all([1, 2].map(() => convert({ input, target: 'yaml', outputDir: folder })));
  assert.deepEqual(results.map((r) => path.basename(r.output)).sort(), ['keep (2).yaml', 'keep (3).yaml']);
  assert.equal(read(path.join(folder, 'keep.yaml')), 'precious');

  const clean = fs.mkdtempSync(at('clean-'));
  for (const [name, target] of [['x.png', 'jpg'], ['x.mp4', 'mkv'], ['x.zip', 'tar'], ['x.tgz', 'zip'], ['x.docx', 'md'], ['x.heic', 'png'], ['x.bmp', 'png']]) {
    await assert.rejects(convert({ input: write(name, 'not really'), target, outputDir: clean }), undefined, name);
  }
  const long = make('long.mp4', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=20', '-preset', 'ultrafast');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1500);
  await assert.rejects(convert({ input: long, target: 'webm', outputDir: clean, signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual(fs.readdirSync(clean), []);
});
