import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  checkNode, checkBinary, parseEncoderList, checkEncoders, checkDirectory, checkDiskSpace, checkPort, checkSecurity,
  checkPlatform, formatReport, exitCodeOf, LOW_DISK_BYTES, CRITICAL_DISK_BYTES,
} from '../server/doctor.js';
import { loadSettings } from '../server/settings.js';

const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sofacrew-doctor-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => { while (tmpDirs.length) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true }); });

describe('checkNode', () => {
  it('accepts a recent Node.js and refuses an old one with the way out', () => {
    expect(checkNode('24.18.0').status).toBe('ok');
    expect(checkNode('18.17.0').status).toBe('ok');
    const old = checkNode('16.20.2');
    expect(old.status).toBe('fail');
    expect(old.hint).toMatch(/nodejs\.org/);
    expect(checkNode('banana').status).toBe('fail');
  });
});

describe('checkBinary', () => {
  it('reads the version of a program that is there', async () => {
    const found = await checkBinary('ffmpeg', async () => 'ffmpeg version 7.1.2-full_build Copyright (c) 2000-2025\nbuilt with gcc');
    expect(found).toMatchObject({ id: 'ffmpeg', status: 'ok', detail: 'version 7.1.2-full_build' });
  });

  it('says how to install a program that is missing', async () => {
    const missing = await checkBinary('ffprobe', async () => { throw new Error('ENOENT'); });
    expect(missing.status).toBe('fail');
    expect(missing.hint).toMatch(/winget|apt|brew/);
  });
});

describe('parseEncoderList', () => {
  it('keeps the video encoders of `ffmpeg -encoders`', () => {
    const output = [
      'Encoders:',
      ' V....D libx264              libx264 H.264',
      ' V....D h264_nvenc           NVIDIA NVENC',
      ' A....D aac                  AAC',
      ' S..... ass                  ASS subtitles',
    ].join('\n');
    expect([...parseEncoderList(output)].sort()).toEqual(['h264_nvenc', 'libx264']);
    expect(parseEncoderList('').size).toBe(0);
  });
});

describe('checkEncoders', () => {
  const candidates = [{ name: 'h264_nvenc' }, { name: 'h264_qsv' }, { name: 'libx264' }];
  const names = (results) => results.map((r) => `${r.id}:${r.status}`);

  it('keeps the first encoder that really works, and says why the others are out', async () => {
    const results = await checkEncoders({
      candidates,
      listEncoders: async () => new Set(['h264_nvenc', 'h264_qsv', 'libx264']),
      test: async (c) => { if (c.name === 'h264_nvenc') throw new Error('no device'); },
    });
    expect(names(results)).toEqual(['encoder-h264_nvenc:info', 'encoder-h264_qsv:ok', 'encoder-libx264:ok', 'encoders:ok']);
    expect(results.at(-1).detail).toBe('Sofacrew will use h264_qsv');
  });

  it('an encoder that ffmpeg was not built with is not even tried', async () => {
    const tried = [];
    const results = await checkEncoders({
      candidates,
      listEncoders: async () => new Set(['libx264']),
      test: async (c) => { tried.push(c.name); },
    });
    expect(tried).toEqual(['libx264']);
    expect(results[0]).toMatchObject({ id: 'encoder-h264_nvenc', status: 'info', detail: 'not built into this ffmpeg' });
  });

  it('only the software encoder: a warning that it is slower, not a failure', async () => {
    const results = await checkEncoders({ candidates, listEncoders: async () => new Set(['libx264']), test: async () => {} });
    expect(results.at(-1)).toMatchObject({ id: 'encoders', status: 'warn' });
    expect(results.at(-1).detail).toMatch(/slower/);
  });

  it('no working encoder at all is a failure', async () => {
    const results = await checkEncoders({
      candidates, listEncoders: async () => new Set(['libx264', 'h264_nvenc']), test: async () => { throw new Error('boom'); },
    });
    expect(results.at(-1)).toMatchObject({ id: 'encoders', status: 'fail' });
  });

  it('a test that hangs is cut after the timeout and does not block the report', async () => {
    const results = await checkEncoders({
      candidates: [{ name: 'h264_nvenc' }],
      timeoutMs: 20,
      listEncoders: async () => new Set(['h264_nvenc']),
      test: (c, signal) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { cancelled: true })));
      }),
    });
    expect(results[0]).toMatchObject({ status: 'info', detail: 'timed out' });
  });

  it('fails cleanly when ffmpeg cannot list its encoders', async () => {
    const results = await checkEncoders({ candidates, listEncoders: async () => { throw new Error('no ffmpeg'); } });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('fail');
  });
});

