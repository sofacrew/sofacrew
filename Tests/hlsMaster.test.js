import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  avcCodecString, audioCodecString, measurePlaylist, buildVariantLines, hasVideoVariant, completeMasterPlaylist,
} from '../server/transcode/hlsMaster.js';
import { transcodeToHls } from '../server/transcode/ffmpegWrapper.js';

// --- tiny MP4 box builders, enough to look like the init segments ffmpeg writes ---
const box = (type, ...payload) => {
  const body = Buffer.concat(payload);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  return out;
};
const avcInit = (profile, compat, level) => box('moov', box('trak', box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1, profile, compat, level, 0xff, 0xe1])))));
// esds with ES_Descriptor > DecoderConfigDescriptor > DecoderSpecificInfo.
const esds = (audioObjectType, objectType = 0x40) => {
  const specific = Buffer.from([0x05, 0x02, (audioObjectType << 3) | 0x04, 0x10]);
  const config = Buffer.concat([Buffer.from([0x04, 13 + specific.length, objectType, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), specific]);
  const es = Buffer.concat([Buffer.from([0x03, 3 + config.length, 0, 1, 0]), config]);
  return box('esds', Buffer.alloc(4), es);
};
const audioInit = (format, ...children) => box('moov', box('trak', box('stsd', Buffer.alloc(4), Buffer.from([0, 0, 0, 1]), box(format, Buffer.alloc(28), ...children))));

describe('avcCodecString', () => {
  it('reads profile, compatibility and level from the avcC box', () => {
    expect(avcCodecString(avcInit(0x64, 0x00, 0x1f))).toBe('avc1.64001f');
    expect(avcCodecString(avcInit(0x4d, 0x04, 0x2a))).toBe('avc1.4d042a');
  });

  it('returns null when there is no usable avcC box', () => {
    expect(avcCodecString(Buffer.from('nothing here'))).toBeNull();
    expect(avcCodecString(box('moov', box('avcC', Buffer.from([2, 0x64, 0, 0x1f]))))).toBeNull(); // wrong version
    expect(avcCodecString(Buffer.from('avcC'))).toBeNull(); // cut short
  });
});

describe('audioCodecString', () => {
  it('names AAC from its audio object type', () => {
    expect(audioCodecString(audioInit('mp4a', esds(2)))).toBe('mp4a.40.2');
    expect(audioCodecString(audioInit('mp4a', esds(5)))).toBe('mp4a.40.5');
  });

  it('names an AAC entry whose esds cannot be read as plain AAC-LC', () => {
    expect(audioCodecString(audioInit('mp4a'))).toBe('mp4a.40.2');
    expect(audioCodecString(audioInit('mp4a', esds(0, 0x6b)))).toBe('mp4a.6b');
  });

  it('names the other codecs ffmpeg can copy into fMP4', () => {
    expect(audioCodecString(audioInit('ac-3'))).toBe('ac-3');
    expect(audioCodecString(audioInit('ec-3'))).toBe('ec-3');
    expect(audioCodecString(audioInit('Opus'))).toBe('opus');
    expect(audioCodecString(audioInit('fLaC'))).toBe('flac');
  });

  it('returns null for a codec it does not know and for garbage', () => {
    expect(audioCodecString(audioInit('dtsc'))).toBeNull();
    expect(audioCodecString(Buffer.from('garbage'))).toBeNull();
  });
});

describe('measurePlaylist', () => {
  const playlist = '#EXTM3U\n#EXTINF:10.0,\na.m4s\n#EXTINF:5.0,\nb.m4s\n#EXT-X-ENDLIST\n';

  it('gives the peak and the average bitrate from the real segment sizes', () => {
    const sizes = { 'a.m4s': 1_250_000, 'b.m4s': 500_000 };
    expect(measurePlaylist(playlist, (n) => sizes[n])).toEqual({ peak: 1_000_000, average: Math.round((1_750_000 * 8) / 15) });
  });

  it('skips segments whose size is unknown, and gives null when nothing is known', () => {
    expect(measurePlaylist(playlist, (n) => (n === 'a.m4s' ? 1_250_000 : null))).toEqual({ peak: 1_000_000, average: 1_000_000 });
    expect(measurePlaylist(playlist, () => null)).toBeNull();
    expect(measurePlaylist('', () => 1)).toBeNull();
  });
});

describe('buildVariantLines', () => {
  it('writes every attribute it is given', () => {
    expect(buildVariantLines({
      bandwidth: 1_040_000, averageBandwidth: 973_333, width: 1280, height: 720, codecs: ['avc1.64001f', 'mp4a.40.2'], audioGroup: 'group_audio',
    })).toBe('#EXT-X-STREAM-INF:BANDWIDTH=1040000,AVERAGE-BANDWIDTH=973333,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="group_audio"\nv0/stream.m3u8\n');
  });

  it('leaves out what is unknown, but always keeps BANDWIDTH', () => {
    expect(buildVariantLines({ bandwidth: 5, codecs: [] })).toBe('#EXT-X-STREAM-INF:BANDWIDTH=5\nv0/stream.m3u8\n');
  });
});

describe('completeMasterPlaylist', () => {
  const dirs = [];
  afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true }); });

  const put = (dir, rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };

  // What ffmpeg 5.1 writes: the audio renditions, and no video variant.
  const ffmpeg51Master = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_1",DEFAULT=YES,LANGUAGE="eng",URI="veng/stream.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_2",DEFAULT=NO,LANGUAGE="jpn",URI="vjpn/stream.m3u8"',
    '',
  ].join('\n');

  function fixture(master = ffmpeg51Master) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sofacrew-master-'));
    dirs.push(dir);
    put(dir, 'master.m3u8', master);
    put(dir, 'v0/stream.m3u8', '#EXTM3U\n#EXT-X-MAP:URI="init_0.mp4"\n#EXTINF:10.0,\nseg_0.m4s\n#EXTINF:5.0,\nseg_1.m4s\n#EXT-X-ENDLIST\n');
    put(dir, 'v0/init_0.mp4', avcInit(0x64, 0, 0x1f));
    put(dir, 'v0/seg_0.m4s', Buffer.alloc(1_250_000));
    put(dir, 'v0/seg_1.m4s', Buffer.alloc(500_000));
    for (const name of ['veng', 'vjpn']) {
      put(dir, `${name}/stream.m3u8`, '#EXTM3U\n#EXT-X-MAP:URI="init_1.mp4"\n#EXTINF:6.0,\nseg_0.m4s\n#EXT-X-ENDLIST\n');
      put(dir, `${name}/init_1.mp4`, audioInit('mp4a', esds(2)));
      put(dir, `${name}/seg_0.m4s`, Buffer.alloc(30_000)); // 40 kbit/s
    }
    return dir;
  }

  it('adds the missing video variant with real bandwidth, resolution and codecs', async () => {
    const dir = fixture();
    expect(await completeMasterPlaylist(dir, { width: 1280, height: 720 })).toBe(true);
    const master = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8');
    expect(master.startsWith(ffmpeg51Master)).toBe(true); // what ffmpeg wrote is kept as it was
    expect(master.endsWith(
      `#EXT-X-STREAM-INF:BANDWIDTH=${1_000_000 + 40_000},AVERAGE-BANDWIDTH=${Math.round((1_750_000 * 8) / 15) + 40_000},RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="group_audio"\nv0/stream.m3u8\n`,
    )).toBe(true);
    expect(master.match(/^#EXT-X-STREAM-INF:/gm)).toHaveLength(1);
  });

  it('does nothing the second time, and leaves a master that already has its video variant alone', async () => {
    const dir = fixture();
    await completeMasterPlaylist(dir, { width: 1280, height: 720 });
    const once = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8');
    expect(await completeMasterPlaylist(dir, { width: 1280, height: 720 })).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8')).toBe(once);

    const whole = `${ffmpeg51Master}#EXT-X-STREAM-INF:BANDWIDTH=9357130,RESOLUTION=1920x1080,AUDIO="group_audio"\nv0/stream.m3u8\n`;
    const other = fixture(whole);
    expect(await completeMasterPlaylist(other, { width: 1280, height: 720 })).toBe(false);
    expect(fs.readFileSync(path.join(other, 'master.m3u8'), 'utf8')).toBe(whole);
  });

  it('leaves CODECS out when one audio codec is unknown, rather than writing a wrong list', async () => {
    const dir = fixture();
    put(dir, 'vjpn/init_1.mp4', audioInit('dtsc'));
    await completeMasterPlaylist(dir, { width: 1280, height: 720 });
    const line = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8').split('\n').find((l) => l.startsWith('#EXT-X-STREAM-INF'));
    expect(line).not.toContain('CODECS');
    expect(line).toContain('RESOLUTION=1280x720');
  });

  it('never reads outside the HLS folder, whatever the master says', async () => {
    const dir = fixture(`${ffmpeg51Master}#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="x",URI="../../secret/stream.m3u8"\n`);
    await expect(completeMasterPlaylist(dir, { width: 1280, height: 720 })).resolves.toBe(true);
    const line = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8').split('\n').find((l) => l.startsWith('#EXT-X-STREAM-INF'));
    expect(line).toContain('BANDWIDTH=');
  });

  it('does not require the size of the video', async () => {
    const dir = fixture();
    await completeMasterPlaylist(dir);
    const line = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8').split('\n').find((l) => l.startsWith('#EXT-X-STREAM-INF'));
    expect(line).not.toContain('RESOLUTION');
  });
});

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// With the real ffmpeg of the machine running the tests: whatever its version, the master
// playlist ends up with exactly one video variant, and our reading of the init segments
// agrees with ffmpeg's own codec strings when it writes them itself.
describe.skipIf(!hasFfmpeg())('master playlist of a real encode (needs ffmpeg)', () => {
  it('always contains the video variant', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sofacrew-real-'));
    try {
      const source = path.join(dir, 'source.mkv');
      execFileSync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
        '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3',
        '-map', '0:v', '-map', '1:a', '-map', '2:a',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
        source,
      ]);
      const hlsDir = path.join(dir, 'hls');
      fs.mkdirSync(hlsDir);
      await transcodeToHls(source, {
        videoStreamIndex: 0,
        audioStreams: [{ index: 1, relativeIndex: 0, language: 'eng', title: null }, { index: 2, relativeIndex: 1, language: 'jpn', title: null }],
        outDir: hlsDir,
        encoder: { name: 'libx264', args: ['-preset', 'ultrafast', '-crf', '23'], pixFmt: 'yuv420p' },
        videoSize: { width: 640, height: 360 },
      });
      const master = fs.readFileSync(path.join(hlsDir, 'master.m3u8'), 'utf8');
      expect(hasVideoVariant(master)).toBe(true);
      expect(master.match(/^#EXT-X-STREAM-INF:/gm)).toHaveLength(1);
      expect(master).toContain('RESOLUTION=640x360');
      expect(master).toMatch(/AUDIO="group_audio"/);
      const codecs = /CODECS="([^"]+)"/.exec(master)?.[1];
      expect(codecs).toBe(`${avcCodecString(fs.readFileSync(path.join(hlsDir, 'v0', 'init_0.mp4')))},mp4a.40.2`);
      expect(master).toMatch(/^v0\/stream\.m3u8$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
