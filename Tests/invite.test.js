import { describe, it, expect } from 'vitest';
import { inviteTitle, inviteMessage, episodeLabel } from '../client/js/invite.js';

// Fields the console receives for each file (server/library/episodeName.js).
const ep = (series, season, episode, extra = {}) => ({
  series,
  seriesKey: series ? series.toLowerCase() : null,
  season,
  episode,
  fileName: `${series} S0${season}E0${episode} MULTi 1080p.mkv`,
  ...extra,
});

describe('episodeLabel', () => {
  it('builds season and episode, or the episode alone', () => {
    expect(episodeLabel({ season: 1, episode: 4 })).toBe('S01E04');
    expect(episodeLabel({ season: null, episode: 12 })).toBe('E12');
    expect(episodeLabel({ season: 2, episode: 1100 })).toBe('S02E1100');
  });
  it('gives an empty string without an episode number', () => {
    expect(episodeLabel({ season: 1, episode: null })).toBe('');
    expect(episodeLabel()).toBe('');
  });
});

describe('inviteTitle', () => {
  it('one episode: series and number, without the release name', () => {
    expect(inviteTitle([ep('Moonfall', 1, 7)])).toBe('Moonfall S01E07');
  });

  it('an episode without a season (absolute numbering of releases)', () => {
    expect(inviteTitle([ep('Silver Ace', null, 1100, { fileName: 'Silver Ace - 1100.mkv' })])).toBe('Silver Ace E1100');
  });

  it('several consecutive episodes: from one to the other', () => {
    expect(inviteTitle([ep('Moonfall', 1, 6), ep('Moonfall', 1, 7), ep('Moonfall', 1, 8), ep('Moonfall', 1, 9)]))
      .toBe('Moonfall (S01E06 to S01E09)');
    expect(inviteTitle([ep('Moonfall', 1, 6), ep('Moonfall', 1, 7)])).toBe('Moonfall (S01E06 to S01E07)');
  });

  it('episodes that are not consecutive, or that change season: the count and the first', () => {
    expect(inviteTitle([ep('Moonfall', 1, 6), ep('Moonfall', 1, 8), ep('Moonfall', 1, 9)]))
      .toBe('Moonfall (3 episodes, starting at S01E06)');
    expect(inviteTitle([ep('Moonfall', 1, 12), ep('Moonfall', 2, 1)]))
      .toBe('Moonfall (2 episodes, starting at S01E12)');
  });

  it('different series: the first one and the number of others', () => {
    expect(inviteTitle([ep('Moonfall', 1, 7), ep('Harbor', 1, 1)])).toBe('Moonfall S01E07 and 1 other');
    expect(inviteTitle([ep('Moonfall', 1, 7), ep('Harbor', 1, 1), ep('Lantern Hill', 1, 9)])).toBe('Moonfall S01E07 and 2 others');
  });

  it('a name the console could not read: the file name, without extension or folder', () => {
    const unknown = { series: null, seriesKey: null, season: null, episode: null, fileName: 'Films/Mon Film 2020 1080p.mkv' };
    expect(inviteTitle([unknown])).toBe('Mon Film 2020 1080p');
    expect(inviteTitle([{ ...unknown, manifest: { title: 'Manifest title' } }])).toBe('Manifest title');
  });

  it('a single line, with no line break or double spaces', () => {
    expect(inviteTitle([ep('Mon\n  Anime', 1, 3)])).toBe('Mon Anime S01E03');
  });

  it('empty or invalid list: empty string, without crashing', () => {
    expect(inviteTitle([])).toBe('');
    expect(inviteTitle()).toBe('');
    expect(inviteTitle([null, undefined])).toBe('');
  });
});

describe('inviteMessage', () => {
  const url = 'https://sofacrew.example.com/room/abc123?token=def456';

  it('follows the requested sentence exactly', () => {
    expect(inviteMessage([ep('Moonfall', 1, 7)], url))
      .toBe(`Come watch Moonfall S01E07 with me on Sofacrew: ${url}`);
  });

  it('several episodes', () => {
    expect(inviteMessage([ep('Moonfall', 1, 6), ep('Moonfall', 1, 7), ep('Moonfall', 1, 8)], url))
      .toBe(`Come watch Moonfall (S01E06 to S01E08) with me on Sofacrew: ${url}`);
  });

  it('without a known file, still a correct sentence', () => {
    expect(inviteMessage([], url)).toBe(`Come watch something with me on Sofacrew: ${url}`);
  });

  it('the link is taken as it is, token included', () => {
    expect(inviteMessage([ep('Moonfall', 1, 7)], url).endsWith(url)).toBe(true);
  });
});
