import { describe, it, expect } from 'vitest';
import {
  resolveShortcut, SEEK_SHORT_SECONDS, SEEK_LONG_SECONDS, VOLUME_STEP,
} from '../client/js/shortcuts.js';

// A keyboard event as the browser sends it: key (what the key types in the active
// layout) and code (its physical position).
const press = (key, code, extra = {}) => ({
  key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra,
});

describe('resolveShortcut: playback and jumps', () => {
  it('Space and K toggle playback', () => {
    expect(resolveShortcut(press(' ', 'Space'))).toEqual({ type: 'toggle-play' });
    expect(resolveShortcut(press('k', 'KeyK'))).toEqual({ type: 'toggle-play' });
    expect(resolveShortcut(press('K', 'KeyK', { shiftKey: true }))).toEqual({ type: 'toggle-play' });
  });

  it('the arrows jump 5 s, J and L 10 s, like YouTube', () => {
    expect(resolveShortcut(press('ArrowLeft', 'ArrowLeft'))).toMatchObject({ type: 'seek-by', seconds: -SEEK_SHORT_SECONDS });
    expect(resolveShortcut(press('ArrowRight', 'ArrowRight'))).toMatchObject({ type: 'seek-by', seconds: SEEK_SHORT_SECONDS });
    expect(resolveShortcut(press('j', 'KeyJ'))).toMatchObject({ type: 'seek-by', seconds: -SEEK_LONG_SECONDS });
    expect(resolveShortcut(press('l', 'KeyL'))).toMatchObject({ type: 'seek-by', seconds: SEEK_LONG_SECONDS });
  });

  it('the digits jump to the matching tenth', () => {
    expect(resolveShortcut(press('0', 'Digit0'))).toEqual({ type: 'seek-ratio', ratio: 0 });
    expect(resolveShortcut(press('4', 'Digit4'))).toEqual({ type: 'seek-ratio', ratio: 0.4 });
    expect(resolveShortcut(press('9', 'Digit9'))).toEqual({ type: 'seek-ratio', ratio: 0.9 });
  });
});

describe('resolveShortcut: volume, sound, display', () => {
  it('up and down change the volume by 5%', () => {
    expect(resolveShortcut(press('ArrowUp', 'ArrowUp'))).toMatchObject({ type: 'volume-by', delta: VOLUME_STEP });
    expect(resolveShortcut(press('ArrowDown', 'ArrowDown'))).toMatchObject({ type: 'volume-by', delta: -VOLUME_STEP });
  });

  it('M, F, C, T, N trigger mute, fullscreen, subtitles, size, next episode', () => {
    expect(resolveShortcut(press('m', 'Semicolon')).type).toBe('toggle-mute');
    expect(resolveShortcut(press('f', 'KeyF')).type).toBe('toggle-fullscreen');
    expect(resolveShortcut(press('c', 'KeyC')).type).toBe('toggle-subtitles');
    expect(resolveShortcut(press('t', 'KeyT')).type).toBe('cycle-size');
    expect(resolveShortcut(press('n', 'KeyN')).type).toBe('next-episode');
  });

  it('only jumps and volume repeat while the key stays down', () => {
    for (const e of [press('ArrowLeft', 'ArrowLeft'), press('ArrowUp', 'ArrowUp'), press('j', 'KeyJ')]) {
      expect(resolveShortcut(e).repeatable).toBe(true);
    }
    for (const e of [press(' ', 'Space'), press('m', 'KeyM'), press('f', 'KeyF'), press('c', 'KeyC'), press('n', 'KeyN'), press('t', 'KeyT')]) {
      expect(resolveShortcut(e).repeatable).toBeUndefined();
    }
  });

  it('returns a copy: modifying the result does not change the table', () => {
    const a = resolveShortcut(press('j', 'KeyJ'));
    a.seconds = 999;
    expect(resolveShortcut(press('j', 'KeyJ')).seconds).toBe(-SEEK_LONG_SECONDS);
  });
});

