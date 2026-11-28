import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  VIDEO_ENCODER_CANDIDATES, SYNTHETIC_INPUT, encoderGlobalArgs, encoderOutputArgs, vaapiDevice, testEncoder,
} from '../server/transcode/ffmpegWrapper.js';

const byName = (name) => VIDEO_ENCODER_CANDIDATES.find((c) => c.name === name);

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('VIDEO_ENCODER_CANDIDATES', () => {
  it('tries NVIDIA, AMD, Intel and VAAPI, and ends with the software encoder that works everywhere', () => {
    expect(VIDEO_ENCODER_CANDIDATES.map((c) => c.name)).toEqual(['h264_nvenc', 'h264_amf', 'h264_qsv', 'h264_vaapi', 'libx264']);
  });

  it('every candidate is well formed', () => {
    for (const candidate of VIDEO_ENCODER_CANDIDATES) {
      expect(candidate.name).toMatch(/^[a-z0-9_]+$/);
      expect(Array.isArray(candidate.args)).toBe(true);
      expect(candidate.args.every((a) => typeof a === 'string')).toBe(true);
    }
  });
});

describe('encoderOutputArgs', () => {
  it('software and NVIDIA/AMD encoders ask for yuv420p, as before', () => {
    expect(encoderOutputArgs(byName('libx264'))).toEqual(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p']);
    expect(encoderOutputArgs(byName('h264_nvenc'))).toEqual(['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '22', '-pix_fmt', 'yuv420p']);
    expect(encoderOutputArgs(byName('h264_amf')).slice(-2)).toEqual(['-pix_fmt', 'yuv420p']);
  });

  it('Intel Quick Sync takes nv12 frames', () => {
    expect(encoderOutputArgs(byName('h264_qsv'))).toEqual(['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23', '-pix_fmt', 'nv12']);
  });

  it('VAAPI uploads the frames to the GPU with a filter chain and sets no pixel format of its own', () => {
    const args = encoderOutputArgs(byName('h264_vaapi'));
    expect(args).toEqual(['-c:v', 'h264_vaapi', '-vf', 'format=nv12,hwupload', '-qp', '23']);
    expect(args).not.toContain('-pix_fmt');
  });
});

describe('encoderGlobalArgs', () => {
  it('only VAAPI needs an option before the input: the render device', () => {
    expect(encoderGlobalArgs(byName('libx264'))).toEqual([]);
    expect(encoderGlobalArgs(byName('h264_nvenc'))).toEqual([]);
    expect(encoderGlobalArgs(byName('h264_vaapi'))).toEqual(['-vaapi_device', '/dev/dri/renderD128']);
  });
});

describe('vaapiDevice', () => {
  it('defaults to the first render node', () => {
    expect(vaapiDevice({})).toBe('/dev/dri/renderD128');
  });

  it('accepts another render node from the environment', () => {
    expect(vaapiDevice({ SOFACREW_VAAPI_DEVICE: '/dev/dri/renderD129' })).toBe('/dev/dri/renderD129');
  });

  it('ignores anything else: the value ends up on a command line', () => {
    for (const value of ['/etc/passwd', '-i', '/dev/dri/../../etc/passwd', '/dev/dri/', '/dev/dri/a b', '/dev/dri/..', '', 42, null, undefined, '/dev/sda']) {
      expect([value, vaapiDevice({ SOFACREW_VAAPI_DEVICE: value })]).toEqual([value, '/dev/dri/renderD128']);
    }
  });
});

describe.skipIf(!hasFfmpeg())('testEncoder (needs ffmpeg)', () => {
  it('the software encoder passes on a synthetic picture', async () => {
    await expect(testEncoder(byName('libx264'), { inputArgs: SYNTHETIC_INPUT })).resolves.toBeUndefined();
  }, 30_000);

  it('an encoder that does not exist is refused', async () => {
    await expect(testEncoder({ name: 'h264_does_not_exist', args: [], pixFmt: 'yuv420p' }, { inputArgs: SYNTHETIC_INPUT })).rejects.toThrow();
  }, 30_000);
});
