import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  probeFile,
  extractSubtitles,
  extractAttachments,
  transcodeToHls,
  pickWorkingEncoder,
  isTextSubtitleCodec,
  generateThumbnailSheets,
  createCancelledError,
} from './ffmpegWrapper.js';
import { planThumbnails, buildThumbnailManifest } from './thumbnailPlan.js';
import { classifyChapters } from './chapters.js';

// A stable id that is safe for a file path (used in URLs and as a folder name under
// cache/).
export function computeMediaId(relativeSourcePath) {
  return crypto.createHash('sha1').update(relativeSourcePath).digest('hex').slice(0, 16);
}

async function writeManifest(mediaDir, manifest) {
  await fs.mkdir(mediaDir, { recursive: true });
  await fs.writeFile(path.join(mediaDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

function classifyStreams(streams) {
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s, relativeIndex) => ({
      index: s.index,
      relativeIndex,
      language: s.tags?.language || 'und',
      title: s.tags?.title || null,
    }));
  const subtitles = streams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s, relativeIndex) => ({
      index: s.index,
      relativeIndex,
      codecName: s.codec_name,
      language: s.tags?.language || 'und',
      title: s.tags?.title || null,
      forced: s.disposition?.forced === 1,
      default: s.disposition?.default === 1,
    }));
  const attachments = streams
    .filter((s) => s.codec_type === 'attachment')
    .map((s) => ({ index: s.index, filename: s.tags?.filename || s.tags?.FILENAME || null }));
  return { video, audio, subtitles, attachments };
}

const progress01 = (callback, ratio) => {
  if (callback && Number.isFinite(ratio)) callback(Math.min(1, Math.max(0, ratio)));
};

// Generates a media's thumbnail sheets in <mediaDir>/thumbs and returns the manifest's
// `thumbnails` block. Writes first into a neighbouring folder then puts it in place in
// one go: a failure along the way never leaves a half-written set of sheets, nor erases
// the old one.
async function buildThumbnails({ sourcePath, mediaDir, mediaId, video, durationSeconds, log, onProgress, signal }) {
  const plan = planThumbnails({
    durationSeconds,
    width: video.width,
    height: video.height,
    sampleAspectRatio: video.sample_aspect_ratio,
  });
  if (!plan) throw new Error('unknown video duration or dimensions');

  const thumbsDir = path.join(mediaDir, 'thumbs');
  const nextDir = path.join(mediaDir, 'thumbs.next');
  await fs.rm(nextDir, { recursive: true, force: true });
  await fs.mkdir(nextDir, { recursive: true });

  log(`[${mediaId}] previews: one thumbnail every ${plan.interval}s (about ${plan.minCount})`);
  let block;
  try {
    const { frameCount } = await generateThumbnailSheets(sourcePath, {
      videoStreamIndex: video.index,
      plan,
      outDir: nextDir,
      onProgress: (seconds) => progress01(onProgress, seconds / durationSeconds),
      signal,
    });
    if (frameCount === 0) log(`[${mediaId}] previews: thumbnail count not read from the ffmpeg output, using a cautious estimate`);
    block = buildThumbnailManifest(plan, frameCount);
    for (const sheet of block.sheets) {
      await fs.access(path.join(nextDir, path.basename(sheet)));
    }
  } catch (err) {
    await fs.rm(nextDir, { recursive: true, force: true });
    throw err;
  }

  const replaced = await fs.stat(thumbsDir).then(() => true, () => false);
  if (replaced) log(`[${mediaId}] previews: replacing the existing sheets`);
  await fs.rm(thumbsDir, { recursive: true, force: true });
  await fs.rename(nextDir, thumbsDir);
  log(`[${mediaId}] previews: ${block.count} thumbnails in ${block.sheets.length} sheet(s)`);
  return block;
}

