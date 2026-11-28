// Title shown at the top of the player page: the series and the episode first
// ("Silver Ace S04E19"), the rest of the release name small underneath. Pure
// logic; the series and the number come from the server (parseEpisodeName).
import { episodeLabel } from './invite.js';

// The release name after the episode number, without the leading dots and dashes:
// "SUBFRENCH 1080p CR WEB-DL AAC2.0 x264-GROUP".
const AFTER_EPISODE = /\bS\d{1,2}[\s._-]*E\d{1,4}\b|\b\d{1,2}x\d{2,3}\b|\s-\s\d{1,4}(?:v\d)?(?=\s|\(|\[|$)|\b(?:EP|E|Episode)[\s._-]?\d{1,4}\b/i;

export function releaseOf(title) {
  const text = String(title ?? '');
  const match = AFTER_EPISODE.exec(text);
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length).replace(/^[\s._-]+/, '');
  // Dots are only separators in a name written without spaces
  // ("Show.S02E03.1080p.WEB-DL"); with spaces, "AAC2.0" must stay as it is.
  return (/\s/.test(rest) ? rest : rest.replace(/[._]+/g, ' ')).replace(/\s+/g, ' ').trim();
}

// item: { title, series, season, episode }. Without a recognised series, the raw
// name stays the main line (nothing is lost or invented).
export function titleParts(item) {
  const title = String(item?.title ?? '');
  if (!item?.series) return { main: title, code: '', release: '' };
  return { main: String(item.series), code: episodeLabel(item), release: releaseOf(title) };
}

// Browser tab title.
export function documentTitle(item) {
  const { main, code } = titleParts(item);
  return code ? `Sofacrew · ${main} ${code}` : `Sofacrew · ${main}`;
}
