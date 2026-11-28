import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOCALES, DEFAULT_LOCALE, LOCALE_STORAGE_KEY, pickLocale, setLocale, getLocale, t, tServer,
} from '../client/js/i18n.js';
import { PROFILE_COLORS, PROFILE_ICON_GROUPS } from '../client/js/profile.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const baseKey = (key) => key.replace(PLURAL_SUFFIX, '');
const placeholders = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));

// base key -> union of the placeholders of its plural variants
function describeMessages(messages) {
  const bases = new Map();
  for (const [key, text] of Object.entries(messages)) {
    const base = baseKey(key);
    const known = bases.get(base) ?? new Set();
    for (const name of placeholders(text)) known.add(name);
    bases.set(base, known);
  }
  return bases;
}

afterEach(() => setLocale(DEFAULT_LOCALE));

describe('locales: the two languages say the same things', () => {
  const en = describeMessages(LOCALES.en.messages);
  const fr = describeMessages(LOCALES.fr.messages);

  it('every message exists in every language', () => {
    expect([...en.keys()].filter((k) => !fr.has(k))).toEqual([]);
    expect([...fr.keys()].filter((k) => !en.has(k))).toEqual([]);
  });

  it('a message uses the same {parameters} in every language', () => {
    for (const [key, names] of en) {
      expect([key, [...fr.get(key)].sort()]).toEqual([key, [...names].sort()]);
    }
  });

  it('no message is empty, and plural variants only exist for the languages that need them', () => {
    for (const locale of Object.values(LOCALES)) {
      for (const [key, text] of Object.entries(locale.messages)) {
        expect([key, text.trim().length > 0]).toEqual([key, true]);
      }
    }
    // English and French both have exactly "one" and "other"
    for (const code of ['en', 'fr']) {
      for (const key of Object.keys(LOCALES[code].messages)) {
        const match = PLURAL_SUFFIX.exec(key);
        if (match) expect(['one', 'other']).toContain(match[1]);
      }
    }
  });

  it('every profile colour, icon and category has a name in every language', () => {
    for (const code of Object.keys(LOCALES)) {
      const { messages } = LOCALES[code];
      for (const color of PROFILE_COLORS) expect([code, color.id, messages[`profile.color.${color.id}`]]).toEqual([code, color.id, expect.stringMatching(/\S/)]);
      for (const group of PROFILE_ICON_GROUPS) {
        expect([code, group.id, messages[`profile.group.${group.id}`]]).toEqual([code, group.id, expect.stringMatching(/\S/)]);
        for (const icon of group.icons) expect([code, icon.id, messages[`profile.icon.${icon.id}`]]).toEqual([code, icon.id, expect.stringMatching(/\S/)]);
      }
    }
  });
});