describe('checkDirectory', () => {
  it('an existing writable folder is fine', () => {
    const dir = tmp();
    expect(checkDirectory('Media', dir)).toMatchObject({ status: 'ok', detail: dir });
  });

  it('a missing folder under a writable parent will be created', () => {
    const dir = path.join(tmp(), 'media');
    expect(checkDirectory('Media', dir).status).toBe('info');
    expect(fs.existsSync(dir)).toBe(false); // the doctor changes nothing
  });

  it('a missing folder under a missing parent cannot be created', () => {
    expect(checkDirectory('Media', path.join(tmp(), 'a', 'b')).status).toBe('fail');
  });

  it('a folder that is not writable is a failure with a hint', () => {
    const fake = {
      existsSync: () => true,
      accessSync: () => { throw new Error('EACCES'); },
    };
    const out = checkDirectory('Cache', '/srv/cache', { fsApi: fake });
    expect(out.status).toBe('fail');
    expect(out.hint).toMatch(/SOFACREW_/);
  });

  // The Docker setup mounts the videos read-only on purpose: Sofacrew only reads them.
  it('a read-only folder is fine when the folder is only read', () => {
    const readOnly = {
      existsSync: () => true,
      accessSync: (_target, mode) => { if (mode & fs.constants.W_OK) throw new Error('EROFS'); },
    };
    const out = checkDirectory('Media', '/app/media', { fsApi: readOnly, writeNeeded: false });
    expect(out.status).toBe('ok');
    expect(out.detail).toMatch(/read-only/);
    // The same folder is still a failure when Sofacrew must write to it.
    expect(checkDirectory('Cache', '/app/cache', { fsApi: readOnly }).status).toBe('fail');
  });

  it('an unreadable folder fails even when it is only read', () => {
    const unreadable = {
      existsSync: () => true,
      accessSync: () => { throw new Error('EACCES'); },
    };
    const out = checkDirectory('Media', '/srv/media', { fsApi: unreadable, writeNeeded: false });
    expect(out.status).toBe('fail');
    expect(out.detail).toMatch(/cannot read/);
  });
});

describe('checkDiskSpace', () => {
  const free = (bytes) => async () => ({ bavail: bytes / 4096, bsize: 4096 });

  it('plenty of room is fine, low room warns, almost none fails', async () => {
    expect((await checkDiskSpace(os.tmpdir(), { statfs: free(200 * 1024 ** 3) })).status).toBe('ok');
    expect((await checkDiskSpace(os.tmpdir(), { statfs: free(LOW_DISK_BYTES - 4096) })).status).toBe('warn');
    expect((await checkDiskSpace(os.tmpdir(), { statfs: free(CRITICAL_DISK_BYTES - 4096) })).status).toBe('fail');
  });

  it('a system that cannot tell is not an error', async () => {
    expect((await checkDiskSpace(os.tmpdir(), { statfs: async () => { throw new Error('ENOSYS'); } })).status).toBe('info');
  });
});

describe('checkPort', () => {
  it('a free port is fine', async () => {
    const out = await checkPort(0, '127.0.0.1');
    expect(out.status).toBe('ok');
  });

  it('a port in use warns (Sofacrew may already be running)', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const { port } = blocker.address();
    const out = await checkPort(port, '127.0.0.1');
    await new Promise((resolve) => blocker.close(resolve));
    expect(out.status).toBe('warn');
    expect(out.detail).toMatch(/already in use/);
  });

  it('any other error is a failure', async () => {
    const out = await checkPort(80, '127.0.0.1', {
      createServer: () => {
        const handlers = {};
        return {
          once: (event, fn) => { handlers[event] = fn; },
          listen: () => handlers.error(Object.assign(new Error('nope'), { code: 'EACCES' })),
          close: () => {},
        };
      },
    });
    expect(out.status).toBe('fail');
    expect(out.detail).toMatch(/EACCES/);
  });
});

