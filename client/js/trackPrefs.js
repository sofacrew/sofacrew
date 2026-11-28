// Audio and subtitle track choices remembered for each viewer: we remember the
// LANGUAGE (and the track name), not a number, because the track order can change
// from one episode to the next. Personal setting, never broadcast to the room. Pure
// logic; the storage is injected (localStorage).

export const PREFS_KEY = 'sofacrew:tracks';

export function loadPrefs(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(PREFS_KEY) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {}; // storage unavailable or content unreadable: no preference
  }
}

export function savePrefs(storage, patch) {
  try {
    storage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(storage), ...patch }));
  } catch { /* storage unavailable: the choice only holds for this session */ }
}

const norm = (s) => String(s ?? '').trim().toLowerCase();

// tracks: hls.js audio tracks [{ id, lang, name }]; pref: { lang, name }.
// Returns the track to enable, or null (the default track is then kept).
export function pickAudioTrack(tracks, pref) {
  if (!pref?.lang || !Array.isArray(tracks)) return null;
  const sameLang = tracks.filter((t) => norm(t.lang) === norm(pref.lang));
  return sameLang.find((t) => norm(t.name) === norm(pref.name)) || sameLang[0] || null;
}

// tracks: subtitles from the manifest [{ language, title, forced }];
// pref: { none: true } or { language, title }.
// Returns { none: true }, the track to enable, or null (default track).
// Apart from an explicit "None" choice, we prefer a non-forced track of the same
// language: "English [Signs]" (forced) is not a substitute for "English".
export function pickSubtitleTrack(tracks, pref) {
  if (!pref) return null;
  if (pref.none) return { none: true };
  if (!pref.language || !Array.isArray(tracks)) return null;
  const sameLang = tracks.filter((t) => norm(t.language) === norm(pref.language));
  return sameLang.find((t) => norm(t.title) === norm(pref.title))
    || sameLang.find((t) => !t.forced)
    || sameLang[0]
    || null;
}
