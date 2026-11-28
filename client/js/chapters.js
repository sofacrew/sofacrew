// Player-side chapters (see server/transcode/chapters.js for where they come
// from). Pure logic.
import { t as translate } from './i18n.js';

// The chapter that contains instant t (start included, end excluded), or null.
export function chapterAt(chapters, t) {
  if (!Array.isArray(chapters) || !Number.isFinite(t)) return null;
  return chapters.find((c) => t >= c.start && t < c.end) || null;
}

// The last 2 seconds of a chapter no longer offer a skip: we are already there.
const SKIP_TAIL_SECONDS = 2;

// Skip button to show at instant t, or null:
//  - during the intro: { label: "Skip intro", target };
//  - during the end credits, when the room has a next episode:
//    { label: 'Next episode', next: true }.
export function activeSkip(chapters, t, { hasNext = false } = {}) {
  const chapter = chapterAt(chapters, t);
  if (!chapter) return null;
  if (chapter.kind === 'intro' && t < chapter.end - SKIP_TAIL_SECONDS) {
    return { label: translate('player.skipIntro'), target: chapter.end };
  }
  if (chapter.kind === 'credits' && hasNext) return { label: translate('player.nextEpisode'), next: true };
  return null;
}

// Marks to draw on the timeline: the start of each chapter except the very first,
// as a fraction of the duration (0..1).
export function chapterMarks(chapters, duration) {
  if (!Array.isArray(chapters) || !(duration > 0)) return [];
  return chapters
    .map((c) => c.start)
    .filter((s) => s > 0 && s < duration)
    .map((s) => s / duration);
}
