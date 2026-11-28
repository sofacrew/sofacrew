// Single entry point for every call to ffmpeg/ffprobe - never a scattered spawn
// elsewhere in the code (project convention).
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { SHEET_FILE_PATTERN } from './thumbnailPlan.js';
import { completeMasterPlaylist } from './hlsMaster.js';

const execFileAsync = promisify(execFile);

const TEXT_SUBTITLE_CODECS = new Set(['ass', 'ssa', 'subrip', 'srt', 'webvtt']);

export function isTextSubtitleCodec(codecName) {
  return TEXT_SUBTITLE_CODECS.has(codecName);
}

// Duration of the video, not that of the container: on some releases (seen on LANTERN
// HILL S01E12) the container announces a wrong duration (4937 s for a 1425 s episode)
// while the video track carries the right one. It feeds the encoding progress bar and
// the duration shown in the console. Order: duration of the video stream, otherwise its
// DURATION tag (HH:MM:SS.nnn, written by mkvmerge), otherwise the container's duration
// as before.
export function pickDurationSeconds(streams, formatDuration) {
  const video = (streams || []).find((s) => s.codec_type === 'video');
  const fromStream = Number(video?.duration);
  if (Number.isFinite(fromStream) && fromStream > 0) return fromStream;
  const tag = video?.tags?.DURATION ?? video?.tags?.duration;
  const m = /^([0-9]+):([0-9]{2}):([0-9]{2}(?:[.][0-9]+)?)$/.exec(String(tag ?? '').trim());
  if (m) {
    const seconds = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    if (seconds > 0) return seconds;
  }
  return Number(formatDuration) || 0;
}

// Cancellation by the host (see transcodeQueue.cancel). Every function of this file
// that receives a `signal` (AbortSignal) rejects with this error when it is triggered,
// once the ffmpeg process has really ended: the caller can therefore clean up files
// without the risk of finding them still open.
export function createCancelledError() {
  return Object.assign(new Error('Cancelled'), { cancelled: true });
}

// Inspects a source file and returns its streams (video/audio/subtitles/attachments).
export async function probeFile(filePath, { signal } = {}) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      '-show_chapters',
      filePath,
    ], { maxBuffer: 32 * 1024 * 1024, signal }));
  } catch (err) {
    if (signal?.aborted) throw createCancelledError();
    throw err;
  }
  const parsed = JSON.parse(stdout);
  return {
    durationSeconds: pickDurationSeconds(parsed.streams, parsed.format?.duration),
    streams: parsed.streams || [],
    chapters: parsed.chapters || [],
  };
}

// ffmpeg writes its progress on stderr in the form "time=00:01:23.45".
const TIME_RE = /time=(\d+):(\d\d):(\d\d)\.(\d\d)/g;

function parseProgressSeconds(chunk) {
  let seconds = null;
  let match;
  TIME_RE.lastIndex = 0;
  while ((match = TIME_RE.exec(chunk)) !== null) {
    seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 100;
  }
  return seconds;
}