describe('the keys used by the code exist', () => {
  const files = fs.readdirSync(path.join(root, 'client/js')).filter((f) => f.endsWith('.js')).map((f) => `client/js/${f}`);
  const used = new Map();
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(/\b(?:t|translate)\(\s*['"`]([A-Za-z0-9_.]+)['"`]/g)) used.set(match[1], file);
  }
  for (const file of ['client/index.html', 'client/room.html']) {
    for (const match of read(file).matchAll(/data-i18n[a-z-]*="([A-Za-z0-9_.]+)"/g)) used.set(match[1], file);
  }

  it('finds a reasonable number of keys (the scan itself works)', () => {
    expect(used.size).toBeGreaterThan(150);
  });

  it('every key used in the JavaScript and the HTML is defined in English and in French', () => {
    const missing = [];
    for (const [key, file] of used) {
      for (const code of Object.keys(LOCALES)) {
        const m = LOCALES[code].messages;
        if (!Object.hasOwn(m, key) && !Object.hasOwn(m, `${key}_one`) && !Object.hasOwn(m, `${key}_other`)) missing.push(`${code}: ${key} (${file})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the English text written in the HTML matches the English message', () => {
    for (const file of ['client/index.html', 'client/room.html']) {
      for (const match of read(file).matchAll(/<(\w+)[^>]*\bdata-i18n="([A-Za-z0-9_.]+)"[^>]*>([^<]*)</g)) {
        const [, , key, text] = match;
        if (text.trim() === '') continue;
        expect([file, key, text.trim()]).toEqual([file, key, LOCALES.en.messages[key] ?? LOCALES.en.messages[`${key}_other`]]);
      }
    }
  });
});

describe('pickLocale', () => {
  it('the explicit choice wins, then the first language we translate, then English', () => {
    expect(pickLocale({ stored: 'fr', languages: ['en-US'] })).toBe('fr');
    expect(pickLocale({ stored: 'en', languages: ['fr-FR'] })).toBe('en');
    expect(pickLocale({ stored: null, languages: ['de-DE', 'fr-CA', 'en'] })).toBe('fr');
    expect(pickLocale({ stored: null, languages: ['fr-FR'] })).toBe('fr');
    expect(pickLocale({ stored: null, languages: ['de-DE', 'ja'] })).toBe('en');
    expect(pickLocale({})).toBe('en');
  });

  it('ignores a stored value it does not know', () => {
    expect(pickLocale({ stored: 'xx', languages: ['fr'] })).toBe('fr');
    expect(pickLocale({ stored: '<script>', languages: [] })).toBe('en');
    expect(pickLocale({ stored: { toString: () => 'fr' }, languages: [] })).toBe('en');
  });

  it('uses a storage key of its own', () => {
    expect(LOCALE_STORAGE_KEY).toBe('sofacrew:lang');
  });
});

describe('t', () => {
  it('translates, fills the parameters and falls back to English then to the key', () => {
    setLocale('en');
    expect(t('rooms.kicked', { name: 'Sam' })).toBe('Sam was kicked');
    setLocale('fr');
    expect(t('rooms.kicked', { name: 'Sam' })).toBe('Sam a été exclu');
    expect(t('no.such.key')).toBe('no.such.key');
    expect(t('rooms.kicked')).toBe('{name} a été exclu'); // a missing parameter stays visible
    setLocale('xx');
    expect(getLocale()).toBe('en');
  });

  it('picks the plural variant of the language', () => {
    setLocale('en');
    expect(t('group.episodes', { count: 1 })).toBe('1 episode');
    expect(t('group.episodes', { count: 0 })).toBe('0 episodes');
    expect(t('group.episodes', { count: 5 })).toBe('5 episodes');
    setLocale('fr');
    expect(t('group.episodes', { count: 0 })).toBe('0 épisode'); // in French, zero is singular
    expect(t('group.episodes', { count: 1 })).toBe('1 épisode');
    expect(t('group.episodes', { count: 2 })).toBe('2 épisodes');
  });

  it('a key without plural variants still works with a count', () => {
    setLocale('en');
    expect(t('queue.waiting', { count: 3 })).toBe('3 waiting');
    setLocale('fr');
    expect(t('queue.waiting', { count: 3 })).toBe('3 en attente');
  });

  it('never interprets what a parameter contains (no HTML, no nested parameter)', () => {
    setLocale('en');
    expect(t('rooms.kicked', { name: '<img onerror=x> {name}' })).toBe('<img onerror=x> {name} was kicked');
  });
});

describe('tServer: the sentences of the server', () => {
  it('English is returned as it is', () => {
    setLocale('en');
    expect(tServer('room not found')).toBe('room not found');
    expect(tServer('anything else')).toBe('anything else');
  });

  it('French translates the known sentences, exactly or by pattern', () => {
    setLocale('fr');
    expect(tServer('room not found')).toBe('room introuvable');
    expect(tServer('a room cannot exceed 200 episodes')).toBe('une room ne peut pas dépasser 200 épisodes');
    expect(tServer('mediaIds must contain 1 to 50 episodes, without duplicates')).toBe('mediaIds doit contenir de 1 à 50 épisodes, sans doublon');
    expect(tServer('something new')).toBe('something new');
    expect(tServer(undefined)).toBe('undefined');
  });

  it('the fixed error sentences written in the server code all have a French translation', () => {
    const source = read('server/index.js');
    const sentences = new Set();
    for (const match of source.matchAll(/error: (['"])([^'"`$\n]+?)\1/g)) sentences.add(match[2]);
    for (const match of source.matchAll(/\.send\((['"])([^'"`$\n]+?)\1\)/g)) sentences.add(match[2]);
    for (const match of source.matchAll(/^\s+(?:kicked|locked): '([^'\n]+)'/gm)) sentences.add(match[1]);
    expect(sentences.size).toBeGreaterThan(20);
    const missing = [...sentences].filter((s) => !Object.hasOwn(LOCALES.fr.server, s));
    expect(missing).toEqual([]);
  });

  it('the sentences kept in manifests or groups by the server are translated too', () => {
    for (const sentence of [
      read('server/cacheMaintenance.js').match(/INTERRUPTED_MESSAGE = "([^"]+)"/)?.[1],
      'Other files',
    ]) {
      expect(Object.hasOwn(LOCALES.fr.server, sentence)).toBe(true);
    }
  });
});

describe('the language of the viewer is remembered per browser', () => {
  let saved;
  beforeEach(() => { saved = getLocale(); });
  afterEach(() => setLocale(saved));

  it('setLocale only accepts a translated language', () => {
    expect(setLocale('fr')).toBe('fr');
    expect(setLocale('de')).toBe('en');
  });
});
