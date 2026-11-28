// Invitation message copied to the clipboard when the host creates a room:
// "Come watch with me Moonfall S01E07 on Sofacrew: <link>".
// Pure logic (the console supplies the files already grouped by series, and the link).
import { t } from './i18n.js';

// Short label for an episode: "S01E04", "E12", or "" if the number is unknown.
export function episodeLabel({ season, episode } = {}) {
  if (episode == null) return '';
  const s = season != null ? `S${String(season).padStart(2, '0')}` : '';
  return `${s}E${String(episode).padStart(2, '0')}`;
}

const oneLine = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();
const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();
const stripExtension = (name) => name.replace(/\.[^.]+$/, '');

// "Moonfall S01E07"; a name the console could not read (unknown series) stays as
// it is, without extension: a release name is better than nothing.
function fileTitle(file) {
  if (file.series) {
    const label = episodeLabel(file);
    return oneLine(label ? `${file.series} ${label}` : file.series);
  }
  return oneLine(file.manifest?.title || stripExtension(baseName(file.fileName)));
}

const follows = (previous, next) => previous.episode != null && next.episode != null
  && previous.season === next.season && next.episode === previous.episode + 1;

// files: the room's files in playing order, with the console's fields (series,
// seriesKey, season, episode, fileName, manifest).
export function inviteTitle(files) {
  const list = (Array.isArray(files) ? files : []).filter(Boolean);
  if (list.length === 0) return '';
  if (list.length === 1) return fileTitle(list[0]);

  const first = list[0];
  const sameSeries = first.seriesKey && list.every((f) => f.seriesKey === first.seriesKey);
  if (!sameSeries) {
    const others = list.length - 1;
    return t('invite.andOthers', { title: fileTitle(first), count: others });
  }
  const start = episodeLabel(first);
  const end = episodeLabel(list[list.length - 1]);
  const consecutive = list.every((f, i) => i === 0 || follows(list[i - 1], f));
  if (consecutive && start && end) return oneLine(t('invite.range', { series: first.series, start, end }));
  return oneLine(t(start ? 'invite.countFrom' : 'invite.count', { series: first.series, count: list.length, start }));
}

export function inviteMessage(files, url) {
  const title = inviteTitle(files);
  return t(title ? 'invite.message' : 'invite.messageNoTitle', { title, url });
}