function runFfmpeg(args, { cwd, onProgress, onStderr, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createCancelledError());
      return;
    }
    const proc = spawn('ffmpeg', ['-hide_banner', '-y', ...args], { cwd });
    // We do not use spawn's `signal` option: it rejects as soon as the stop order is given,
    // before the process is dead. Here we kill, then only reject on the real close (see
    // 'close' below).
    const onAbort = () => { proc.kill(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
      if (onStderr) onStderr(text);
      if (onProgress) {
        const seconds = parseProgressSeconds(text);
        if (seconds !== null) onProgress(seconds);
      }
    });
    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(createCancelledError());
      else if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg failed (code ${code}): ${stderr.slice(-4000)}`));
    });
  });
}

// Extracts each text subtitle track (ASS/SRT/...) to a standalone file.
// subtitleStreams: [{ index, relativeIndex, codecName }], outDir: output folder.
export async function extractSubtitles(filePath, subtitleStreams, outDir, { signal } = {}) {
  if (subtitleStreams.length === 0) return;
  const args = ['-i', filePath];
  for (const stream of subtitleStreams) {
    const ext = stream.codecName === 'ass' || stream.codecName === 'ssa' ? 'ass' : 'srt';
    args.push('-map', `0:${stream.index}`, '-c:s', 'copy', `${outDir}/${stream.relativeIndex}.${ext}`);
  }
  await runFfmpeg(args, { signal });
}

// Safe file name for an attachment. The original name comes from the source file (so
// from any release): never trustworthy. ffmpeg >= 8 also refuses to write a name that
// falls outside its restricted character set (spaces are enough: "Adobe Arabic Bold
// Italic.otf"), which made the whole job fail. So we choose the output name ourselves:
// index prefix (uniqueness, never a collision or a special name), restricted
// characters, bounded length. libass identifies a font by its content, not by its file
// name: renaming has no effect on the rendering.
export function safeAttachmentName(index, originalName) {
  const base = String(originalName || '').split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  const rawExt = dot > 0 ? base.slice(dot) : '';
  const ext = /^\.[A-Za-z0-9]{1,5}$/.test(rawExt) ? rawExt.toLowerCase() : '';
  const stem = (dot > 0 ? base.slice(0, dot) : base)
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return `${index}_${stem || 'font'}${ext}`;
}

// Defensive ceiling: each attachment adds an option to the command line, whose length is
// bounded on Windows. A real release carries a few dozen; beyond that it is an abnormal
// file.
const MAX_ATTACHMENTS = 128;

// Dumps the attachments (embedded fonts) into outDir, under names chosen by
// safeAttachmentName. attachments: [{ index, filename }] (from the probe). Returns the
// names written. "-t 0.001 -map 0:v:0" avoids decoding the whole video just to get the
// attachments (checked on the real test file).
export async function extractAttachments(filePath, attachments, outDir, hasVideo, { signal } = {}) {
  const wanted = attachments.slice(0, MAX_ATTACHMENTS);
  if (wanted.length === 0) return [];
  const names = wanted.map((a) => safeAttachmentName(a.index, a.filename));
  const args = [];
  wanted.forEach((a, i) => args.push(`-dump_attachment:${a.index}`, names[i]));
  args.push('-i', filePath, '-t', '0.001');
  if (hasVideo) args.push('-map', '0:v:0');
  args.push('-f', 'null', '-');
  try {
    await runFfmpeg(args, { cwd: outDir, signal });
  } catch (err) {
    // No attachment in the file -> ffmpeg may exit with an error on the video mapping alone;
    // it is not fatal for the transcoding job.
    if (err.cancelled || !/does not contain any stream/i.test(err.message)) throw err;
  }
  return names;
}

// Transcodes the video to H.264 1080p + one HLS rendition per source audio track (lets
// hls.js switch audio track during playback). The audio is copied without re-encoding
// (already AAC in the real use case).
// audioStreams: [{ index, relativeIndex, language, title }]
export async function transcodeToHls(filePath, { videoStreamIndex, audioStreams, outDir, encoder, videoSize, onProgress, signal }) {
  const args = [...encoderGlobalArgs(encoder), '-i', filePath];
  args.push('-map', `0:${videoStreamIndex}`);
  for (const audio of audioStreams) args.push('-map', `0:${audio.index}`);

  args.push(...encoderOutputArgs(encoder));
  args.push('-c:a', 'copy');
  args.push(
    '-f', 'hls',
    '-hls_time', '6',
    '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-master_pl_name', 'master.m3u8',
  );

  const varStreamMapParts = ['v:0,agroup:audio,default:yes'];
  audioStreams.forEach((audio, i) => {
    const name = (audio.title || audio.language || `piste${i}`).replace(/[^a-zA-Z0-9]/g, '');
    const isDefault = i === 0 ? 'yes' : 'no';
    varStreamMapParts.push(
      `a:${i},agroup:audio,language:${audio.language || 'und'},name:${name},default:${isDefault}`,
    );
  });
  args.push('-var_stream_map', varStreamMapParts.join(' '));
  args.push('-hls_segment_filename', `${outDir}/v%v/seg_%d.m4s`);
  args.push(`${outDir}/v%v/stream.m3u8`);

  await runFfmpeg(args, { onProgress, signal });
  // Some ffmpeg versions leave the video out of master.m3u8 (see hlsMaster.js).
  await completeMasterPlaylist(outDir, videoSize);
}

// Thumbnail sheets for the timeline hover preview: one image every `plan.interval`
// seconds, scaled then arranged in a grid (`tile`) in JPEGs sheet_0.jpg, sheet_1.jpg...
// Decodes the whole video on the CPU (about forty seconds for a 24 min episode), the
// hardware encoder is not used.
// plan: see planThumbnails() in thumbnailPlan.js.
// onProgress(seconds): source duration covered. ffmpeg's "time=" cannot be used here (it
// only moves when a sheet is finished, i.e. every interval * columns * rows seconds):
// progress comes from the showinfo lines, one per thumbnail.
//
// Returns { frameCount }: the number of thumbnails really produced, counted by ffmpeg
// itself (showinfo filter, one "n: <number>" line per image). It cannot be deduced from
// the duration: at the end of the video the fps filter rounds in its own way (seen on a
// 180.22 s clip: 36 thumbnails and not 37), and one extra black cell would distort the
// preview of the last seconds. frameCount is 0 if the format of these lines was not
// recognised: the caller then falls back on a cautious estimate.
export async function generateThumbnailSheets(filePath, { videoStreamIndex, plan, outDir, onProgress, signal }) {
  const filter = [
    `fps=1/${plan.interval}`,
    'showinfo',
    `scale=${plan.tileWidth}:${plan.tileHeight}`,
    `tile=${plan.columns}x${plan.rows}`,
  ].join(',');

  // Lines can arrive cut between two stderr chunks: we keep the end of the previous one.
  // The maximum makes the overlap harmless.
  let highestIndex = -1;
  let carry = '';
  const onStderr = (text) => {
    const data = carry + text;
    const highest = highestShowinfoIndex(data);
    carry = data.slice(-200);
    if (highest > highestIndex) {
      highestIndex = highest;
      if (onProgress) onProgress((highestIndex + 1) * plan.interval);
    }
  };

  await runFfmpeg([
    '-i', filePath,
    '-map', `0:${videoStreamIndex}`,
    '-an', '-sn', '-dn',
    '-vf', filter,
    '-q:v', '5',
    '-start_number', '0',
    `${outDir}/${SHEET_FILE_PATTERN}`,
  ], { onStderr, signal });

  return { frameCount: highestIndex + 1 };
}

// Highest image number announced by the showinfo filter in a stderr chunk, -1 if there
// is none. Typical line:
// "[Parsed_showinfo_1 @ 000001...] n:  35 pts: 175 pts_time:175 ..."
const SHOWINFO_FRAME_RE = /Parsed_showinfo_\d+ @ [0-9a-fA-Fx]+\]\s+n:\s*(\d+)\s+pts:/g;

export function highestShowinfoIndex(text) {
  let highest = -1;
  for (const match of String(text).matchAll(SHOWINFO_FRAME_RE)) {
    highest = Math.max(highest, Number(match[1]));
  }
  return highest;
}

// Video encoders tried in order: hardware first (discrete GPUs before integrated ones), then
// the software encoder that works everywhere. The first one that passes a real test
// encode is kept, so an encoder that ffmpeg lists but the machine cannot use is skipped.
//  - name:       ffmpeg encoder name
//  - globalArgs: options that must come before the input (a hardware device)
//  - filter:     video filter chain (hardware encoders that need frames uploaded to the GPU)
//  - args:       quality settings
//  - pixFmt:     output pixel format (null: the filter chain decides)
export const VIDEO_ENCODER_CANDIDATES = [
  { name: 'h264_nvenc', args: ['-preset', 'p4', '-rc', 'vbr', '-cq', '22'], pixFmt: 'yuv420p' },
  { name: 'h264_amf', args: ['-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24'], pixFmt: 'yuv420p' },
  { name: 'h264_qsv', args: ['-preset', 'veryfast', '-global_quality', '23'], pixFmt: 'nv12' },
  {
    name: 'h264_vaapi',
    globalArgs: () => ['-vaapi_device', vaapiDevice()],
    filter: 'format=nv12,hwupload',
    args: ['-qp', '23'],
    pixFmt: null,
  },
  { name: 'libx264', args: ['-preset', 'veryfast', '-crf', '22'], pixFmt: 'yuv420p' },
];

// Render node used by VAAPI (Linux). SOFACREW_VAAPI_DEVICE overrides it, but only with a
// path under /dev/dri/: the value ends up on an ffmpeg command line.
export function vaapiDevice(env = process.env) {
  const wanted = env.SOFACREW_VAAPI_DEVICE;
  const valid = typeof wanted === 'string' && /^\/dev\/dri\/[A-Za-z0-9_.-]+$/.test(wanted) && !wanted.includes('..');
  return valid ? wanted : '/dev/dri/renderD128';
}

export const encoderGlobalArgs = (encoder) => (encoder.globalArgs ? encoder.globalArgs() : []);

// The output-side options that select and drive an encoder (shared by the real encoding and
// the test encode, so a test that passes means the real encoding will start).
export function encoderOutputArgs(encoder) {
  return [
    '-c:v', encoder.name,
    ...(encoder.filter ? ['-vf', encoder.filter] : []),
    ...encoder.args,
    ...(encoder.pixFmt ? ['-pix_fmt', encoder.pixFmt] : []),
  ];
}

// A short synthetic picture, for checking encoders without any video file (see tools/doctor.js).
export const SYNTHETIC_INPUT = ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=1'];

// Encodes half a second with this encoder and throws if it cannot.
// inputArgs: where the picture comes from (['-i', file] or SYNTHETIC_INPUT);
// mapArgs: which stream to take (['-map', '0:0']).
export async function testEncoder(candidate, { inputArgs, mapArgs = [], signal } = {}) {
  await runFfmpeg([
    ...encoderGlobalArgs(candidate),
    ...inputArgs, '-t', '0.5',
    ...mapArgs,
    ...encoderOutputArgs(candidate),
    '-f', 'null', '-',
  ], { signal });
}

export async function pickWorkingEncoder(filePath, videoStreamIndex, { signal } = {}) {
  for (const candidate of VIDEO_ENCODER_CANDIDATES) {
    try {
      await testEncoder(candidate, { inputArgs: ['-i', filePath], mapArgs: ['-map', `0:${videoStreamIndex}`], signal });
      return candidate;
    } catch (err) {
      if (err.cancelled) throw err; // a cancellation is not an encoder failure: we do not try the next one
      // otherwise try the next one
    }
  }
  throw new Error('No working video encoder found (tried NVENC, AMF, QSV, VAAPI and software x264)');
}
