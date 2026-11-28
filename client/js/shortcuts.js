// Player keyboard shortcuts, modelled on YouTube. Pure logic: the function receives
// the fields of a KeyboardEvent and says which action to run (or null), player.js
// executes it.
//
// Three keyboard pitfalls, all checked by the tests:
//  - AZERTY: `event.code` describes the PHYSICAL position of the key (the key labelled
//    M has the code "Semicolon", the one labelled "," has the code "KeyM"). Letters
//    are therefore read from `event.key`, never from `event.code` (the old code
//    triggered mute on the "," key). `code` is only a fallback for a non-Latin layout
//    (Cyrillic, Greek).
//  - Numeric keypad: with Num Lock off, the 4/6/8/2 keys send key = "ArrowLeft"/
//    "ArrowRight"/... with code = "Numpad4"...: arrows are therefore also read from
//    `key`. With Num Lock on, they are digits (jump in %).
//  - Top-row digits on AZERTY: without Shift, key is "&", "é"... but code is
//    "Digit1"...: so we read `code`.

export const SEEK_SHORT_SECONDS = 5;
export const SEEK_LONG_SECONDS = 10;
export const VOLUME_STEP = 0.05;

const LETTER_ACTIONS = {
  k: { type: 'toggle-play' },
  j: { type: 'seek-by', seconds: -SEEK_LONG_SECONDS, repeatable: true },
  l: { type: 'seek-by', seconds: SEEK_LONG_SECONDS, repeatable: true },
  m: { type: 'toggle-mute' },
  f: { type: 'toggle-fullscreen' },
  c: { type: 'toggle-subtitles' },
  t: { type: 'cycle-size' },
  n: { type: 'next-episode' },
};

// Letter key, lowercase, or null.
function letterOf({ key, code }) {
  if (typeof key === 'string' && /^[a-z]$/i.test(key)) return key.toLowerCase();
  // Non-Latin layout: the letter is not in `key`, so we take the position.
  if (typeof key === 'string' && /^\p{L}$/u.test(key)) {
    const match = /^Key([A-Z])$/.exec(code || '');
    if (match) return match[1].toLowerCase();
  }
  return null;
}

// Digit 0-9, or null.
function digitOf({ key, code, shiftKey }) {
  if (typeof key === 'string' && /^\d$/.test(key)) return Number(key);
  const match = /^Digit(\d)$/.exec(code || '');
  // Top row on AZERTY, without Shift. With Shift on a QWERTY layout it would be "!" "@"
  // "#"...: we do not turn that into a jump in the video.
  if (match && !shiftKey) return Number(match[1]);
  return null;
}

// event: { key, code, ctrlKey, metaKey, altKey, shiftKey }.
// Returns { type, ...arguments, repeatable? } or null.
// `repeatable`: the action may repeat while the key is held down (jump, volume).
// Toggles (play, mute, fullscreen, subtitles, size, next episode) ignore repetition,
// otherwise a held key would make the whole room's playback flicker, or skip episodes.
export function resolveShortcut(event) {
  // Ctrl+F, Alt+Arrow (browser back/forward), Cmd+...: never ours.
  if (event.ctrlKey || event.metaKey || event.altKey) return null;

  switch (event.key) {
    case ' ':
    case 'Spacebar':
      return { type: 'toggle-play' };
    case 'ArrowLeft':
      return { type: 'seek-by', seconds: -SEEK_SHORT_SECONDS, repeatable: true };
    case 'ArrowRight':
      return { type: 'seek-by', seconds: SEEK_SHORT_SECONDS, repeatable: true };
    case 'ArrowUp':
      return { type: 'volume-by', delta: VOLUME_STEP, repeatable: true };
    case 'ArrowDown':
      return { type: 'volume-by', delta: -VOLUME_STEP, repeatable: true };
    default:
  }

  const letter = letterOf(event);
  if (letter) return LETTER_ACTIONS[letter] ? { ...LETTER_ACTIONS[letter] } : null;

  const digit = digitOf(event);
  if (digit !== null) return { type: 'seek-ratio', ratio: digit / 10 };

  return null;
}
