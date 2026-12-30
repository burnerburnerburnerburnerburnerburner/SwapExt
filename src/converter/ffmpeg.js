'use strict';

const { spawn } = require('node:child_process');

// Inside a packaged app the binary lives next to the asar archive, not in it.
const binary = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

// Playlists and similar inputs can name other resources; only local files may be opened.
const LOCAL_ONLY = ['-protocol_whitelist', 'file,pipe'];

function run(args, { signal, onStdout, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-hide_banner', '-nostdin', ...args], { windowsHide: true, signal });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => (onStdout ? onStdout(String(chunk)) : chunks.push(chunk)));
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-64 * 1024); });
    let failure;
    child.on('error', (error) => { failure = error; if (child.pid === undefined) reject(error); });
    // "close" means the process is gone, so its output file can safely be removed.
    child.on('close', (code) => {
      if (failure) return reject(failure);
      const stdout = Buffer.concat(chunks);
      resolve({ code, stderr, stdout: encoding === 'buffer' ? stdout : stdout.toString() });
    });
  });
}

function explain(stderr) {
  if (/No space left/i.test(stderr)) return 'The disk is full';
  if (/Invalid data found|moov atom not found|could not find codec/i.test(stderr)) {
    return 'The file is damaged or isn’t what its extension says';
  }
  const lines = stderr.trim().split(/\r?\n/).filter((line) => !/^Conversion failed/i.test(line));
  return `Conversion failed: ${(lines.pop() || 'unknown error').slice(0, 200)}`;
}

/** Reads duration (seconds) and stream descriptions from ffmpeg's own summary of a file. */
async function probe(input, signal) {
  const { stderr } = await run([...LOCAL_ONLY, '-i', input], { signal });
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  const streams = [...stderr.matchAll(/^\s*Stream #0:\d+.*?: (Video|Audio|Subtitle): (\w+)(.*)$/gm)]
    .map(([, type, codec, details]) => ({ type: type.toLowerCase(), codec, details }));
  if (!streams.length) throw new Error(explain(stderr));
  return {
    duration: time ? time[1] * 3600 + time[2] * 60 + Number(time[3]) : 0,
    video: streams.find((s) => s.type === 'video' && !s.details.includes('(attached pic)')),
    audio: streams.find((s) => s.type === 'audio'),
    hasSubtitles: streams.some((s) => s.type === 'subtitle'),
  };
}

async function transcode({ input, output, args, duration = 0, signal, onProgress }) {
  const { code, stderr } = await run([
    '-y', '-v', 'error', ...LOCAL_ONLY, '-i', input, ...args, '-progress', 'pipe:1', output,
  ], {
    signal,
    onStdout: (text) => {
      const micros = [...text.matchAll(/out_time_us=(\d+)/g)].pop();
      if (micros && duration) onProgress?.(Math.min(micros[1] / 1e6 / duration, 0.99));
    },
  });
  if (code !== 0) throw new Error(explain(stderr));
}

/** Decodes a still image ffmpeg understands (BMP, ICO, PSD, TGA) into PNG bytes. */
async function decodeStill(input, signal) {
  const { code, stderr, stdout } = await run([
    '-v', 'error', ...LOCAL_ONLY, '-i', input, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], { signal, encoding: 'buffer' });
  if (code !== 0 || !stdout.length) throw new Error(explain(stderr));
  return stdout;
}

module.exports = { probe, transcode, decodeStill };
