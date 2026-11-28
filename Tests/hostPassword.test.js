import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generatePassword, isUsablePassword, persistPassword, resolveHostPassword, MIN_RECOMMENDED_LENGTH,
} from '../server/hostPassword.js';

const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sofacrew-pw-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => { while (tmpDirs.length) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true }); });

describe('generatePassword', () => {
  it('gives 24 URL-safe characters, different every time', () => {
    const a = generatePassword();
    const b = generatePassword();
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(a).not.toBe(b);
  });

  it('draws from the random source it is given (so a test can pin it)', () => {
    expect(generatePassword(() => Buffer.alloc(18, 0))).toBe('A'.repeat(24));
  });
});

describe('isUsablePassword', () => {
  it('refuses empty values and the placeholders earlier versions shipped', () => {
    for (const value of ['', '   ', undefined, null, 42, {}, 'change-me-before-exposing-to-the-internet', 'change-moi-avant-exposition-internet']) {
      expect(isUsablePassword(value)).toBe(false);
    }
  });

  it('accepts any other string', () => {
    expect(isUsablePassword('x')).toBe(true);
    expect(isUsablePassword('correct horse battery staple')).toBe(true);
  });
});

describe('resolveHostPassword', () => {
  const never = () => { throw new Error('must not be called'); };

  it('the environment variable wins over the file', () => {
    const result = resolveHostPassword({
      env: { SOFACREW_HOST_PASSWORD: 'from-the-environment' },
      fileConfig: { hostPassword: 'from-the-file-1234' },
      configPath: 'unused',
      generate: never,
      persist: never,
    });
    expect(result).toEqual({ password: 'from-the-environment', source: 'env', generated: false, weak: false });
  });

  it('the password of config.json is used when there is no environment variable', () => {
    const result = resolveHostPassword({
      env: {}, fileConfig: { hostPassword: 'a-long-enough-password' }, configPath: 'unused', generate: never, persist: never,
    });
    expect(result).toMatchObject({ password: 'a-long-enough-password', source: 'file', generated: false, weak: false });
  });

  it('flags a short password that the user chose, without refusing it', () => {
    const result = resolveHostPassword({ env: {}, fileConfig: { hostPassword: 'short' }, configPath: 'unused', generate: never, persist: never });
    expect(result).toMatchObject({ password: 'short', weak: true });
    expect('x'.repeat(MIN_RECOMMENDED_LENGTH).length).toBe(MIN_RECOMMENDED_LENGTH);
    expect(resolveHostPassword({ env: { SOFACREW_HOST_PASSWORD: 'x'.repeat(MIN_RECOMMENDED_LENGTH) }, configPath: 'unused' }).weak).toBe(false);
  });

  it('a placeholder counts as "not set": a password is generated and saved', () => {
    const saved = [];
    const result = resolveHostPassword({
      env: {},
      fileConfig: { hostPassword: 'change-me-before-exposing-to-the-internet' },
      configPath: '/some/config.json',
      generate: () => 'generated-password-value',
      persist: (file, password) => saved.push([file, password]),
    });
    expect(result).toEqual({ password: 'generated-password-value', source: 'generated', generated: true, weak: false });
    expect(saved).toEqual([['/some/config.json', 'generated-password-value']]);
  });

  it('an empty environment variable is ignored', () => {
    const result = resolveHostPassword({
      env: { SOFACREW_HOST_PASSWORD: '' }, fileConfig: {}, configPath: 'p', generate: () => 'g'.repeat(24), persist: () => {},
    });
    expect(result.source).toBe('generated');
  });

  it('refuses to start, with a clear message, when the generated password cannot be saved', () => {
    expect(() => resolveHostPassword({
      env: {}, fileConfig: {}, configPath: '/readonly/config.json', generate: () => 'g'.repeat(24),
      persist: () => { throw new Error('EROFS'); },
    })).toThrow(/SOFACREW_HOST_PASSWORD.*\/readonly\/config\.json|\/readonly\/config\.json.*SOFACREW_HOST_PASSWORD/s);
  });

  it('never puts the password in an error message', () => {
    try {
      resolveHostPassword({ env: {}, fileConfig: {}, configPath: 'p', generate: () => 'SECRET-VALUE-12345', persist: () => { throw new Error('EROFS'); } });
    } catch (err) {
      expect(err.message).not.toContain('SECRET-VALUE-12345');
    }
  });
});

describe('persistPassword', () => {
  it('creates config/config.json with the password', () => {
    const dir = tmp();
    const file = path.join(dir, 'config', 'config.json');
    persistPassword(file, 'brand-new-password');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ hostPassword: 'brand-new-password' });
  });

  it('keeps the other settings already in the file', () => {
    const dir = tmp();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ port: 9090, host: '0.0.0.0', hostPassword: '' }));
    persistPassword(file, 'new-password-value');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ port: 9090, host: '0.0.0.0', hostPassword: 'new-password-value' });
  });

  it('leaves no temporary file behind', () => {
    const dir = tmp();
    persistPassword(path.join(dir, 'config.json'), 'whatever-value');
    expect(fs.readdirSync(dir)).toEqual(['config.json']);
  });

  it.skipIf(process.platform === 'win32')('restricts the file to its owner (where the OS supports it)', () => {
    const dir = tmp();
    const file = path.join(dir, 'config.json');
    persistPassword(file, 'private-value-1234');
    expect(fs.statSync(file).mode & 0o077).toBe(0);
  });

  it('refuses to overwrite a config file that is not valid JSON (the user keeps their file)', () => {
    const dir = tmp();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{ not json');
    expect(() => persistPassword(file, 'x'.repeat(24))).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
  });
});
