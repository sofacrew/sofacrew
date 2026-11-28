import { describe, it, expect } from 'vitest';
import { classifyChapters } from '../server/transcode/chapters.js';

// Chapters as ffprobe returns them, taken from real files.
const ch = (start, end, title) => ({ start_time: String(start), end_time: String(end), tags: title === undefined ? {} : { title } });

describe('classifyChapters: real files', () => {
  it('Moonfall E05: generic "Chapter 1", Intro recognised, generic "Chapter 2"', () => {
    const out = classifyChapters([ch(0, 97, 'Chapter 1'), ch(97, 184, 'Intro'), ch(184, 1419.962, 'Chapter 2')], 1419.962);
    expect(out).toEqual([
      { start: 0, end: 97, title: null, kind: null },
      { start: 97, end: 184, title: 'Intro', kind: 'intro' },
      { start: 184, end: 1419.962, title: null, kind: null },
    ]);
  });

  it('Moonfall E04: Intro then Credits', () => {
    const out = classifyChapters([ch(0, 44, 'Chapter 1'), ch(44, 132, 'Intro'), ch(132, 1330, 'Chapter 2'), ch(1330, 1420.045, 'Credits')], 1420.045);
    expect(out.map((c) => c.kind)).toEqual([null, 'intro', null, 'credits']);
  });

  it('Lantern Hill: the "Episode" title is kept (useful in the hover bubble), with no kind', () => {
    const out = classifyChapters([ch(0, 86.003, 'Episode'), ch(86.003, 176.009, 'Intro'), ch(176.009, 1335, 'Episode'), ch(1335, 1424.924, 'Credits')], 1424.924);
    expect(out.map((c) => [c.title, c.kind])).toEqual([['Episode', null], ['Intro', 'intro'], ['Episode', null], ['Credits', 'credits']]);
  });

  it('a file without chapters (Harbor) gives an empty list', () => {
    expect(classifyChapters([], 1472)).toEqual([]);
    expect(classifyChapters(undefined, 1472)).toEqual([]);
    expect(classifyChapters(null, 1472)).toEqual([]);
  });
});

describe('classifyChapters: titles', () => {
  it.each(['Opening', 'OP', 'OP1', 'Ouverture', "Générique d'ouverture", 'intro'])('%s is an intro', (title) => {
    expect(classifyChapters([ch(10, 100, title)], 1000)[0].kind).toBe('intro');
  });
  it.each(['Ending', 'ED', 'ED2', 'Outro', 'Générique de fin', 'Credits', 'Crédits'])('%s is an end-credits title', (title) => {
    expect(classifyChapters([ch(900, 990, title)], 1000)[0].kind).toBe('credits');
  });
  it('does not mistake a title that merely contains this word', () => {
    expect(classifyChapters([ch(0, 100, 'Intro to the plot')], 1000)[0].kind).toBeNull();
    expect(classifyChapters([ch(0, 100, 'Opening scene')], 1000)[0].kind).toBeNull();
  });
  it('cleans and bounds a title coming from the release', () => {
    const out = classifyChapters([ch(0, 10, `  Titre\u0007 avec controle ${'x'.repeat(200)}  `)], 100);
    expect(out[0].title).not.toMatch(/[\u0000-\u001f]/);
    expect(out[0].title.length).toBeLessThanOrEqual(60);
  });
  it('an empty or missing title gives a null title', () => {
    expect(classifyChapters([ch(0, 10, ''), ch(10, 20, '   '), ch(20, 30)], 100).map((c) => c.title)).toEqual([null, null, null]);
  });
});

describe('classifyChapters: invalid data', () => {
  it('ignores a chapter without a positive duration or with unreadable numbers', () => {
    const out = classifyChapters([ch(10, 10, 'A'), ch(20, 5, 'B'), ch('x', 30, 'C'), ch(-5, 10, 'D'), ch(30, 40, 'Valide')], 100);
    expect(out.map((c) => c.title)).toEqual(['Valide']);
  });
  it('bounds the end to the media\'s duration and drops what goes entirely beyond it', () => {
    const out = classifyChapters([ch(90, 200, 'Fin'), ch(150, 160, 'After the end')], 100);
    expect(out).toEqual([{ start: 90, end: 100, title: 'Fin', kind: null }]);
  });
  it('sorts by start', () => {
    const out = classifyChapters([ch(50, 60, 'B'), ch(0, 10, 'A')], 100);
    expect(out.map((c) => c.title)).toEqual(['A', 'B']);
  });
});
