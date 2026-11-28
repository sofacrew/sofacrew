// `npm run doctor`: checks that this machine is ready to run Sofacrew and says what to fix.
//
// Every check is a small function that returns { id, title, status, detail, hint }, with
// status 'ok' | 'info' | 'warn' | 'fail'. The functions take what they need as arguments
// (so the tests can feed them fake machines) and never change anything: no file is
// written, the password is never generated and never printed, and nothing goes out to the
// internet.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { loadSettings } from './settings.js';
import { isUsablePassword, MIN_RECOMMENDED_LENGTH } from './hostPassword.js';
import { VIDEO_ENCODER_CANDIDATES, SYNTHETIC_INPUT, testEncoder } from './transcode/ffmpegWrapper.js';

const execFileAsync = promisify(execFile);

export const MIN_NODE_MAJOR = 18;
export const LOW_DISK_BYTES = 10 * 1024 ** 3;
export const CRITICAL_DISK_BYTES = 500 * 1024 ** 2;
const ENCODER_TEST_TIMEOUT_MS = 20_000;

const result = (id, title, status, detail, hint) => ({ id, title, status, detail, ...(hint ? { hint } : {}) });

// ---------------------------------------------------------------- individual checks

export function checkNode(version = process.versions.node) {
  const major = Number(String(version).split('.')[0]);
  if (Number.isInteger(major) && major >= MIN_NODE_MAJOR) return result('node', 'Node.js', 'ok', `version ${version}`);
  return result('node', 'Node.js', 'fail', `version ${version}, but Sofacrew needs ${MIN_NODE_MAJOR} or newer`, 'Install the current LTS from https://nodejs.org/');
}

// run(bin, args) resolves with the standard output, or rejects if the program is missing.
export async function checkBinary(name, run = async (bin, args) => (await execFileAsync(bin, args)).stdout) {
  try {
    const output = await run(name, ['-version']);
    const version = /version\s+(\S+)/.exec(String(output).split('\n')[0])?.[1];
    return result(name, name, 'ok', version ? `version ${version}` : 'found');
  } catch {
    return result(name, name, 'fail', 'not found on the PATH', 'Install ffmpeg (it includes ffprobe): https://ffmpeg.org/download.html, or on Windows `winget install ffmpeg`, on Debian/Ubuntu `sudo apt install ffmpeg`, on macOS `brew install ffmpeg`.');
  }
}

// The encoders this ffmpeg was built with, from `ffmpeg -encoders`.
export function parseEncoderList(output) {
  const names = new Set();
  for (const line of String(output).split('\n')) {
    const match = /^\s*V\S*\s+(\S+)/.exec(line);
    if (match) names.add(match[1]);
  }
  return names;
}

// Tries every candidate encoder for real (a short synthetic encode). Returns the results to
// show: one line per encoder, then the verdict.
//   listEncoders(): Promise<Set<string>>   test(candidate, signal): Promise<void>
export async function checkEncoders({
  listEncoders = async () => parseEncoderList((await execFileAsync('ffmpeg', ['-hide_banner', '-encoders'])).stdout),
  test = (candidate, signal) => testEncoder(candidate, { inputArgs: SYNTHETIC_INPUT, signal }),
  candidates = VIDEO_ENCODER_CANDIDATES,
  timeoutMs = ENCODER_TEST_TIMEOUT_MS,
} = {}) {
  let listed;
  try {
    listed = await listEncoders();
  } catch {
    return [result('encoders', 'Video encoders', 'fail', 'could not ask ffmpeg for its encoders', 'Fix the ffmpeg problem above first.')];
  }
  const lines = [];
  let chosen = null;
  for (const candidate of candidates) {
    if (!listed.has(candidate.name)) {
      lines.push(result(`encoder-${candidate.name}`, candidate.name, 'info', 'not built into this ffmpeg'));
      continue;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await test(candidate, controller.signal);
      lines.push(result(`encoder-${candidate.name}`, candidate.name, 'ok', 'works on this machine'));
      chosen ??= candidate.name;
    } catch (err) {
      const why = err?.cancelled ? 'timed out' : 'listed by ffmpeg, but no usable device or driver';
      lines.push(result(`encoder-${candidate.name}`, candidate.name, 'info', why));
    } finally {
      clearTimeout(timer);
    }
  }
  if (!chosen) {
    lines.push(result('encoders', 'Video encoders', 'fail', 'no encoder works', 'Your ffmpeg needs at least the software encoder libx264. Install a full build of ffmpeg.'));
  } else if (chosen === 'libx264') {
    lines.push(result('encoders', 'Video encoders', 'warn', 'Sofacrew will use the software encoder (libx264): it works everywhere but is slower than a graphics card', 'Hardware encoding needs a supported GPU and its driver (NVIDIA, AMD, Intel). It is optional.'));
  } else {
    lines.push(result('encoders', 'Video encoders', 'ok', `Sofacrew will use ${chosen}`));
  }
  return lines;
}

