import { describe, it, expect } from 'vitest';
import { titleParts, releaseOf, documentTitle } from '../client/js/episodeTitle.js';

describe('releaseOf: the release name after the episode number', () => {
  it('S01E07 format', () => {
    expect(releaseOf('Silver Ace S04E19 SUBFRENCH 1080p CR WEB-DL AAC2.0 x264-GROUP'))
      .toBe('SUBFRENCH 1080p CR WEB-DL AAC2.0 x264-GROUP');
    expect(releaseOf('Moonfall S01E07 MULTi AD 1080p CR WEB-DL AAC2.0 x264-GROUP'))
      .toBe('MULTi AD 1080p CR WEB-DL AAC2.0 x264-GROUP');
  });

  it('1x05 format, absolute numbering and EP05', () => {
    expect(releaseOf('Harbor 1x05 1080p')).toBe('1080p');
    expect(releaseOf('[GroupName] One Piece - 1100 (1080p) [ABC]')).toBe('(1080p) [ABC]');
    expect(releaseOf('Show EP07 720p')).toBe('720p');
  });

  it('leading dots and dashes removed', () => {
    expect(releaseOf('Show.S02E03.1080p.WEB-DL')).toBe('1080p WEB-DL');
  });

  it('without a recognised number: nothing', () => {
    expect(releaseOf('A film with no number 2020')).toBe('');
    expect(releaseOf('')).toBe('');
    expect(releaseOf(undefined)).toBe('');
  });
});

describe('titleParts', () => {
  it('series, episode and release separated', () => {
    expect(titleParts({ title: 'Silver Ace S04E19 SUBFRENCH 1080p', series: 'Silver Ace', season: 4, episode: 19 }))
      .toEqual({ main: 'Silver Ace', code: 'S04E19', release: 'SUBFRENCH 1080p' });
  });

  it('unrecognised series: the raw name stays the main line', () => {
    expect(titleParts({ title: 'Mon Film 2020 1080p', series: null })).toEqual({ main: 'Mon Film 2020 1080p', code: '', release: '' });
    expect(titleParts({ title: 'X' })).toEqual({ main: 'X', code: '', release: '' });
  });

  it('missing or empty item: no crash', () => {
    expect(titleParts(undefined)).toEqual({ main: '', code: '', release: '' });
    expect(titleParts({})).toEqual({ main: '', code: '', release: '' });
  });
});

describe('documentTitle', () => {
  it('tab title', () => {
    expect(documentTitle({ title: 'A S01E02 x', series: 'A', season: 1, episode: 2 })).toBe('Sofacrew · A S01E02');
    expect(documentTitle({ title: 'Film', series: null })).toBe('Sofacrew · Film');
  });
});
