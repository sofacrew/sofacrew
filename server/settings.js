// Reads the settings (folders, port, host) from config/config.json and the environment,
// without any side effect: it never creates a file and never generates a password. The
// server (config.js) and the diagnostic command (doctor.js) both build on it, so they
// always agree on where things are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseTrustProxy } from './trustProxy.js';

export const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readJson(file, { optional = false } = {}) {
  if (optional && !fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Environment variables win over config.json (this is what lets the tests start a real
// server on temporary folders, without ever touching the user's library or cache).
export function loadSettings({ rootDir = defaultRootDir, env = process.env } = {}) {
  const configPath = path.join(rootDir, 'config', 'config.json');
  const base = readJson(path.join(rootDir, 'config', 'config.example.json'));
  const fileConfig = readJson(configPath, { optional: true });
  const merged = { ...base, ...fileConfig };
  const folder = (variable, key, fallback) => path.resolve(rootDir, env[variable] || merged[key] || fallback);
  return {
    rootDir,
    configPath,
    fileConfig,
    configFileExists: fs.existsSync(configPath),
    port: Number(env.SOFACREW_PORT || merged.port || 8080),
    // 127.0.0.1 by default: the Node server is only reachable through a reverse proxy
    // (Caddy) on the same machine. Internet access goes through the proxy, never directly
    // through this bind. To open Sofacrew to other machines on the local network without a
    // reverse proxy, set "host": "0.0.0.0" (plain HTTP: reserve it for a trusted network).
    host: env.SOFACREW_HOST || merged.host || '127.0.0.1',
    mediaDir: folder('SOFACREW_MEDIA_DIR', 'mediaDir', './media'),
    cacheDir: folder('SOFACREW_CACHE_DIR', 'cacheDir', './cache'),
    // Data to keep (watched episodes, rooms...), separate from the cache: emptying the
    // transcoding cache does not touch it. Ignored by git.
    dataDir: folder('SOFACREW_DATA_DIR', 'dataDir', './data'),
    // Series posters (see library/posters.js): a folder to fill by hand.
    postersDir: folder('SOFACREW_POSTERS_DIR', 'postersDir', './posters'),
    inviteTokenLength: merged.rooms?.inviteTokenLength ?? 32,
    trustProxy: parseTrustProxy(env.SOFACREW_TRUST_PROXY ?? merged.trustProxy),
  };
}