// Is the folder usable? A missing folder is fine if its parent is writable (Sofacrew creates it).
// `writeNeeded: false` is for the media folder: Sofacrew only reads your videos there, and the
// Docker setup mounts it read-only on purpose, so a read-only folder is fine, not a failure.
export function checkDirectory(label, dir, { fsApi = fs, writeNeeded = true } = {}) {
  const allowed = (target, mode) => {
    try {
      fsApi.accessSync(target, mode);
      return true;
    } catch {
      return false;
    }
  };
  const writable = (target) => allowed(target, fs.constants.W_OK);
  if (fsApi.existsSync(dir)) {
    if (!writeNeeded) {
      if (!allowed(dir, fs.constants.R_OK | fs.constants.X_OK)) {
        return result(`dir-${label}`, `${label} folder`, 'fail', `${dir} exists but Sofacrew cannot read it`, 'Fix the folder permissions, or point Sofacrew elsewhere (see the SOFACREW_*_DIR variables in the README).');
      }
      return result(`dir-${label}`, `${label} folder`, 'ok', writable(dir) ? dir : `${dir} (read-only: fine, Sofacrew never writes there)`);
    }
    return writable(dir)
      ? result(`dir-${label}`, `${label} folder`, 'ok', dir)
      : result(`dir-${label}`, `${label} folder`, 'fail', `${dir} exists but Sofacrew cannot write to it`, 'Fix the folder permissions, or point Sofacrew elsewhere (see the SOFACREW_*_DIR variables in the README).');
  }
  const parent = path.dirname(dir);
  return fsApi.existsSync(parent) && writable(parent)
    ? result(`dir-${label}`, `${label} folder`, 'info', `${dir} does not exist yet: Sofacrew creates it at the first start`)
    : result(`dir-${label}`, `${label} folder`, 'fail', `${dir} does not exist and cannot be created`, 'Create it yourself, or point Sofacrew elsewhere (see the SOFACREW_*_DIR variables in the README).');
}

const formatBytes = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

// Free space where the transcoded files go.
export async function checkDiskSpace(dir, { statfs = (target) => fs.promises.statfs(target) } = {}) {
  let target = dir;
  while (!fs.existsSync(target) && path.dirname(target) !== target) target = path.dirname(target);
  try {
    const stats = await statfs(target);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (free < CRITICAL_DISK_BYTES) return result('disk', 'Free disk space', 'fail', `${formatBytes(free)} free where the cache lives`, 'A transcoded 1080p episode takes several hundred MB.');
    if (free < LOW_DISK_BYTES) return result('disk', 'Free disk space', 'warn', `${formatBytes(free)} free where the cache lives`, 'A transcoded 1080p episode takes several hundred MB: free some space before encoding a season.');
    return result('disk', 'Free disk space', 'ok', `${formatBytes(free)} free where the cache lives`);
  } catch {
    return result('disk', 'Free disk space', 'info', 'could not be measured on this system');
  }
}

// Can Sofacrew listen on this port? (A Sofacrew that is already running answers "in use".)
export function checkPort(port, host, { createServer = () => net.createServer() } = {}) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (err) => {
      resolve(err.code === 'EADDRINUSE'
        ? result('port', `Port ${port}`, 'warn', `already in use on ${host}`, 'Sofacrew may already be running, or another program uses this port. Change "port" in config/config.json or SOFACREW_PORT.')
        : result('port', `Port ${port}`, 'fail', `cannot listen on ${host}: ${err.code || err.message}`));
    });
    server.listen(port, host, () => server.close(() => resolve(result('port', `Port ${port}`, 'ok', `free on ${host}`))));
  });
}

