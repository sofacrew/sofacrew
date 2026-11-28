import { describe, it, expect } from 'vitest';
import { parseTrustProxy, DEFAULT_TRUST_PROXY } from '../server/trustProxy.js';

describe('parseTrustProxy', () => {
  it('defaults to the loopback address when nothing is set', () => {
    for (const value of [undefined, null, '', '   ']) expect(parseTrustProxy(value)).toBe(DEFAULT_TRUST_PROXY);
    expect(DEFAULT_TRUST_PROXY).toBe('loopback');
  });

  it('accepts the Express keywords, alone or in a list', () => {
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy('loopback, uniquelocal')).toBe('loopback, uniquelocal');
    expect(parseTrustProxy(' loopback ,linklocal,uniquelocal ')).toBe('loopback, linklocal, uniquelocal');
  });

  it('accepts addresses and networks, IPv4 and IPv6', () => {
    expect(parseTrustProxy('10.0.0.5')).toBe('10.0.0.5');
    expect(parseTrustProxy('172.16.0.0/12, 192.168.0.0/16')).toBe('172.16.0.0/12, 192.168.0.0/16');
    expect(parseTrustProxy('::1')).toBe('::1');
    expect(parseTrustProxy('fd00::/8')).toBe('fd00::/8');
  });

  it('a lone number is a hop count for Express', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy(2)).toBe(2);
  });

  it('refuses anything else, because the value goes straight into Express', () => {
    for (const bad of ['true', 'all', '*', 'loopback; drop', 'evil.example.com', '1, loopbac', '300', '-1', '1.2.3', 'loopback,', ',']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(/SOFACREW_TRUST_PROXY/);
    }
  });

  it('the error never repeats a long value in full', () => {
    try {
      parseTrustProxy(`bad${'x'.repeat(500)}`);
    } catch (err) {
      expect(err.message.length).toBeLessThan(300);
    }
  });
});