describe('checkSecurity', () => {
  const settings = (over = {}) => ({ host: '127.0.0.1', fileConfig: {}, ...over });
  const byId = (list, id) => list.find((r) => r.id === id);

  it('no password yet: says one will be generated', () => {
    const out = checkSecurity(settings(), {});
    expect(byId(out, 'password').status).toBe('info');
  });

  it('a short password warns, a good one is fine, and the value is never shown', () => {
    const short = byId(checkSecurity(settings({ fileConfig: { hostPassword: 'hunter2' } }), {}), 'password');
    expect(short.status).toBe('warn');
    const good = byId(checkSecurity(settings(), { SOFACREW_HOST_PASSWORD: 'a-really-long-secret-value' }), 'password');
    expect(good.status).toBe('ok');
    for (const entry of [short, good]) {
      expect(JSON.stringify(entry)).not.toMatch(/hunter2|a-really-long-secret-value/);
    }
  });

  it('a placeholder counts as no password', () => {
    const out = checkSecurity(settings({ fileConfig: { hostPassword: 'change-me-before-exposing-to-the-internet' } }), {});
    expect(byId(out, 'password').status).toBe('info');
  });

  it('listening on every interface is a warning, loopback is fine', () => {
    expect(byId(checkSecurity(settings(), {}), 'host').status).toBe('ok');
    const open = byId(checkSecurity(settings({ host: '0.0.0.0' }), {}), 'host');
    expect(open.status).toBe('warn');
    expect(open.hint).toMatch(/reverse proxy/);
  });

  it('mentions the domain when SOFACREW_DOMAIN is set', () => {
    expect(byId(checkSecurity(settings(), { SOFACREW_DOMAIN: 'watch.example.com' }), 'domain').detail).toMatch(/watch\.example\.com/);
    expect(byId(checkSecurity(settings(), {}), 'domain')).toBeUndefined();
  });
});

describe('checkPlatform', () => {
  it('describes the machine in one line, singular or plural', () => {
    expect(checkPlatform({ platform: 'linux', arch: 'arm64', cpus: 1, memory: 2 * 1024 ** 3, inContainer: true }).detail)
      .toBe('linux arm64, 1 CPU thread, 2.0 GB memory, running in a container');
    expect(checkPlatform({ platform: 'win32', arch: 'x64', cpus: 8, memory: 16 * 1024 ** 3, inContainer: false }).detail)
      .toBe('win32 x64, 8 CPU threads, 16.0 GB memory');
  });
});

describe('formatReport and exitCodeOf', () => {
  const sample = [
    { id: 'a', title: 'Node.js', status: 'ok', detail: 'version 24' },
    { id: 'b', title: 'Disk', status: 'warn', detail: 'low', hint: 'free some space' },
    { id: 'c', title: 'ffmpeg', status: 'fail', detail: 'not found', hint: 'install it' },
  ];

  it('one line per check, hints indented, and a verdict', () => {
    const text = formatReport(sample, { version: '0.1.0', home: '/nowhere' });
    expect(text).toContain('Sofacrew doctor (version 0.1.0)');
    expect(text).toContain('[ OK ] Node.js: version 24');
    expect(text).toContain('[WARN] Disk: low\n       -> free some space');
    expect(text).toContain('[FAIL] ffmpeg: not found');
    expect(text).toContain('1 problem to fix before Sofacrew can run.');
  });

  it('the verdict follows the worst status', () => {
    expect(formatReport(sample.slice(0, 2), { home: '/nowhere' })).toContain('Ready to run, with 1 warning to read.');
    expect(formatReport(sample.slice(0, 1), { home: '/nowhere' })).toContain('Everything looks good.');
  });

  it('hides the home folder so the report can be pasted in a public issue', () => {
    const text = formatReport([{ id: 'x', title: 'Media folder', status: 'ok', detail: '/home/someone/sofacrew/media' }], { home: '/home/someone' });
    expect(text).toContain('~/sofacrew/media');
    expect(text).not.toContain('someone');
  });

  it('exits with 1 only when something failed', () => {
    expect(exitCodeOf(sample)).toBe(1);
    expect(exitCodeOf(sample.slice(0, 2))).toBe(0);
    expect(exitCodeOf([])).toBe(0);
  });
});

describe('loadSettings (shared by the server and the doctor)', () => {
  it('reads defaults and lets the environment win, without creating anything', () => {
    const rootDir = tmp();
    fs.mkdirSync(path.join(rootDir, 'config'));
    fs.writeFileSync(path.join(rootDir, 'config', 'config.example.json'), JSON.stringify({ port: 8080, host: '127.0.0.1', mediaDir: './media' }));
    const plain = loadSettings({ rootDir, env: {} });
    expect(plain).toMatchObject({ port: 8080, host: '127.0.0.1', configFileExists: false });
    expect(plain.mediaDir).toBe(path.join(rootDir, 'media'));
    const overridden = loadSettings({ rootDir, env: { SOFACREW_PORT: '9000', SOFACREW_MEDIA_DIR: path.join(rootDir, 'videos') } });
    expect(overridden.port).toBe(9000);
    expect(overridden.mediaDir).toBe(path.join(rootDir, 'videos'));
    expect(fs.existsSync(path.join(rootDir, 'config', 'config.json'))).toBe(false);
  });
});
