'use strict';

const { probe, transcode } = require('./ffmpeg');

// Sources with more than 16 bits per sample keep their depth in lossless targets.
const isHighDepth = ({ codec, details }) => /^(flac|alac|pcm_)/.test(codec) && /s32|24 bit|s24|flt/.test(codec + details);

const AUDIO_ARGS = {
  mp3: () => ['-c:a', 'libmp3lame', '-q:a', '0'],
  wav: (hi) => ['-c:a', hi ? 'pcm_s24le' : 'pcm_s16le'],
  flac: (hi) => ['-c:a', 'flac', '-sample_fmt', hi ? 's32' : 's16'],
  m4a: () => ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'],
  ogg: () => ['-c:a', 'libvorbis', '-q:a', '7'],
  opus: () => ['-c:a', 'libopus', '-b:a', '160k', '-af', 'aformat=channel_layouts=7.1|5.1|stereo|mono'],
  aac: () => ['-c:a', 'aac', '-b:a', '256k'],
  aiff: (hi) => ['-c:a', hi ? 'pcm_s24be' : 'pcm_s16be'],
  wma: () => ['-c:a', 'wmav2', '-b:a', '192k', '-ac', '2'],
};

async function audio({ input, output, to, signal, onProgress }) {
  const info = await probe(input, signal);
  if (!info.audio) throw new Error('No audio found in this file');
  const args = ['-map', '0:a:0', '-vn', '-map_metadata', '0', ...AUDIO_ARGS[to](isHighDepth(info.audio))];
  await transcode({ input, output, args, duration: info.duration, signal, onProgress });
}

const EVEN_SIZE = ['-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
const H264 = ['-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', ...EVEN_SIZE];

/** Picks stream copying where the target can hold the original streams, which is instant and lossless. */
function videoArgs(from, to, { video: v, audio: a }) {
  const has = (stream, codecs) => stream && codecs.includes(stream.codec);

  if (['mp4', 'mov', 'mkv'].includes(to)) {
    const copyVideo = ['mp4', 'm4v', 'mov', 'mkv'].includes(from) && has(v, ['h264', 'hevc']);
    return [
      ...(copyVideo ? ['-c:v', 'copy', ...(v.codec === 'hevc' && to !== 'mkv' ? ['-tag:v', 'hvc1'] : [])] : H264),
      ...(has(a, ['aac', 'mp3']) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
      ...(to === 'mkv' ? [] : ['-movflags', '+faststart']),
    ];
  }
  if (to === 'webm') {
    const copyVideo = from === 'mkv' && has(v, ['vp8', 'vp9', 'av1']);
    return [
      ...(copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1',
        '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p']),
      ...(has(a, ['opus', 'vorbis']) ? ['-c:a', 'copy'] : ['-c:a', 'libopus', '-b:a', '160k',
        '-af', 'aformat=channel_layouts=7.1|5.1|stereo|mono']),
    ];
  }
  if (to === 'avi') return ['-c:v', 'mpeg4', '-q:v', '3', '-pix_fmt', 'yuv420p', ...EVEN_SIZE, '-c:a', 'libmp3lame', '-q:a', '2'];
  return ['-c:v', 'wmv2', '-q:v', '3', '-pix_fmt', 'yuv420p', ...EVEN_SIZE, '-c:a', 'wmav2', '-b:a', '192k', '-ac', '2'];
}

async function video({ input, output, from, to, signal, onProgress }) {
  const info = await probe(input, signal);
  if (!info.video) throw new Error('No video found in this file');
  const args = ['-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '0', ...videoArgs(from, to, info)];
  await transcode({ input, output, args, duration: info.duration, signal, onProgress });
  return info.hasSubtitles ? { note: 'Subtitle tracks weren’t carried over' } : undefined;
}

async function subtitle({ input, output, signal }) {
  await transcode({ input, output, args: [], signal });
}

module.exports = { audio, video, subtitle };