describe('resolveShortcut: real keyboards', () => {
  it('AZERTY: the key labelled M (code Semicolon) mutes the sound', () => {
    expect(resolveShortcut(press('m', 'Semicolon')).type).toBe('toggle-mute');
  });

  it('AZERTY: the "," key (code KeyM, the M position on QWERTY) does nothing', () => {
    expect(resolveShortcut(press(',', 'KeyM'))).toBeNull();
    expect(resolveShortcut(press(';', 'Comma'))).toBeNull();
  });

  it('AZERTY: top-row digits, with or without Shift', () => {
    expect(resolveShortcut(press('&', 'Digit1'))).toEqual({ type: 'seek-ratio', ratio: 0.1 });
    expect(resolveShortcut(press('é', 'Digit2'))).toEqual({ type: 'seek-ratio', ratio: 0.2 });
    expect(resolveShortcut(press('1', 'Digit1', { shiftKey: true }))).toEqual({ type: 'seek-ratio', ratio: 0.1 });
  });

  it('QWERTY: Shift+1 ("!") does not jump in the video', () => {
    expect(resolveShortcut(press('!', 'Digit1', { shiftKey: true }))).toBeNull();
  });

  it('numeric keypad, Num Lock off: 4/6/8/2 are arrows', () => {
    expect(resolveShortcut(press('ArrowLeft', 'Numpad4'))).toMatchObject({ type: 'seek-by', seconds: -SEEK_SHORT_SECONDS });
    expect(resolveShortcut(press('ArrowRight', 'Numpad6'))).toMatchObject({ type: 'seek-by', seconds: SEEK_SHORT_SECONDS });
    expect(resolveShortcut(press('ArrowUp', 'Numpad8'))).toMatchObject({ type: 'volume-by', delta: VOLUME_STEP });
    expect(resolveShortcut(press('ArrowDown', 'Numpad2'))).toMatchObject({ type: 'volume-by', delta: -VOLUME_STEP });
  });

  it('numeric keypad, Num Lock on: the digits jump in percent', () => {
    expect(resolveShortcut(press('4', 'Numpad4'))).toEqual({ type: 'seek-ratio', ratio: 0.4 });
    expect(resolveShortcut(press('0', 'Numpad0'))).toEqual({ type: 'seek-ratio', ratio: 0 });
  });

  it('non-Latin layout: the letter is read from the physical position', () => {
    expect(resolveShortcut(press('ь', 'KeyM')).type).toBe('toggle-mute'); // Cyrillic
    expect(resolveShortcut(press('а', 'KeyF')).type).toBe('toggle-fullscreen');
  });
});

describe('resolveShortcut: never steals a browser shortcut', () => {
  it('ignores anything that carries Ctrl, Cmd or Alt', () => {
    expect(resolveShortcut(press('f', 'KeyF', { ctrlKey: true }))).toBeNull();      // search in the page
    expect(resolveShortcut(press('ArrowLeft', 'ArrowLeft', { altKey: true }))).toBeNull(); // previous page
    expect(resolveShortcut(press('m', 'KeyM', { metaKey: true }))).toBeNull();
    expect(resolveShortcut(press(' ', 'Space', { ctrlKey: true }))).toBeNull();
    expect(resolveShortcut(press('4', 'Digit4', { ctrlKey: true }))).toBeNull();    // switch tab
  });

  it('ignores keys that are not shortcuts', () => {
    for (const [key, code] of [['Enter', 'Enter'], ['Tab', 'Tab'], ['Escape', 'Escape'], ['Shift', 'ShiftLeft'], ['F5', 'F5'],
      ['End', 'End'], ['z', 'KeyW'], ['a', 'KeyQ'], ['Dead', 'BracketLeft'], ['', 'Unidentified']]) {
      expect(resolveShortcut(press(key, code))).toBeNull();
    }
  });

  it('does not crash on an incomplete event', () => {
    expect(resolveShortcut({})).toBeNull();
    expect(resolveShortcut({ key: undefined, code: undefined })).toBeNull();
  });
});
