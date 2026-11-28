import { describe, it, expect } from 'vitest';
import { createTranscodeQueue } from '../server/transcode/transcodeQueue.js';
import { computeMediaId } from '../server/transcode/transcodeJob.js';
import { createCancelledError } from '../server/transcode/ffmpegWrapper.js';

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

// Fake job that "works" until cancelled or released by hand.
function fakeRunners() {
  const started = [];
  const releases = new Map();
  const run = (kind) => async ({ relativeSourcePath, signal }) => {
    started.push(`${kind}:${relativeSourcePath}`);
    await new Promise((resolve, reject) => {
      releases.set(relativeSourcePath, resolve);
      signal.addEventListener('abort', () => reject(createCancelledError()), { once: true });
    });
  };
  return { runners: { encode: run('encode'), previews: run('previews') }, started, release: (p) => releases.get(p)?.() };
}

function newQueue(extra = {}) {
  const logs = [];
  const fake = fakeRunners();
  const queue = createTranscodeQueue({
    mediaDir: '/media', cacheDir: '/cache', onLog: (m) => logs.push(m), runners: fake.runners, ...extra,
  });
  return { queue, logs, ...fake };
}

describe('transcodeQueue: cancellation', () => {
  it('cancels the running job (signal triggered) then moves on to the next', async () => {
    const { queue, started, logs, release } = newQueue();
    queue.enqueue('a.mkv');
    queue.enqueue('b.mkv');
    await tick();
    expect(started).toEqual(['encode:a.mkv']);

    expect(queue.cancel('a.mkv')).toBe('current');
    await tick();
    expect(logs.some((l) => l.includes('cancelled: a.mkv'))).toBe(true);
    expect(started).toEqual(['encode:a.mkv', 'encode:b.mkv']); // the queue carries on
    expect(queue.getState().current.relativePath).toBe('b.mkv');
    release('b.mkv');
    await tick();
    expect(queue.getState().current).toBeNull();
  });

  it('removes a waiting job without starting it', async () => {
    const { queue, started, release } = newQueue();
    queue.enqueue('a.mkv');
    queue.enqueue('b.mkv');
    await tick();
    expect(queue.cancel('b.mkv')).toBe('pending');
    expect(queue.getState().pending).toEqual([]);
    release('a.mkv');
    await tick();
    expect(started).toEqual(['encode:a.mkv']); // b never started
  });

  it("returns null for a file that has no job", () => {
    const { queue } = newQueue();
    expect(queue.cancel('inconnu.mkv')).toBeNull();
  });

  it('cancelAll empties the queue and cancels the running job', async () => {
    const { queue, started } = newQueue();
    queue.enqueue('a.mkv');
    queue.enqueue('b.mkv');
    queue.enqueuePreviews('c.mkv');
    await tick();
    expect(queue.cancelAll()).toEqual({ pending: 2, current: true });
    await tick();
    expect(queue.getState()).toEqual({ current: null, pending: [] });
    expect(started).toEqual(['encode:a.mkv']);
  });

  it("a cancellation is not logged as a failure", async () => {
    const { queue, logs } = newQueue();
    queue.enqueue('a.mkv');
    await tick();
    queue.cancel('a.mkv');
    await tick();
    expect(logs.some((l) => l.includes('failed'))).toBe(false);
  });

  it('a real failure stays logged as a failure and the queue carries on', async () => {
    const logs = [];
    const queue = createTranscodeQueue({
      mediaDir: '/m', cacheDir: '/c', onLog: (m) => logs.push(m),
      runners: {
        encode: async ({ relativeSourcePath }) => { if (relativeSourcePath === 'a.mkv') throw new Error('boum'); },
        previews: async () => {},
      },
    });
    queue.enqueue('a.mkv');
    queue.enqueue('b.mkv');
    await tick(30);
    expect(logs.some((l) => l.includes('failed for a.mkv') && l.includes('boum'))).toBe(true);
    expect(queue.getState().current).toBeNull();
  });
});

describe('transcodeQueue : isMediaBusy', () => {
  it('is true for the running job and for a waiting job, false otherwise', async () => {
    const { queue, release } = newQueue();
    queue.enqueue('a.mkv');
    queue.enqueue('b.mkv');
    await tick();
    expect(queue.isMediaBusy(computeMediaId('a.mkv'))).toBe(true);
    expect(queue.isMediaBusy(computeMediaId('b.mkv'))).toBe(true);
    expect(queue.isMediaBusy(computeMediaId('c.mkv'))).toBe(false);
    release('a.mkv');
    await tick();
    expect(queue.isMediaBusy(computeMediaId('a.mkv'))).toBe(false);
  });
});
