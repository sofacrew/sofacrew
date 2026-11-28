import { describe, it, expect } from 'vitest';
import { pickDurationSeconds } from '../server/transcode/ffmpegWrapper.js';

describe('pickDurationSeconds', () => {
  it('prefers the video\'s DURATION tag to a wrong container duration (real case S01E12)', () => {
    const streams = [
      { codec_type: 'video', tags: { DURATION: '00:23:44.925000000' } },
      { codec_type: 'audio', tags: { DURATION: '00:23:44.981000000' } },
    ];
    expect(pickDurationSeconds(streams, '4937.187')).toBeCloseTo(1424.925, 3);
  });

  it('uses the video stream\'s duration when it exists', () => {
    expect(pickDurationSeconds([{ codec_type: 'video', duration: '1425.5' }], '9999')).toBe(1425.5);
  });

  it('falls back on the container duration when the video says nothing (previous behaviour)', () => {
    expect(pickDurationSeconds([{ codec_type: 'video', duration: 'N/A' }], '1424.9')).toBeCloseTo(1424.9, 3);
    expect(pickDurationSeconds([{ codec_type: 'video', tags: {} }], '600')).toBe(600);
  });

  it('ignores an unreadable or zero tag', () => {
    expect(pickDurationSeconds([{ codec_type: 'video', tags: { DURATION: 'n/a' } }], '600')).toBe(600);
    expect(pickDurationSeconds([{ codec_type: 'video', tags: { DURATION: '00:00:00.000000000' } }], '600')).toBe(600);
  });

  it('returns 0 without any usable information', () => {
    expect(pickDurationSeconds([], undefined)).toBe(0);
    expect(pickDurationSeconds(undefined, 'abc')).toBe(0);
  });

  it('handles hours', () => {
    expect(pickDurationSeconds([{ codec_type: 'video', tags: { DURATION: '01:02:03.500000000' } }], '1')).toBeCloseTo(3723.5, 3);
  });
});
