import { describe, it, expect } from 'vitest';
import { ICON_SHAPES } from '../client/js/avatarShapes.js';
import { PROFILE_ICON_IDS } from '../client/js/profile.js';

// The drawings are injected into the page through innerHTML. They come from a file of
// the repository, never from another viewer, but this test guarantees that a drawing can
// contain ONLY drawing: no script tag, no event handler, no address, and coordinates that
// stay inside the frame.

const ALLOWED_TAGS = new Set(['circle', 'ellipse', 'path', 'rect', 'g']);
const ALLOWED_ATTRIBUTES = new Set([
  'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'd', 'fill', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'transform',
]);
const ALLOWED_PAINT = new Set(['none', 'currentColor', 'var(--eye)']);

function parse(markup) {
  const tags = [];
  const re = /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>/g;
  let consumed = 0;
  let match;
  while ((match = re.exec(markup)) !== null) {
    if (match.index !== consumed) return { error: `unexpected text before the position ${match.index}` };
    consumed = match.index + match[0].length;
    const attributes = [...match[3].matchAll(/\s+([a-z-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    tags.push({ closing: match[1] === '/', name: match[2], attributes, selfClosing: match[4] === '/' });
  }
  if (consumed !== markup.length) return { error: 'unrecognised end of drawing' };
  return { tags };
}

describe('icon catalogue: the drawings match the identifiers', () => {
  it('every profile identifier has a drawing, and every drawing an identifier', () => {
    const drawn = new Set(Object.keys(ICON_SHAPES));
    expect([...PROFILE_ICON_IDS].filter((id) => !drawn.has(id))).toEqual([]);
    expect([...drawn].filter((id) => !PROFILE_ICON_IDS.has(id))).toEqual([]);
    expect(drawn.size).toBe(128);
  });
});

describe('icon catalogue: a drawing contains nothing but drawing', () => {
  for (const [id, markup] of Object.entries(ICON_SHAPES)) {
    it(`${id}`, () => {
      const { tags, error } = parse(markup);
      expect(error).toBeUndefined();
      expect(tags.length).toBeGreaterThan(0);

      const open = [];
      for (const tag of tags) {
        expect(ALLOWED_TAGS.has(tag.name)).toBe(true);
        if (tag.closing) {
          expect(open.pop()).toBe(tag.name); // properly nested tags
          continue;
        }
        for (const [name, value] of tag.attributes) {
          expect(ALLOWED_ATTRIBUTES.has(name)).toBe(true);
          expect(value).not.toMatch(/url\(|javascript:|data:|<|>|&|script/i);
          if (name === 'fill' || name === 'stroke') expect(ALLOWED_PAINT.has(value)).toBe(true);
        }
        if (!tag.selfClosing) open.push(tag.name);
      }
      expect(open).toEqual([]); // nothing left open at the end

      // Path coordinates: numbers, inside the 32x32 frame (margin included).
      for (const tag of tags) {
        const d = tag.attributes.find(([name]) => name === 'd')?.[1];
        if (d === undefined) continue;
        expect(d).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9 ,.-]+$/);
        for (const number of d.match(/-?\d*\.?\d+/g) ?? []) {
          const n = Number(number);
          expect(Number.isFinite(n)).toBe(true);
          expect(n).toBeGreaterThanOrEqual(-4);
          expect(n).toBeLessThanOrEqual(36);
        }
      }
    });
  }
});

describe('icon catalogue: the check knows how to refuse', () => {
  it('a script tag or an event handler would make the analysis fail', () => {
    expect(parse('<circle cx="1" cy="1" r="1"/>').error).toBeUndefined();
    const script = parse('<script>alert(1)</script>');
    expect(script.error ?? script.tags.some((t) => !ALLOWED_TAGS.has(t.name))).toBeTruthy();
    const handler = parse('<circle cx="1" cy="1" r="1" onload="alert(1)"/>');
    expect(handler.tags[0].attributes.some(([name]) => !ALLOWED_ATTRIBUTES.has(name))).toBe(true);
    expect(parse('<circle cx="1"').error).toBeDefined();
  });
});
