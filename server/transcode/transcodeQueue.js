import path from 'node:path';

import { runTranscodeJob, runPreviewsJob, computeMediaId } from './transcodeJob.js';

// Transcoding queue, driven by hand from the console. Design choice: no automatic
// encoding when a file is dropped - it appears in the console, and the host decides when
// to transcode it. The list of files does not depend on this queue: it is re-read from
// the disk on each call of /api/admin/files. A single job at a time (FIFO) so as not to
// saturate the hardware encoder.

// Below this progress threshold, the estimate would be noisy (the encoder has just
// started, two measurement points too close together extrapolate anything) - no ETA
// shown before, only the percentage.
const MIN_PROGRESS_FOR_ETA = 0.03;

// Linear extrapolation from the elapsed time and the progress: assumes a roughly
// constant encoding speed, true in CQP mode (fixed quality, not a target bitrate) but
// still an estimate - a scene more complex than average can make it vary from one
// refresh to the next, it is not an exact countdown.
export function estimateEtaSeconds(progress, elapsedMs) {
  if (!(progress >= MIN_PROGRESS_FOR_ETA) || !(elapsedMs > 0)) return null;
  const remainingMs = (elapsedMs / progress) * (1 - progress);
  return Math.max(0, Math.round(remainingMs / 1000));
}

// `runners` lets the tests inject fake jobs (no ffmpeg is launched).
export function createTranscodeQueue({
  mediaDir,
  cacheDir,
  onLog,
  runners = { encode: runTranscodeJob, previews: runPreviewsJob },
}) {
  const log = onLog || ((msg) => console.log(msg));

  // A file has at most one job queued or running (see isPending): either a full encoding
  // (which also produces the previews), or the previews alone.
  const queue = [];            // { kind: 'encode' | 'previews', relativePath, force }
  // phase: 'encode' then 'previews' in a full encoding, 'previews' alone for a previews
  // job. The progress and the clock restart from zero at each phase, otherwise the
  // estimate would extrapolate the encoding onto the previews.
  // controller: lets the running job be cancelled (kill of the running ffmpeg).
  let current = null;          // { relativePath, phase, progress, startedAt, controller }
  let processing = false;

  async function drainQueue() {
    if (processing) return;
    processing = true;
    while (queue.length > 0) {
      const job = queue.shift();
      const relativeSourcePath = job.relativePath;
      const controller = new AbortController();
      current = {
        relativePath: relativeSourcePath,
        phase: job.kind === 'previews' ? 'previews' : 'encode',
        progress: 0,
        startedAt: Date.now(),
        controller,
      };
      const run = job.kind === 'previews' ? runners.previews : runners.encode;
      try {
        await run({
          sourcePath: path.join(mediaDir, relativeSourcePath),
          relativeSourcePath,
          cacheDir,
          onLog: log,
          signal: controller.signal,
          force: job.force === true,
          onProgress: (ratio) => { if (current) current.progress = ratio; },
          onPhase: (phase) => {
            if (current) Object.assign(current, { phase, progress: 0, startedAt: Date.now() });
          },
        });
      } catch (err) {
        if (err.cancelled) log(`[transcode] cancelled: ${relativeSourcePath}`);
        else log(`[transcode] failed for ${relativeSourcePath}: ${err.message}`);
      }
      current = null;
    }
    processing = false;
  }

  function isPending(relativeSourcePath) {
    return current?.relativePath === relativeSourcePath
      || queue.some((job) => job.relativePath === relativeSourcePath);
  }

  // True if a job (running or queued) concerns this media. Used to refuse deleting the
  // cache of a media the queue is currently writing.
  function isMediaBusy(mediaId) {
    if (current && computeMediaId(current.relativePath) === mediaId) return true;
    return queue.some((job) => computeMediaId(job.relativePath) === mediaId);
  }

  function enqueueJob(kind, relativeSourcePath, { force = false } = {}) {
    if (isPending(relativeSourcePath)) return { queued: false, reason: 'already queued' };
    log(`[transcode] queued (${kind === 'previews' ? 'previews' : 'encoding'}): ${relativeSourcePath}`);
    queue.push({ kind, relativePath: relativeSourcePath, force });
    drainQueue();
    return { queued: true };
  }

  const enqueue = (relativeSourcePath) => enqueueJob('encode', relativeSourcePath);
  const enqueuePreviews = (relativeSourcePath, options) => enqueueJob('previews', relativeSourcePath, options);

  // Cancels a file's job: running (ffmpeg killed, partial cache cleaned by the job
  // itself) or waiting (simply removed from the queue). Returns 'current', 'pending' or
  // null if this file has no job.
  function cancel(relativeSourcePath) {
    if (current?.relativePath === relativeSourcePath) {
      current.controller.abort();
      return 'current';
    }
    const index = queue.findIndex((job) => job.relativePath === relativeSourcePath);
    if (index >= 0) {
      queue.splice(index, 1);
      return 'pending';
    }
    return null;
  }

  // Empties the queue and cancels the running job. Returns what was cancelled.
  function cancelAll() {
    const pending = queue.length;
    queue.length = 0;
    const hadCurrent = Boolean(current);
    if (current) current.controller.abort();
    return { pending, current: hadCurrent };
  }

  function getState() {
    return {
      // startedAt and controller stay internal: only the estimate derived from them is
      // exposed.
      current: current ? {
        relativePath: current.relativePath,
        phase: current.phase,
        progress: current.progress,
        etaSeconds: estimateEtaSeconds(current.progress, Date.now() - current.startedAt),
      } : null,
      pending: queue.map((job) => job.relativePath),
    };
  }

  return { enqueue, enqueuePreviews, cancel, cancelAll, isPending, isMediaBusy, getState };
}
