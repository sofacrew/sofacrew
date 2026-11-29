// Reading the name of a release file to extract the series, the season and the
// episode number. Pure logic: used to arrange the console by series and to order the
// episodes (and then to chain those of a room). Checked on real file names and on the
// common release forms; any unrecognised name gives a null series (the file goes into
// "Other files", never lost).

const MAX_NAME_LENGTH = 300; // a file name is <= 255; beyond that, we do not try anything

const clean = (s) => s.replace(/[._]+/g, ' ').replace(/\s*[-–]\s*$/, '').replace(/\s+/g, ' ').trim();

// Grouping key: two releases write the same series with different capitals, accents or
// punctuation ("MOONFALL", "Moonfall").
export function normalizeSeriesKey(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const NONE = { series: null, seriesKey: null, season: null, episode: null };

export function parseEpisodeName(fileName) {
  const base = String(fileName ?? '').replace(/\.[^.]+$/, '');
  if (!base || base.length > MAX_NAME_LENGTH) return { ...NONE };
  const noGroup = base.replace(/^\s*(\[[^\]]*\]\s*)+/, ''); // "[GroupName]" at the start

  const found = (series, season, episode) => {
    const name = clean(series);
    const key = normalizeSeriesKey(name);
    return key ? { series: name, seriesKey: key, season, episode } : { ...NONE };
  };

  // S01E03, s1e3 (up to 4 episode digits: Silver Ace S01E1100)
  let m = /^(.*?)[\s._-]*\bS(\d{1,2})[\s._-]*E(\d{1,4})\b/i.exec(noGroup);
  if (m && clean(m[1])) return found(m[1], Number(m[2]), Number(m[3]));

  // 1x05
  m = /^(.*?)[\s._-]*\b(\d{1,2})x(\d{2,3})\b/i.exec(noGroup);
  if (m && clean(m[1])) return found(m[1], Number(m[2]), Number(m[3]));

  // "Title - 05", "Title - 12v2", "Title - 105 (1080p)": absolute numbering of releases
  m = /^(.+?)\s+-\s+(\d{1,4})(?:v\d)?(?=\s|\(|\[|$)/.exec(noGroup);
  if (m) return found(m[1], null, Number(m[2]));

  // "Title EP05", "Title Episode 5"
  m = /^(.+?)[\s._-]+(?:EP|E|Episode)[\s._-]?(\d{1,4})\b/i.exec(noGroup);
  if (m) return found(m[1], null, Number(m[2]));

  return { ...NONE };
}

// Short label of an episode: "S01E04", "E12", or "" if the number is unknown.
export function episodeLabel({ season, episode } = {}) {
  if (episode == null) return '';
  const s = season != null ? `S${String(season).padStart(2, '0')}` : '';
  return `${s}E${String(episode).padStart(2, '0')}`;
}

// Playing order: season then episode; without a number, natural alphabetical order of
// the file name.
export function compareEpisodes(a, b) {
  const sa = a.season ?? 0;
  const sb = b.season ?? 0;
  if (sa !== sb) return sa - sb;
  if (a.episode != null && b.episode != null && a.episode !== b.episode) return a.episode - b.episode;
  return String(a.fileName ?? '').localeCompare(String(b.fileName ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}