// Completes an already encoded media, without touching the encoding: adds what it
// lacks (timeline previews, chapters). Chapters only cost one probe; previews a single
// decoding pass over the source (a few tens of seconds). `force` regenerates the
// previews even if they exist. Started by hand from the console (like encoding), never
// automatically. A failure or a cancellation does not touch the manifest: the media
// stays "ready", simply without what was missing.
export async function runPreviewsJob({ sourcePath, relativeSourcePath, cacheDir, onLog, onProgress, signal, force = false }) {
  const log = onLog || (() => {});
  const mediaId = computeMediaId(relativeSourcePath);
  const mediaDir = path.join(cacheDir, mediaId);

  const manifest = JSON.parse(await fs.readFile(path.join(mediaDir, 'manifest.json'), 'utf8'));
  if (manifest.status !== 'ready') throw new Error('media not encoded yet: encode it before completing it');

  const needThumbnails = force || !manifest.thumbnails;
  // `chapters` absent = never probed; [] = probed, the file has none.
  const needChapters = manifest.chapters === undefined;
  if (!needThumbnails && !needChapters) {
    log(`[${mediaId}] nothing to complete: ${manifest.title}`);
    return;
  }

  const probe = await probeFile(sourcePath, { signal });
  const { video } = classifyStreams(probe.streams);
  if (!video) throw new Error('no video stream found in the source file');

  const next = { ...manifest, updatedAt: new Date().toISOString() };
  if (needChapters) {
    next.chapters = classifyChapters(probe.chapters, probe.durationSeconds);
    log(`[${mediaId}] chapters: ${next.chapters.length}`);
  }
  if (needThumbnails) {
    // buildThumbnails cleans its working folder before propagating an error.
    next.thumbnails = await buildThumbnails({
      sourcePath,
      mediaDir,
      mediaId,
      video,
      durationSeconds: probe.durationSeconds,
      log,
      onProgress,
      signal,
    });
  }
  await writeManifest(mediaDir, next);
  log(`[${mediaId}] completion finished: ${manifest.title}`);
}

