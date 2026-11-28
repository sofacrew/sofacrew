// Host password: where it comes from, and what happens on the very first run.
//
// Order of precedence: the SOFACREW_HOST_PASSWORD environment variable, then the
// "hostPassword" of config/config.json, then (first run only) a random password that is
// generated and saved into config/config.json. There is deliberately NO default password:
// a default value is a known value, and Sofacrew is often reachable from the internet.
// The password itself is never printed: the log only says where it was saved.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Values that earlier versions of the example config shipped: they count as "not set".
const PLACEHOLDERS = new Set(['', 'change-me-before-exposing-to-the-internet', 'change-moi-avant-exposition-internet']);

export const MIN_RECOMMENDED_LENGTH = 12;

// 24 URL-safe characters (144 bits), easy to copy and impossible to guess.
export function generatePassword(randomBytes = crypto.randomBytes) {
  return randomBytes(18).toString('base64url');
}

export function isUsablePassword(value) {
  return typeof value === 'string' && !PLACEHOLDERS.has(value.trim());
}

// Writes config/config.json (creating it, or adding the field to what is already there)
// with a permission mode that keeps it private to the user where the OS supports it.
export function persistPassword(configPath, password, { fsModule = fs } = {}) {
  let current = {};
  if (fsModule.existsSync(configPath)) current = JSON.parse(fsModule.readFileSync(configPath, 'utf8'));
  fsModule.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmp = `${configPath}.${process.pid}.tmp`;
  fsModule.writeFileSync(tmp, `${JSON.stringify({ ...current, hostPassword: password }, null, 2)}\n`, { mode: 0o600 });
  fsModule.renameSync(tmp, configPath);
}

// Returns { password, source, generated, weak }:
//  source: 'env' | 'file' | 'generated'
//  weak:   a password the user chose themselves that is shorter than the recommendation.
// Throws a clear error if a password has to be generated and cannot be saved (for example
// a read-only folder): a password that changes at every start would lock the host out.
export function resolveHostPassword({ env = process.env, fileConfig = {}, configPath, generate = generatePassword, persist = persistPassword }) {
  if (isUsablePassword(env.SOFACREW_HOST_PASSWORD)) {
    const password = env.SOFACREW_HOST_PASSWORD;
    return { password, source: 'env', generated: false, weak: password.length < MIN_RECOMMENDED_LENGTH };
  }
  if (isUsablePassword(fileConfig.hostPassword)) {
    const password = fileConfig.hostPassword;
    return { password, source: 'file', generated: false, weak: password.length < MIN_RECOMMENDED_LENGTH };
  }
  const password = generate();
  try {
    persist(configPath, password);
  } catch (err) {
    throw new Error(
      `No host password is set and none could be saved to ${configPath} (${err.message}). `
      + 'Set the SOFACREW_HOST_PASSWORD environment variable, or make that folder writable.',
    );
  }
  return { password, source: 'generated', generated: true, weak: false };
}
