// Chapters of a video file (tags written by the releases: "Intro", "Credits"...). Pure
// logic: the probing itself is in ffmpegWrapper.js. Observed on real files: some have an
// Intro chapter (and sometimes Credits), others none (the "Skip intro" button is then
// simply absent).

// "Chapter 1", "Chapitre 2": generic titles with no information.
const GENERIC_TITLE = /^\s*(chapter|chapitre|ch\.?)\s*\d+\s*$/i;
const INTRO_TITLE = /^\s*(intro|introduction|opening|op\d*|ouverture|g[eé]n[eé]rique d'ouverture)\s*$/i;
const CREDITS_TITLE = /^\s*(credits?|cr[eé]dits?|ending|ed\d*|outro|g[eé]n[eé]rique( de fin)?)\s*$/i;

const MAX_TITLE_LENGTH = 60;
const round3 = (n) => Math.round(n * 1000) / 1000;

// rawChapters: ffprobe's "chapters" array ({ start_time, end_time, tags: { title } }).
// Returns a sorted [{ start, end, title, kind }], or []: kind is 'intro', 'credits' or
// null; title is null for a generic or missing title.
export function classifyChapters(rawChapters, durationSeconds) {
  const chapters = [];
  for (const raw of Array.isArray(rawChapters) ? rawChapters : []) {
    const start = Number(raw?.start_time);
    const end = Number(raw?.end_time);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;

    // The title comes from the source file, so from any release: bounded and cleaned (the
    // client displays it as plain text, never as HTML).
    const rawTitle = String(raw.tags?.title ?? raw.tags?.TITLE ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, MAX_TITLE_LENGTH);
    const title = rawTitle && !GENERIC_TITLE.test(rawTitle) ? rawTitle : null;
    let kind = null;
    if (title && INTRO_TITLE.test(title)) kind = 'intro';
    else if (title && CREDITS_TITLE.test(title)) kind = 'credits';

    const cappedEnd = durationSeconds > 0 ? Math.min(end, durationSeconds) : end;
    if (cappedEnd <= start) continue;
    chapters.push({ start: round3(start), end: round3(cappedEnd), title, kind });
  }
  return chapters.sort((a, b) => a.start - b.start);
}