// Processes a source file from end to end: probe -> fonts -> subtitles -> HLS
// video+audio -> previews -> final manifest. Never called on the fly during playback,
// only in the background, on the host's request (see transcodeQueue.js).
export async function runTranscodeJob({ sourcePath, relativeSourcePath, cacheDir, onLog, onProgress, onPhase, signal }) {
  const log = onLog || (() => {});
  const progress = onProgress || (() => {});
  const phase = onPhase || (() => {});
  const mediaId = computeMediaId(relativeSourcePath);
  const mediaDir = path.join(cacheDir, mediaId);
  const title = path.basename(relativeSourcePath, path.extname(relativeSourcePath));

  await writeManifest(mediaDir, {
    id: mediaId,
    title,
    sourceRelPath: relativeSourcePath,
    status: 'processing',
    updatedAt: new Date().toISOString(),
  });

  try {
    log(`[${mediaId}] probe: ${relativeSourcePath}`);
    const probe = await probeFile(sourcePath, { signal });
    const { video, audio, subtitles, attachments } = classifyStreams(probe.streams);
    if (!video) throw new Error('no video stream found in the source file');
    if (audio.length === 0) throw new Error('no audio stream found in the source file');

    const textSubtitles = subtitles.filter((s) => isTextSubtitleCodec(s.codecName));
    const skippedSubtitles = subtitles.filter((s) => !isTextSubtitleCodec(s.codecName));
    if (skippedSubtitles.length > 0) {
      log(`[${mediaId}] ${skippedSubtitles.length} non-text subtitle track(s) ignored (e.g. PGS) - no ASS rendering possible for them`);
    }

    const fontsDir = path.join(mediaDir, 'fonts');
    const subsDir = path.join(mediaDir, 'subs');
    const hlsDir = path.join(mediaDir, 'hls');
    // Starts from an empty folder: a previous interrupted attempt may have left fonts there
    // under another name, which would end up duplicated in the manifest.
    await fs.rm(fontsDir, { recursive: true, force: true });
    await fs.mkdir(fontsDir, { recursive: true });
    await fs.mkdir(subsDir, { recursive: true });
    await fs.mkdir(hlsDir, { recursive: true });

    if (attachments.length > 0) {
      log(`[${mediaId}] extracting ${attachments.length} attachment(s) (embedded fonts)`);
      await extractAttachments(sourcePath, attachments, fontsDir, true, { signal });
    }

    if (textSubtitles.length > 0) {
      log(`[${mediaId}] extracting ${textSubtitles.length} subtitle track(s)`);
      await extractSubtitles(sourcePath, textSubtitles, subsDir, { signal });
    }

    log(`[${mediaId}] looking for a working video encoder`);
    const encoder = await pickWorkingEncoder(sourcePath, video.index, { signal });
    log(`[${mediaId}] HLS encoding with ${encoder.name} (${audio.length} audio track(s))`);
    await transcodeToHls(sourcePath, {
      videoStreamIndex: video.index,
      audioStreams: audio,
      outDir: hlsDir,
      encoder,
      videoSize: { width: video.width, height: video.height },
      signal,
      onProgress: (seconds) => {
        if (probe.durationSeconds > 0) {
          progress(Math.min(1, seconds / probe.durationSeconds));
        }
      },
    });

    // The previews are a comfort: a failure here must never make the media unusable (the
    // video, audio and subtitles are ready).
    let thumbnails = null;
    phase('previews');
    try {
      thumbnails = await buildThumbnails({
        sourcePath,
        mediaDir,
        mediaId,
        video,
        durationSeconds: probe.durationSeconds,
        log,
        onProgress: progress,
        signal,
      });
    } catch (err) {
      if (err.cancelled) throw err;
      log(`[${mediaId}] previews not generated (${err.message.split('\n')[0]}) - the media stays playable without previews`);
    }

    const fontFiles = (await fs.readdir(fontsDir).catch(() => [])).sort();

    const manifest = {
      id: mediaId,
      title,
      sourceRelPath: relativeSourcePath,
      status: 'ready',
      durationSeconds: probe.durationSeconds,
      encoder: encoder.name,
      audioTracks: audio.map((a, i) => ({
        index: i,
        language: a.language,
        title: a.title,
        default: i === 0,
      })),
      subtitleTracks: textSubtitles.map((s, i) => ({
        index: i,
        language: s.language,
        title: s.title,
        forced: s.forced,
        default: s.default,
        file: `subs/${i}.${s.codecName === 'ass' || s.codecName === 'ssa' ? 'ass' : 'srt'}`,
      })),
      fonts: fontFiles.map((f) => `fonts/${f}`),
      chapters: classifyChapters(probe.chapters, probe.durationSeconds),
      thumbnails,
      hlsMasterPlaylist: 'hls/master.m3u8',
      updatedAt: new Date().toISOString(),
    };
    await writeManifest(mediaDir, manifest);
    log(`[${mediaId}] done: ${title}`);
    return manifest;
  } catch (err) {
    if (err.cancelled || signal?.aborted) {
      // Cancellation by the host: what is written is partial and therefore unusable
      // (including for a re-encoding, which overwrites the old cache in place). We delete
      // this media's folder, the action is logged, and the source file simply becomes "not
      // encoded" again.
      log(`[${mediaId}] encoding cancelled by the host: partial cache deleted (${title})`);
      await fs.rm(mediaDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
        .catch((rmErr) => log(`[${mediaId}] incomplete cleanup after cancellation: ${rmErr.message}`));
      throw err.cancelled ? err : createCancelledError();
    }
    await writeManifest(mediaDir, {
      id: mediaId,
      title,
      sourceRelPath: relativeSourcePath,
      status: 'error',
      error: err.message,
      updatedAt: new Date().toISOString(),
    });
    throw err;
  }
}