// Password and network exposure. Never reads the password out loud: only where it comes from.
export function checkSecurity(settings, env = process.env) {
  const out = [];
  const fromEnv = isUsablePassword(env.SOFACREW_HOST_PASSWORD) ? env.SOFACREW_HOST_PASSWORD : null;
  const fromFile = isUsablePassword(settings.fileConfig?.hostPassword) ? settings.fileConfig.hostPassword : null;
  const password = fromEnv ?? fromFile;
  if (!password) {
    out.push(result('password', 'Host password', 'info', 'not set yet: a strong random one is generated and saved in config/config.json at the first start'));
  } else if (password.length < MIN_RECOMMENDED_LENGTH) {
    out.push(result('password', 'Host password', 'warn', `set (${fromEnv ? 'environment variable' : 'config/config.json'}), but only ${password.length} characters`, `Use at least ${MIN_RECOMMENDED_LENGTH} characters, especially if Sofacrew is reachable from the internet.`));
  } else {
    out.push(result('password', 'Host password', 'ok', `set (${fromEnv ? 'environment variable' : 'config/config.json'})`));
  }
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(settings.host);
  out.push(loopback
    ? result('host', 'Network binding', 'ok', `${settings.host}: only this machine can reach Sofacrew directly`)
    : result('host', 'Network binding', 'warn', `${settings.host}: reachable by other machines over plain HTTP`, 'Fine on a trusted home network or inside a container behind a reverse proxy. Never expose this port to the internet directly: put a HTTPS reverse proxy in front.'));
  if (env.SOFACREW_DOMAIN) out.push(result('domain', 'Public domain', 'info', `SOFACREW_DOMAIN is set to ${env.SOFACREW_DOMAIN} (used by the provided Caddyfile)`));
  return out;
}

export function checkPlatform({ platform = process.platform, arch = process.arch, cpus = os.cpus().length, memory = os.totalmem(), inContainer = fs.existsSync('/.dockerenv') } = {}) {
  return result('platform', 'System', 'info', `${platform} ${arch}, ${cpus} CPU thread${cpus === 1 ? '' : 's'}, ${formatBytes(memory)} memory${inContainer ? ', running in a container' : ''}`);
}

// ---------------------------------------------------------------------- the report

const LABELS = { ok: ' OK ', info: 'INFO', warn: 'WARN', fail: 'FAIL' };

// The user's home folder is replaced by "~" so the report can be pasted in an issue.
export function formatReport(results, { version = 'unknown', home = os.homedir() } = {}) {
  const hide = (text) => (home && home.length > 1 ? String(text).split(home).join('~') : String(text));
  const lines = [`Sofacrew doctor (version ${version})`, ''];
  for (const entry of results) {
    lines.push(`[${LABELS[entry.status]}] ${hide(entry.title)}: ${hide(entry.detail)}`);
    if (entry.hint) lines.push(`       -> ${hide(entry.hint)}`);
  }
  const failures = results.filter((r) => r.status === 'fail').length;
  const warnings = results.filter((r) => r.status === 'warn').length;
  lines.push('');
  lines.push(failures > 0
    ? `${failures} problem${failures === 1 ? '' : 's'} to fix before Sofacrew can run.`
    : warnings > 0
      ? `Ready to run, with ${warnings} warning${warnings === 1 ? '' : 's'} to read.`
      : 'Everything looks good.');
  lines.push('If you ask for help, paste this report (it contains no password or token).');
  return lines.join('\n');
}

export function exitCodeOf(results) {
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}

// Runs every check on this machine.
export async function runChecks({ rootDir, env = process.env } = {}) {
  const settings = loadSettings({ rootDir, env });
  const results = [checkNode(), checkPlatform()];
  const ffmpeg = await checkBinary('ffmpeg');
  const ffprobe = await checkBinary('ffprobe');
  results.push(ffmpeg, ffprobe);
  if (ffmpeg.status === 'ok') results.push(...await checkEncoders());
  results.push(
    checkDirectory('Media', settings.mediaDir, { writeNeeded: false }),
    checkDirectory('Cache', settings.cacheDir),
    checkDirectory('Data', settings.dataDir),
    await checkDiskSpace(settings.cacheDir),
    await checkPort(settings.port, settings.host),
    ...checkSecurity(settings, env),
  );
  return results;
}
