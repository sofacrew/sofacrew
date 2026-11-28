// Log of a room: what happens in it (arrivals, departures, pause, play, jumps), kept in
// memory for the latest events. Pure logic, injected clock. The displayed text ("Sam
// paused at 4:37") is built on the client side from these fields: the server never
// forwards a sentence written by a viewer, only validated fields.

export const DEFAULT_NAME = 'Guest';
export const MAX_NAME_LENGTH = 24;

// Characters that must never end up in a name shown to others: controls, zero-width
// spaces and text-direction marks (which would let one text pass for another or reverse
// it). Written as ranges of character numbers rather than as a regular expression: these
// characters are invisible and easily corrupted when the code is copied.
const FORBIDDEN_RANGES = [
  [0x0000, 0x001f], // controls
  [0x007f, 0x009f], // controls
  [0x200b, 0x200f], // zero-width spaces, text-direction marks
  [0x2028, 0x202e], // line separators, reading-direction override
  [0x2060, 0x206f], // invisible joiners and isolates
  [0xfeff, 0xfeff], // byte order mark
];

function stripForbidden(text) {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (!FORBIDDEN_RANGES.some(([low, high]) => cp >= low && cp <= high)) out += ch;
  }
  return out;
}

// Returns a clean name of 1 to 24 characters, or null (the server then uses the default
// name). Length counted in real characters, not UTF-16 units: an emoji must not be cut
// in two.
export function sanitizeName(raw) {
  if (typeof raw !== 'string') return null;
  // Line breaks and tabs become spaces (before the control-character cleanup, which would
  // delete them and glue the words together).
  const cleaned = stripForbidden(raw.replace(/\s+/g, ' ')).replace(/\s+/g, ' ').trim();
  const chars = [...cleaned].slice(0, MAX_NAME_LENGTH).join('').trim();
  return chars || null;
}

const SEEK_COALESCE_MS = 3000;
const MAX_EVENTS = 50;

export function createEventLog({ max = MAX_EVENTS, coalesceMs = SEEK_COALESCE_MS, now = Date.now } = {}) {
  const events = [];
  let nextId = 1;

  // event: { kind, viewerId, name, positionSeconds?, fromSeconds?, via? }
  // Returns the event as stored. A burst of jumps by the same viewer (arrow key held down)
  // makes a single line: it is updated, with the same id, and keeps the burst's starting
  // point for the direction.
  function record(event) {
    const t = now();
    const last = events[events.length - 1];
    if (event.kind === 'seek' && last?.kind === 'seek' && last.viewerId === event.viewerId && t - last.at <= coalesceMs) {
      Object.assign(last, { at: t, positionSeconds: event.positionSeconds, via: event.via });
      return last;
    }
    const stored = { id: nextId, at: t, ...event };
    nextId += 1;
    events.push(stored);
    while (events.length > max) events.shift();
    return stored;
  }

  return {
    record,
    snapshot: () => events.map(publicEvent),
  };
}

// What goes out to the browsers: never the internal connection identifier.
export function publicEvent(event) {
  const { viewerId, ...rest } = event; // eslint-disable-line no-unused-vars
  return rest;
}
