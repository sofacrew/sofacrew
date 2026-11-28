import { describe, it, expect } from 'vitest';
import {
  PROFILE_COLORS, PROFILE_ICON_GROUPS, PROFILE_COLOR_IDS, PROFILE_ICON_IDS,
  sanitizeProfile, resolveProfile, defaultColorId, initialsOf, ringOf,
} from '../client/js/profile.js';

describe('fixed lists', () => {
  it('eight colours and one hundred and twenty-eight icons in four categories, with no duplicate', () => {
    expect(PROFILE_COLORS).toHaveLength(8);
    expect(PROFILE_COLOR_IDS.size).toBe(8);
    const icons = PROFILE_ICON_GROUPS.flatMap((g) => g.icons);
    expect(icons).toHaveLength(128);
    expect(PROFILE_ICON_IDS.size).toBe(128); // no duplicate identifier, within a category or between two
    expect(Object.fromEntries(PROFILE_ICON_GROUPS.map((g) => [g.id, g.icons.length])))
      .toEqual({ animals: 24, adventure: 48, objects: 40, symbols: 16 });
  });

  it('every icon identifier is a plain lowercase word (labels live in the locale files)', () => {
    for (const group of PROFILE_ICON_GROUPS) {
      expect(group.id).toMatch(/^[a-z]+$/);
      for (const icon of group.icons) expect(icon.id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it('every colour has a valid hexadecimal code', () => {
    for (const c of PROFILE_COLORS) expect(c.ring).toMatch(/^#[0-9a-f]{6}$/);
    expect(ringOf('copper')).toBe('#e08348');
    expect(ringOf('unknown')).toBeNull();
    expect(ringOf(undefined)).toBeNull();
  });
});

describe('sanitizeProfile: what the browser sends is never trustworthy', () => {
  it('keeps a known identifier', () => {
    expect(sanitizeProfile({ color: 'lilac', icon: 'ninja' })).toEqual({ color: 'lilac', icon: 'ninja' });
  });

  it('replaces everything else with null (default colour, two letters)', () => {
    const bad = [
      { color: 'red', icon: 'pikachu' },
      { color: '#ff0000', icon: '<img src=x onerror=alert(1)>' },
      { color: 'url(javascript:alert(1))', icon: '../../etc/passwd' },
      { color: 42, icon: { id: 'cat' } },
      { color: ['copper'], icon: true },
      { color: 'Cuivre', icon: 'CHAT' }, // case matters: exact list
      { color: ' cuivre', icon: 'chat ' },
      { color: '__proto__', icon: 'constructor' },
    ];
    for (const raw of bad) expect(sanitizeProfile(raw)).toEqual({ color: null, icon: null });
  });

  it('accepts a message without a profile, or anything at all in its place', () => {
    for (const raw of [undefined, null, {}, 'cat', 7, [], () => {}]) {
      expect(sanitizeProfile(raw)).toEqual({ color: null, icon: null });
    }
  });

  it('validates each field separately', () => {
    expect(sanitizeProfile({ color: 'pink', icon: 'nimporte' })).toEqual({ color: 'pink', icon: null });
    expect(sanitizeProfile({ color: 'nimporte', icon: 'cat' })).toEqual({ color: null, icon: 'cat' });
  });
});

describe('defaultColorId', () => {
  it('is stable and always a colour from the list', () => {
    expect(defaultColorId('Alex')).toBe(defaultColorId('Alex'));
    for (const name of ['Alex', 'Sam', 'Lou', 'Guest 482', '😀', '', undefined]) {
      expect(PROFILE_COLOR_IDS.has(defaultColorId(name))).toBe(true);
    }
  });

  it('gives varied colours to different names', () => {
    const used = new Set(['Alex', 'Sam', 'Lou', 'Max', 'Léa', 'Tom', 'Zoé', 'Noé'].map(defaultColorId));
    expect(used.size).toBeGreaterThanOrEqual(4);
  });
});

describe('resolveProfile', () => {
  it('always gives a concrete colour', () => {
    expect(resolveProfile('Alex', {}).color).toBe(defaultColorId('Alex'));
    expect(resolveProfile('Alex', { color: 'cyan', icon: 'robot' })).toEqual({ color: 'cyan', icon: 'robot' });
    expect(resolveProfile('Alex', { color: 'faux', icon: 'faux' })).toEqual({ color: defaultColorId('Alex'), icon: null });
  });
});

describe('initialsOf', () => {
  it('two words: the first two initials', () => {
    expect(initialsOf('Sam Lou')).toBe('SL');
    expect(initialsOf('jean pierre dupont')).toBe('JP');
  });

  it('one word: its first two letters', () => {
    expect(initialsOf('Alex')).toBe('AL');
    expect(initialsOf('Zoé')).toBe('ZO');
  });

  it('the default name "Guest 482" gives GU, not G4', () => {
    expect(initialsOf('Guest 482')).toBe('GU');
  });

  it('never cuts an emoji in two', () => {
    expect(initialsOf('😀😀 ok')).toBe('😀O');
    expect(initialsOf('😀')).toBe('😀');
  });

  it('an empty name does not crash', () => {
    expect(initialsOf('')).toBe('?');
    expect(initialsOf(undefined)).toBe('?');
    expect(initialsOf('   ')).toBe('?');
  });
});
