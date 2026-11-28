import { ratioFromPointer, timeAtRatio, bubbleLeft, thumbnailTile, thumbnailScale } from './scrubMath.js';
import { shouldCorrectDrift } from './syncDrift.js';
import { createRemoteSeekTracker } from './remoteSeek.js';
import { createRecoveryPlanner } from './recovery.js';
import { loadPrefs, savePrefs, pickAudioTrack, pickSubtitleTrack } from './trackPrefs.js';
import { chapterAt, activeSkip, chapterMarks } from './chapters.js';
import { formatTime, formatClock } from './format.js';
import { describeEventParts } from './roomLog.js';
import { resolveShortcut } from './shortcuts.js';
import { ringOf, defaultColorId } from './profile.js';
import { createAvatar } from './avatars.js';
import { createProfileUi } from './profileUi.js';
import { AVATAR_STORAGE_KEY, checkSourceFile, processImageFile, isStoredAvatar, dataUrlToBlob } from './avatarImage.js';
import { loadViewerKey } from './viewerKey.js';
import { titleParts, documentTitle } from './episodeTitle.js';
import { initI18n, t, tServer, getLocale } from './i18n.js';

// Access to the browser storage: it may be unavailable (private browsing, blocked
// data). Everything then works without it, simply with no memory.
const storage = (() => {
  try { return window.localStorage; } catch { return { getItem: () => null, setItem: () => {} }; }
})();
initI18n({ storage }); // language first: everything below may need t()
// Track choices are read again on each use (`loadPrefs(storage)`), never once and
// for all at load time: the room changes episode within the same page, and a
// snapshot taken at load would make the next episode forget what the viewer just
// chose (audio language, subtitles, "None").

const $ = (id) => document.getElementById(id);

const video = $('video');
const screen = $('screen');
const titleEl = $('title');
const errorBox = $('error');
const statusDot = $('status-dot');
const statusLabel = $('status-label');
const viewersPill = $('viewers');
const viewersCount = $('viewers-count');
const settingsBtn = $('settings-btn');
const settings = $('settings');
const audioOptions = $('audio-options');
const subtitleOptions = $('subtitle-options');
const centerPlay = $('center-play');

const pathParts = location.pathname.split('/').filter(Boolean);
const roomId = pathParts[pathParts.length - 1];
const token = new URLSearchParams(location.search).get('token');

// Key of THIS browser: a locked room recognises those who were already in it, and a
// kicked browser is turned away (see viewerKey.js). It accompanies every request of
// the page: as a `vk` parameter when a tag or a worker cannot sign with a header.
const viewerKey = loadViewerKey(storage);
const authQuery = () => `token=${encodeURIComponent(token)}&vk=${viewerKey}`;

const mediaUrl = (mediaId, rel) => `/media/${mediaId}/${rel}?${authQuery()}`;

function showError(message) {
  errorBox.hidden = false;
  errorBox.textContent = message;
}

function languageLabel(code) {
  if (!code || code === 'und') return null;
  try {
    const label = new Intl.DisplayNames([getLocale()], { type: 'language' }).of(code);
    return label ? label.charAt(0).toUpperCase() + label.slice(1) : null;
  } catch {
    return code.toUpperCase();
  }
}

/* ------------------------------------------------------- tracks and rendering */

let hls = null;
let jassub = null;
let fontUrls = [];

function optionButton({ label, selected, onSelect }) {
  const btn = document.createElement('button');
  btn.className = `opt${selected ? ' selected' : ''}`;
  btn.innerHTML = `<svg class="check" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg><span class="label"></span>`;
  btn.querySelector('.label').textContent = label;
  btn.addEventListener('click', () => onSelect(btn));
  return btn;
}

function selectOnly(container, chosen) {
  container.querySelectorAll('.opt').forEach((o) => o.classList.toggle('selected', o === chosen));
}

function setupHls(masterUrl) {
  if (window.Hls && window.Hls.isSupported()) {
    hls = new Hls({
      xhrSetup: (xhr) => {
        xhr.setRequestHeader('x-room-token', token);
        xhr.setRequestHeader('x-viewer-key', viewerKey);
      },
    });
    hls.loadSource(masterUrl);
    hls.attachMedia(video);
    let audioPrefApplied = false;
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
      // The language chosen in a previous session is reapplied only once per media, then
      // the viewer stays in control of their choice.
      if (!audioPrefApplied) {
        audioPrefApplied = true;
        const wanted = pickAudioTrack(hls.audioTracks, loadPrefs(storage).audio);
        if (wanted && wanted.id !== hls.audioTrack) hls.audioTrack = wanted.id;
      }
      renderAudioOptions();
    });
    hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => renderAudioOptions());
    hls.on(Hls.Events.ERROR, (_event, data) => handleHlsError(data));
    return;
  }
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = masterUrl; // Safari plays HLS natively, without hls.js
    video.addEventListener('loadedmetadata', renderNativeAudioOptions, { once: true });
    return;
  }
  showError(t('player.hlsUnsupported'));
}

// Safari path (video.audioTracks, exposed by the native engine, not by hls.js which
// is not used on this path). A standard API but little implemented elsewhere: that
// is why we only get here through canPlayType('application/vnd.apple.mpegurl')
// above, a feature detection, never a reading of the user-agent (fragile: Chrome
// on iOS still runs on the WebKit engine and behaves like Safari).
function renderNativeAudioOptions() {
  const tracks = video.audioTracks;
  if (!tracks || tracks.length <= 1) {
    audioOptions.innerHTML = `<div class="opt" style="opacity:.6">${t('player.singleTrack')}</div>`;
    return;
  }
  audioOptions.innerHTML = '';
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    const btn = optionButton({
      label: languageLabel(track.language) || track.label || t('player.trackN', { n: i + 1 }),
      selected: track.enabled,
      onSelect: (el) => {
        for (let j = 0; j < tracks.length; j += 1) tracks[j].enabled = (j === i);
        selectOnly(audioOptions, el);
      },
    });
    audioOptions.append(btn);
  }
}

// Fatal hls.js error: without recovery, the player stayed frozen without a word.
// The retry budget is in recovery.js; beyond it, a clear message.
let recovery = createRecoveryPlanner();

function handleHlsError(data) {
  if (!data.fatal) return;
  const type = data.type === Hls.ErrorTypes.NETWORK_ERROR ? 'network'
    : data.type === Hls.ErrorTypes.MEDIA_ERROR ? 'media' : 'other';
  const plan = recovery.next(type);
  console.warn(`[playback] fatal error ${data.details} (${type}): ${plan.action}`);
  if (plan.action === 'restart-load') {
    setBufferingNote(t('player.reconnecting'));
    setTimeout(() => hls.startLoad(), plan.delayMs);
  } else if (plan.action === 'recover-media') {
    hls.recoverMediaError();
  } else if (plan.action === 'swap-codec-and-recover') {
    hls.swapAudioCodec();
    hls.recoverMediaError();
  } else {
    hls.destroy();
    showError(t('player.playbackStopped'));
  }
}

function renderAudioOptions() {
  audioOptions.innerHTML = '';
  hls.audioTracks.forEach((track) => {
    const btn = optionButton({
      label: languageLabel(track.lang) || track.name || t('player.trackN', { n: track.id }),
      selected: track.id === hls.audioTrack,
      onSelect: (el) => {
        hls.audioTrack = track.id;
        selectOnly(audioOptions, el);
        savePrefs(storage, { audio: { lang: track.lang, name: track.name } });
      },
    });
    audioOptions.append(btn);
  });
}

function jassubOptions(subUrl) {
  return {
    video,
    subUrl,
    fonts: fontUrls,
    workerUrl: '/vendor/jassub/jassub-worker.js',
    wasmUrl: '/vendor/jassub/jassub-worker.wasm',
    legacyWasmUrl: '/vendor/jassub/jassub-worker.wasm.js',
    modernWasmUrl: '/vendor/jassub/jassub-worker-modern.wasm',
  };
}

// Subtitle state, read again by the C shortcut (turn on / off).
let subtitleTracks = [];            // tracks of the current media
let subtitleButtons = new Map();    // track -> popover button
let subtitleNoneButton = null;      // "None" button
let currentSubtitleTrack = null;    // track displayed, null = none
// Last track chosen: C puts it back when turning subtitles on again, including on
// the next episode (we remember the language and the title, not the track object,
// which changes).
let lastSubtitlePref = (() => {
  const saved = loadPrefs(storage).subtitles;
  return saved && !saved.none ? saved : null;
})();

const subtitleLabel = (track) => track.title || languageLabel(track.language) || track.language;

function setupSubtitles(mediaId, tracks, fonts) {
  fontUrls = fonts.map((f) => mediaUrl(mediaId, f));
  subtitleOptions.innerHTML = '';
  subtitleTracks = tracks;
  subtitleButtons = new Map();
  currentSubtitleTrack = null;

  const none = optionButton({
    label: t('player.none'),
    selected: false,
    onSelect: (el) => {
      jassub?.freeTrack();
      currentSubtitleTrack = null;
      selectOnly(subtitleOptions, el);
      savePrefs(storage, { subtitles: { none: true } });
    },
  });
  subtitleNoneButton = none;
  subtitleOptions.append(none);

  // Choice from a previous session first ("None" included), otherwise the file's
  // default track as before.
  const remembered = pickSubtitleTrack(tracks, loadPrefs(storage).subtitles);
  const defaultTrack = remembered?.none ? null : (remembered || tracks.find((t) => t.default) || null);

  for (const track of tracks) {
    const btn = optionButton({
      label: subtitleLabel(track),
      selected: track === defaultTrack,
      onSelect: (el) => {
        const url = mediaUrl(mediaId, track.file);
        if (jassub) jassub.setTrackByUrl(url);
        else jassub = new JASSUB(jassubOptions(url));
        currentSubtitleTrack = track;
        lastSubtitlePref = { language: track.language, title: track.title };
        selectOnly(subtitleOptions, el);
        savePrefs(storage, { subtitles: { language: track.language, title: track.title } });
      },
    });
    subtitleButtons.set(track, btn);
    subtitleOptions.append(btn);
  }

  if (defaultTrack) {
    currentSubtitleTrack = defaultTrack;
    jassub = new JASSUB(jassubOptions(mediaUrl(mediaId, defaultTrack.file)));
  } else selectOnly(subtitleOptions, none);
}

// C shortcut: turns the subtitles off, or puts back the last chosen track
// (otherwise the first non-forced one: "Signs" alone is not a translation).
// Returns the text to display.
function toggleSubtitles() {
  if (subtitleTracks.length === 0) return t('player.noSubtitles');
  if (currentSubtitleTrack) {
    subtitleNoneButton.click();
    return t('player.subtitlesOff');
  }
  const track = (lastSubtitlePref && pickSubtitleTrack(subtitleTracks, lastSubtitlePref))
    || subtitleTracks.find((t) => !t.forced && t.default)
    || subtitleTracks.find((t) => !t.forced)
    || subtitleTracks[0];
  subtitleButtons.get(track).click();
  return t('player.subtitlesOn', { label: subtitleLabel(track) });
}

/* ------------------------------------------------------------- controls */

const iconPlay = $('icon-play');
const iconPause = $('icon-pause');
const scrub = $('scrub');
const scrubFill = $('scrub-fill');
const scrubBuffer = $('scrub-buffer');
const scrubKnob = $('scrub-knob');

// `hidden` is a property of HTMLElement: an inline <svg> is an SVGElement, so
// `svg.hidden = true` does nothing at all. Go through the attribute, which exists
// on any Element.
function setHidden(element, isHidden) {
  element.toggleAttribute('hidden', isHidden);
}

/* ---------------------------------------------------- framing and size */
// The player frame takes the real ratio of the source: that is what removes the
// black bars outside fullscreen. Until the metadata is there, the CSS holds a
// default 16:9.
const stage = $('stage');

function applyVideoAspect() {
  if (!video.videoWidth || !video.videoHeight) return;
  stage.style.setProperty('--ar', (video.videoWidth / video.videoHeight).toFixed(5));
}

video.addEventListener('loadedmetadata', applyVideoAspect);
video.addEventListener('resize', applyVideoAspect);

// Player size: a personal setting for each viewer, like the choice of audio track
// or subtitles. Nothing is broadcast to the room.
const SIZE_MODES = ['cozy', 'large', 'fill'];
const SIZE_STORAGE_KEY = 'sofacrew:player-size';
const sizeBtn = $('size');
const sizeIcons = { cozy: $('icon-size-cozy'), large: $('icon-size-large'), fill: $('icon-size-fill') };

function applySize(mode) {
  stage.dataset.size = mode;
  SIZE_MODES.forEach((m) => setHidden(sizeIcons[m], m !== mode));
  sizeBtn.title = t('player.sizeTitle', { size: t(`player.size.${mode}`) });
  try { localStorage.setItem(SIZE_STORAGE_KEY, mode); } catch { /* storage unavailable */ }
}

sizeBtn.addEventListener('click', () => {
  applySize(SIZE_MODES[(SIZE_MODES.indexOf(stage.dataset.size) + 1) % SIZE_MODES.length]);
});

let storedSize = null;
try { storedSize = localStorage.getItem(SIZE_STORAGE_KEY); } catch { /* storage unavailable */ }
applySize(SIZE_MODES.includes(storedSize) ? storedSize : 'large');

function syncPlayIcons() {
  setHidden(iconPlay, !video.paused);
  setHidden(iconPause, video.paused);
  setHidden(centerPlay, !video.paused || !video.duration);
}

function renderProgress() {
  const duration = video.duration || 0;
  const ratio = duration ? video.currentTime / duration : 0;
  scrubFill.style.width = `${ratio * 100}%`;
  scrubKnob.style.left = `${ratio * 100}%`;
  $('t-cur').textContent = formatTime(video.currentTime);
  $('t-dur').textContent = formatTime(duration);
  if (video.buffered.length && duration) {
    scrubBuffer.style.width = `${(video.buffered.end(video.buffered.length - 1) / duration) * 100}%`;
  }
  renderSkip();
}

// While dragging on the progress bar, nothing is broadcast to the room: otherwise
// every pixel travelled would send a seek and make everyone's playback jump. We send
// once, on release.
let scrubbing = false;

function seekFromPointer(event) {
  const ratio = ratioFromPointer(event.clientX, scrub.getBoundingClientRect());
  if (video.duration) video.currentTime = timeAtRatio(ratio, video.duration);
}

/* ------------------------------------------------------------- chapters */
// Chapters come from the file (see server/transcode/chapters.js): one mark per
// chapter start on the bar, their name in the hover bubble, and a "Skip intro"
// button during the Intro chapter. The jump is a seek like any other: it is shared
// with the whole room.
let chapters = [];
const chaptersLayer = $('scrub-chapters');
const skipBtn = $('skip-btn');
let skipTarget = null;

function renderChapterMarks() {
  chaptersLayer.replaceChildren(...chapterMarks(chapters, video.duration).map((ratio) => {
    const mark = document.createElement('i');
    mark.style.left = `${ratio * 100}%`;
    return mark;
  }));
}

function setupChapters(list) {
  chapters = Array.isArray(list) ? list : [];
  renderChapterMarks();
}

// Action of the skip button currently shown: skip the intro, or (during the end
// credits of a room that has a next episode) go to the next one.
let skipAction = null;

function renderSkip() {
  const skip = activeSkip(chapters, video.currentTime, { hasNext: hasNextEpisode() });
  skipAction = skip;
  skipTarget = skip && !skip.next ? skip.target : null;
  if (skip) skipBtn.textContent = skip.label;
  setHidden(skipBtn, !skip);
}

// Reason for the next jump sent to the room (see sendAction): the log says
// "Sam skipped the intro" rather than "Sam jumped forward to 3:04".
let pendingSeekVia = null;

skipBtn.addEventListener('click', () => {
  if (skipAction?.next) {
    gotoEpisode(currentIndex + 1);
    setHidden(skipBtn, true);
    return;
  }
  if (skipTarget == null) return;
  pendingSeekVia = 'skip-intro';
  video.currentTime = skipTarget;
  setHidden(skipBtn, true);
});
video.addEventListener('durationchange', renderChapterMarks);

/* ----------------------------------------------------------- loading */
// Loading badge: without it, it is impossible to tell a frozen video from one that
// is loading. A short delay avoids flashing the badge for a load of a few tens of
// milliseconds.
const bufferingEl = $('buffering');
const bufferingNote = $('buffering-note');
let metadataLoaded = false;
let bufferingTimer = null;

function isBuffering() {
  if (video.ended || !errorBox.hidden) return false;
  return !metadataLoaded || video.seeking || (!video.paused && video.readyState < 3);
}

function updateBuffering() {
  clearTimeout(bufferingTimer);
  if (!isBuffering()) {
    setHidden(bufferingEl, true);
    bufferingNote.textContent = '';
    return;
  }
  bufferingTimer = setTimeout(() => setHidden(bufferingEl, !isBuffering()), metadataLoaded ? 350 : 0);
}

function setBufferingNote(text) {
  bufferingNote.textContent = text || '';
  updateBuffering();
}

['waiting', 'stalled', 'seeking', 'seeked', 'playing', 'canplay', 'pause', 'play', 'emptied', 'error']
  .forEach((evt) => video.addEventListener(evt, updateBuffering));
video.addEventListener('loadedmetadata', () => { metadataLoaded = true; updateBuffering(); });

/* ---------------------------------------- hover bubble (time + preview) */
// On hovering the bar: a line on the bar, and above it a bubble with the time
// pointed at and, if the media has thumbnail sheets, the image at that instant.
// Purely local to each viewer: nothing is broadcast to the room. On a touch screen
// there is no hover: the bubble follows the finger during a drag, then disappears
// on release.
const preview = $('scrub-preview');
const previewThumb = $('scrub-thumb');
const previewTime = $('scrub-time');
const scrubTick = $('scrub-tick');

let thumbs = null;          // `thumbnails` block of the manifest + the sheets' URLs
const sheetImages = [];     // one Image() per sheet, created on demand
let previewActive = false;
let lastPointerX = 0;

function setupThumbnails(mediaId, block) {
  const usable = block && block.interval > 0 && block.count > 0 && block.columns > 0
    && block.rows > 0 && block.tileWidth > 0 && block.tileHeight > 0
    && Array.isArray(block.sheets) && block.sheets.length > 0;
  thumbs = usable ? { ...block, urls: block.sheets.map((file) => mediaUrl(mediaId, file)) } : null;
}

// Loads a sheet on first request. When it arrives, the bubble is redrawn: the first
// hover shows the time alone while loading (a sheet weighs ~500 KB), the following
// ones the image.
function sheetImage(index) {
  if (!thumbs || index < 0 || index >= thumbs.urls.length) return null;
  if (!sheetImages[index]) {
    const img = new Image();
    img.addEventListener('load', () => { if (previewActive) renderPreview(lastPointerX); });
    img.src = thumbs.urls[index];
    sheetImages[index] = img;
  }
  return sheetImages[index];
}

function renderThumb(timeSeconds, trackWidth) {
  const tile = thumbs ? thumbnailTile(timeSeconds, thumbs) : null;
  const img = tile ? sheetImage(tile.sheet) : null;
  if (!img || !img.complete || img.naturalWidth === 0) {
    setHidden(previewThumb, true);
    return;
  }
  const scale = thumbnailScale(trackWidth, thumbs.tileWidth);
  const w = thumbs.tileWidth * scale;
  const h = thumbs.tileHeight * scale;
  Object.assign(previewThumb.style, {
    width: `${w}px`,
    height: `${h}px`,
    backgroundImage: `url("${thumbs.urls[tile.sheet]}")`,
    backgroundSize: `${w * thumbs.columns}px ${h * thumbs.rows}px`,
    backgroundPosition: `${-tile.column * w}px ${-tile.row * h}px`,
  });
  setHidden(previewThumb, false);
  sheetImage(tile.sheet + 1); // the next one ahead of time: we cross its boundary smoothly
}

function renderPreview(clientX) {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  lastPointerX = clientX;
  const rect = scrub.getBoundingClientRect();
  const ratio = ratioFromPointer(clientX, rect);
  const time = timeAtRatio(ratio, duration);

  const chapterTitle = chapterAt(chapters, time)?.title;
  previewTime.textContent = chapterTitle ? `${formatTime(time)} · ${chapterTitle}` : formatTime(time);
  renderThumb(time, rect.width);
  preview.hidden = false; // before measuring: a hidden bubble has no width
  preview.style.left = `${bubbleLeft(ratio * rect.width, preview.offsetWidth, rect.width)}px`;
  scrubTick.style.left = `${ratio * 100}%`;
  scrub.classList.add('previewing');
  previewActive = true;
}

function hidePreview() {
  previewActive = false;
  preview.hidden = true;
  scrub.classList.remove('previewing');
}

function pointerIsOverScrub(event) {
  const rect = scrub.getBoundingClientRect();
  return event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
}

scrub.addEventListener('pointerdown', (event) => {
  scrubbing = true;
  scrub.classList.add('dragging');
  scrub.setPointerCapture(event.pointerId);
  seekFromPointer(event);
  renderPreview(event.clientX);
});
scrub.addEventListener('pointermove', (event) => {
  if (scrubbing) seekFromPointer(event);
  if (scrubbing || event.pointerType === 'mouse') renderPreview(event.clientX);
});
// During a mouse drag, the pointer is captured: no "leave" until it is released,
// so the bubble keeps following even outside the bar.
scrub.addEventListener('pointerleave', () => { if (!scrubbing) hidePreview(); });
scrub.addEventListener('pointerup', (event) => {
  if (!scrubbing) return;
  scrubbing = false;
  scrub.classList.remove('dragging');
  scrub.releasePointerCapture(event.pointerId);
  if (event.pointerType !== 'mouse' || !pointerIsOverScrub(event)) hidePreview();
  sendAction('seek');
});
scrub.addEventListener('pointercancel', () => {
  scrubbing = false;
  scrub.classList.remove('dragging');
  hidePreview();
});

const togglePlay = () => (video.paused ? video.play().catch(() => {}) : video.pause());

$('play').addEventListener('click', togglePlay);
centerPlay.addEventListener('click', togglePlay);
$('back10').addEventListener('click', () => { video.currentTime = Math.max(0, video.currentTime - 10); });
$('fwd10').addEventListener('click', () => { video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10); });

$('vol').addEventListener('input', (event) => {
  video.volume = Number(event.target.value);
  video.muted = video.volume === 0;
});

function syncVolumeIcons() {
  const silent = video.muted || video.volume === 0;
  setHidden($('icon-vol'), silent);
  setHidden($('icon-muted'), !silent);
}

$('mute').addEventListener('click', () => {
  video.muted = !video.muted;
  // Raise the volume if unmuting while the slider was at zero, otherwise the button
  // seems to do nothing.
  if (!video.muted && video.volume === 0) {
    video.volume = 1;
    $('vol').value = '1';
  }
});

video.addEventListener('volumechange', () => {
  syncVolumeIcons();
  $('vol').value = String(video.muted ? 0 : video.volume);
});

$('fullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else screen.requestFullscreen?.().catch(() => {});
});

settingsBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  settings.hidden = !settings.hidden;
});

// Click on the picture = play/pause. Exception: if the tracks popover is open, the
// click only closes it, otherwise we would pause playback for the whole room just by
// closing a menu.
video.addEventListener('click', () => {
  if (!settings.hidden) {
    settings.hidden = true;
    return;
  }
  togglePlay();
});

document.addEventListener('click', (event) => {
  if (!settings.hidden && !settings.contains(event.target) && event.target !== video) {
    settings.hidden = true;
  }
});

video.addEventListener('timeupdate', renderProgress);
video.addEventListener('progress', renderProgress);
video.addEventListener('loadedmetadata', () => { renderProgress(); syncPlayIcons(); });
video.addEventListener('play', syncPlayIcons);
video.addEventListener('pause', syncPlayIcons);

// Automatic hiding of the controls during playback.
let idleTimer = null;
function wakeControls() {
  screen.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!video.paused && settings.hidden) screen.classList.add('idle');
  }, 2600);
}
['pointermove', 'pointerdown', 'keydown'].forEach((evt) => screen.addEventListener(evt, wakeControls));
video.addEventListener('pause', () => { screen.classList.remove('idle'); clearTimeout(idleTimer); });

/* ------------------------------------------------------------- shortcuts */
// Modelled on YouTube (table and keyboard pitfalls in shortcuts.js): Space/K
// play, arrows 5 s, J/L 10 s, up/down volume, M mute, F fullscreen, C subtitles,
// T size, N next episode, 0 to 9 jump in %. A small message in the centre of the
// picture confirms the action (the volume especially: the slider is hidden during
// playback).

const hudEl = $('hud');
let hudTimer = null;
function showHud(text) {
  hudEl.textContent = text;
  hudEl.classList.add('show');
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => hudEl.classList.remove('show'), 900);
}

function seekTo(seconds, label) {
  const duration = Number.isFinite(video.duration) ? video.duration : Infinity;
  video.currentTime = Math.min(duration, Math.max(0, seconds));
  showHud(label);
}

function changeVolume(delta) {
  if (delta > 0) video.muted = false; // raising the volume turns the sound back on
  const next = Math.min(1, Math.max(0, Math.round((video.volume + delta) * 100) / 100));
  video.volume = next;
  if (next === 0) video.muted = true;
  showHud(video.muted ? t('player.muted') : t('player.volume', { percent: Math.round(video.volume * 100) }));
}

function runShortcut(shortcut) {
  switch (shortcut.type) {
    case 'toggle-play': togglePlay(); break;
    case 'seek-by':
      seekTo(video.currentTime + shortcut.seconds, `${shortcut.seconds > 0 ? '+' : '−'}${Math.abs(shortcut.seconds)} s`);
      break;
    case 'seek-ratio':
      if (Number.isFinite(video.duration) && video.duration > 0) {
        const target = video.duration * shortcut.ratio;
        seekTo(target, formatTime(target));
      }
      break;
    case 'volume-by': changeVolume(shortcut.delta); break;
    case 'toggle-mute':
      $('mute').click();
      showHud(video.muted ? t('player.muted') : t('player.volume', { percent: Math.round(video.volume * 100) }));
      break;
    case 'toggle-fullscreen': $('fullscreen').click(); break;
    case 'toggle-subtitles': showHud(toggleSubtitles()); break;
    case 'cycle-size': sizeBtn.click(); break;
    case 'next-episode': if (hasNextEpisode()) gotoEpisode(currentIndex + 1); break;
    default:
  }
}

// Only text entry (the name field) keeps the keyboard. The volume slider must not
// hog it: after moving it with the mouse it keeps the focus, and Space, F or the
// arrows would no longer do anything.
const TEXT_ENTRY = 'input:not([type="range"]), textarea, select, [contenteditable]';

document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.target instanceof Element && event.target.closest(`${TEXT_ENTRY}, #profile-pop`)) return; // profile window: its buttons keep Space and the arrows
  const shortcut = resolveShortcut(event);
  if (!shortcut) return;
  event.preventDefault(); // no page scrolling, and no double action on a button or the volume slider
  if (event.repeat && !shortcut.repeatable) return;
  runShortcut(shortcut);
});

/* ------------------------------------------------------ name and log */
// Each viewer gives their name (at the top of the page): it is remembered in the
// browser and announced to the room, which shows it in the log to the right of the
// player ("18:26:40  Sam paused at 4:37"). The server only sends structured events;
// the sentence is built here (roomLog.js) and the name is displayed as plain text,
// never as HTML.
const NAME_KEY = 'sofacrew:name';
const nameInput = $('viewer-name');
const panelLog = $('panel-log');
const panelViewers = $('panel-viewers');
const MAX_LOG_LINES = 100;

function storedName() {
  try { return (localStorage.getItem(NAME_KEY) || '').trim(); } catch { return ''; }
}

// First visit: a stable default name ("Guest 482") rather than an empty field, so
// the log is readable even if nobody picks a name.
let viewerName = storedName() || `${t('player.guest')} ${100 + Math.floor(Math.random() * 900)}`;
nameInput.value = viewerName;
try { localStorage.setItem(NAME_KEY, viewerName); } catch { /* storage unavailable */ }

// Custom image ("your own image"): shrunk in the browser (avatarImage.js), kept here
// for later visits, sent to the room over HTTP; only its identifier (fingerprint)
// then travels in the hello message.
function loadStoredAvatar() {
  try {
    const value = localStorage.getItem(AVATAR_STORAGE_KEY);
    return isStoredAvatar(value) ? value : null;
  } catch {
    return null;
  }
}
let myAvatarDataUrl = loadStoredAvatar();
let myAvatarId = null; // id of the image in THIS room, once sent

const avatarUrl = (id) => (/^[0-9a-f]{16}$/.test(String(id)) ? `/api/rooms/${roomId}/avatar/${id}?${authQuery()}` : null);

async function uploadAvatar(blob) {
  const res = await fetch(`/api/rooms/${roomId}/avatar?${authQuery()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' },
    body: blob,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(res.status === 429 ? t('player.tooManyUploads') : (body?.error ? tServer(body.error) : `error ${res.status}`));
  }
  const { id } = await res.json();
  return id;
}

// On every connection: the room may have been restarted (images only live in
// memory), so the kept image is sent again; it has no effect if the room already has
// it (same fingerprint).
async function ensureAvatarUploaded() {
  if (!myAvatarDataUrl) { myAvatarId = null; return; }
  myAvatarId = await uploadAvatar(dataUrlToBlob(myAvatarDataUrl));
}

// Profile: border colour, icon or custom image (window under the name, at the top of
// the page).
const profileUi = createProfileUi({
  storage,
  getName: () => viewerName,
  onChange: () => sendHello(),
  avatar: {
    get: () => myAvatarDataUrl,
    async pick(file) {
      const check = checkSourceFile(file);
      if (!check.ok) throw new Error(check.reason);
      let result;
      try {
        result = await processImageFile(file);
      } catch {
        throw new Error(t('player.imageUnreadable'));
      }
      let id;
      try {
        id = await uploadAvatar(result.blob);
      } catch (err) {
        throw new Error(t('player.uploadFailed', { message: err.message }));
      }
      myAvatarDataUrl = result.dataUrl;
      myAvatarId = id;
      try { localStorage.setItem(AVATAR_STORAGE_KEY, result.dataUrl); } catch { /* storage full or unavailable: holds for this session */ }
    },
    remove() {
      myAvatarDataUrl = null;
      myAvatarId = null;
      try { localStorage.removeItem(AVATAR_STORAGE_KEY); } catch { /* storage unavailable */ }
    },
  },
  els: {
    button: $('profile-btn'),
    avatarSlot: $('profile-avatar'),
    nameLabel: $('profile-name'),
    pop: $('profile-pop'),
    preview: $('pp-preview'),
    colors: $('pp-colors'),
    tabs: $('pp-tabs'),
    icons: $('pp-icons'),
  },
});

function commitName() {
  const next = nameInput.value.replace(/\s+/g, ' ').trim();
  if (!next) { nameInput.value = viewerName; return; } // an empty name makes no sense: keep the old one
  nameInput.value = next;
  if (next === viewerName) return;
  viewerName = next;
  try { localStorage.setItem(NAME_KEY, viewerName); } catch { /* storage unavailable */ }
  profileUi.refresh(); // the two letters and the default colour follow the name
  sendHello();
}
nameInput.addEventListener('change', commitName);
nameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') nameInput.blur();
  event.stopPropagation(); // the player shortcuts (space, arrows...) must not fire while typing
});

function sendHello() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const { color, icon } = profileUi.profile;
  ws.send(JSON.stringify({ type: 'hello', name: viewerName, color, icon, avatar: myAvatarId }));
}

function renderLogEvent(event) {
  const parts = describeEventParts(event);
  if (parts === null) return;
  // A burst of jumps reuses the id: the existing line is updated.
  let line = Number.isFinite(event.id) ? panelLog.querySelector(`[data-event-id="${event.id}"]`) : null;
  const nearBottom = panelLog.scrollHeight - panelLog.scrollTop - panelLog.clientHeight < 40;
  if (!line) {
    line = document.createElement('div');
    line.className = 'log-line';
    if (Number.isFinite(event.id)) line.dataset.eventId = String(event.id);
    const time = document.createElement('span');
    time.className = 'log-time';
    const message = document.createElement('span');
    message.className = 'log-text';
    line.append(time, message);
    panelLog.append(line);
    while (panelLog.children.length > MAX_LOG_LINES) panelLog.firstElementChild.remove();
  }
  line.querySelector('.log-time').textContent = formatClock(event.at);
  // Plain text (the name comes from another viewer); the name takes the colour of its
  // profile, read from the fixed list (an unknown id: normal colour).
  const ring = ringOf(event.color);
  line.querySelector('.log-text').replaceChildren(...parts.map((part) => {
    if (!part.who) return document.createTextNode(part.text);
    const span = document.createElement('span');
    span.className = 'log-who';
    span.textContent = part.text;
    if (ring) span.style.color = ring;
    return span;
  }));
  if (nearBottom) panelLog.scrollTop = panelLog.scrollHeight;
}

// Viewers: in the panel, one line per person (badge and name); at the top of the
// page, a stack of at most four badges and the counter.
const STACK_MAX = 4;
function renderViewers(msg) {
  // An older server only sends names: default badges.
  const viewers = Array.isArray(msg.viewers)
    ? msg.viewers
    : (Array.isArray(msg.names) ? msg.names : []).map((name) => ({ name, color: defaultColorId(name), icon: null }));
  panelViewers.replaceChildren(...viewers.map((v) => {
    const row = document.createElement('div');
    row.className = 'viewer-row';
    const name = document.createElement('span');
    name.className = 'viewer-name';
    name.textContent = String(v.name ?? '');
    row.append(createAvatar({ name: String(v.name ?? ''), color: v.color, icon: v.icon, imageUrl: avatarUrl(v.avatar), size: 28 }), name);
    return row;
  }));
  const stack = $('viewers-stack');
  stack.replaceChildren(...viewers.slice(0, STACK_MAX).map((v) => createAvatar({ name: String(v.name ?? ''), color: v.color, icon: v.icon, imageUrl: avatarUrl(v.avatar), size: 22 })));
  if (viewers.length > STACK_MAX) {
    const more = document.createElement('span');
    more.className = 'stack-more';
    more.textContent = `+${viewers.length - STACK_MAX}`;
    stack.append(more);
  }
}

/* ----------------------------------------------- episodes of a room */
// A room can chain several episodes. The change happens WITHIN the page (same video
// element): fullscreen, size and name are kept, nothing reloads. hls.js and JASSUB
// are destroyed then recreated for the new media (fonts and subtitles differ from
// one episode to the next).
let currentIndex = 0;
let playlist = [];
let pendingState = null; // room state received before the media is ready

const nextBtn = $('next-ep');
const episodesHead = $('panel-episodes-head');
const episodesList = $('panel-episodes');
const nextOverlay = $('next-overlay');
const nextTitle = $('next-title');
const nextCount = $('next-count');

const hasNextEpisode = () => playlist.length > 1 && currentIndex < playlist.length - 1;

function sendRoom(message) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

const gotoEpisode = (index) => sendRoom({ type: 'goto', index });

function episodeCode(item) {
  if (item.episode == null) return '';
  const season = item.season != null ? `S${String(item.season).padStart(2, '0')}` : '';
  return `${season}E${String(item.episode).padStart(2, '0')}`;
}

function renderEpisodes() {
  const multiple = playlist.length > 1;
  setHidden(episodesHead, !multiple);
  setHidden(episodesList, !multiple);
  setHidden(nextBtn, !hasNextEpisode());
  episodesList.replaceChildren(...playlist.map((item, i) => {
    const button = document.createElement('button');
    button.className = `episode-item${i === currentIndex ? ' current' : ''}`;
    const code = document.createElement('span');
    code.className = 'ep-code';
    code.textContent = episodeCode(item) || String(i + 1);
    const name = document.createElement('span');
    name.className = 'ep-name';
    // The series first (a playlist can mix several series), the raw release name only
    // when the series is not recognised. Plain text: a file name.
    name.textContent = item.series || item.title;
    button.append(code, name);
    if (i !== currentIndex) button.addEventListener('click', () => gotoEpisode(i));
    return button;
  }));
}

nextBtn.addEventListener('click', () => gotoEpisode(currentIndex + 1));

// The host added episodes to the running room: the list is replaced, nothing else
// moves. The current episode keeps its place (the server only inserts after it), so
// `currentIndex` stays correct; it is not realigned on this message, that is the job
// of the state and media messages. The "Next episode" button appears if the room was
// on its last episode.
function handlePlaylist(msg) {
  if (!Array.isArray(msg.playlist)) return;
  playlist = msg.playlist.filter((item) => item && typeof item === 'object' && typeof item.title === 'string');
  renderEpisodes();
}

// Countdown before the automatic switch to the next episode (decided by the
// server): anyone can start it right away or cancel it for everyone.
let countdownTimer = null;
let countdownEndsAt = 0;
let countdownTarget = null;

function updateCountdown() {
  nextCount.textContent = t('player.countdown', { seconds: Math.max(0, Math.ceil((countdownEndsAt - Date.now()) / 1000)) });
}

function showCountdown({ toIndex, title, seconds }) {
  countdownTarget = toIndex;
  countdownEndsAt = Date.now() + (Number(seconds) || 8) * 1000;
  nextTitle.textContent = String(title ?? '');
  setHidden(nextOverlay, false);
  updateCountdown();
  clearInterval(countdownTimer);
  countdownTimer = setInterval(updateCountdown, 250);
}

function hideCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = null;
  countdownTarget = null;
  setHidden(nextOverlay, true);
}

$('next-now').addEventListener('click', () => { if (countdownTarget != null) gotoEpisode(countdownTarget); });
$('next-cancel').addEventListener('click', () => sendRoom({ type: 'cancel-next' }));
video.addEventListener('ended', () => sendRoom({ type: 'ended', index: currentIndex }));

// Resets the player before loading another media.
function teardownMedia() {
  if (hls) { try { hls.destroy(); } catch { /* already destroyed */ } hls = null; }
  if (jassub) { try { jassub.destroy(); } catch { /* already destroyed */ } jassub = null; }
  video.removeAttribute('src');
  video.load();
  thumbs = null;
  sheetImages.length = 0;
  hidePreview();
  chapters = [];
  renderChapterMarks();
  setHidden(skipBtn, true);
  metadataLoaded = false;
  recovery = createRecoveryPlanner();
  errorBox.hidden = true;
  hideCountdown();
  updateBuffering();
}

// The series poster, next to the title (absent: nothing is shown). The id comes from
// the server; it is never used anywhere other than in this URL.
const posterEl = $('poster');
posterEl.addEventListener('error', () => { posterEl.hidden = true; });
function renderPoster(item) {
  if (item?.poster && /^[0-9a-f]{16}$/.test(item.poster)) {
    const url = `/poster/${item.poster}?${authQuery()}`;
    if (posterEl.getAttribute('src') !== url) posterEl.src = url;
    posterEl.hidden = false;
  } else {
    posterEl.hidden = true;
    posterEl.removeAttribute('src');
  }
}

// Title at the top of the page: "Silver Ace  S04E19" and, below, the release name in
// small type. Plain text (it comes from a file name).
function renderTitle(item) {
  const { main, code, release } = titleParts(item);
  const line = document.createElement('div');
  line.className = 't-line';
  const name = document.createElement('span');
  name.className = 't-main';
  name.textContent = main;
  line.append(name);
  if (code) {
    const codeEl = document.createElement('span');
    codeEl.className = 't-code';
    codeEl.textContent = code;
    line.append(codeEl);
  }
  const nodes = [line];
  if (release) {
    const rel = document.createElement('span');
    rel.className = 't-release';
    rel.textContent = release;
    nodes.push(rel);
  }
  titleEl.replaceChildren(...nodes);
}

function loadMedia({ mediaId, manifest }) {
  teardownMedia();
  renderTitle(playlist[currentIndex] ?? { title: manifest.title });
  renderPoster(playlist[currentIndex]);
  document.title = documentTitle(playlist[currentIndex] ?? { title: manifest.title });
  setupHls(mediaUrl(mediaId, manifest.hlsMasterPlaylist));
  setupSubtitles(mediaId, manifest.subtitleTracks, manifest.fonts);
  setupThumbnails(mediaId, manifest.thumbnails);
  setupChapters(manifest.chapters);
  syncPlayIcons();
}

function applyRoomInfo(info) {
  playlist = Array.isArray(info.playlist) ? info.playlist : [];
  currentIndex = Number.isInteger(info.index) ? info.index : 0;
  loadMedia(info);
  renderEpisodes();
}

async function fetchRoomInfo() {
  const res = await fetch(`/api/rooms/${roomId}?${authQuery()}`);
  if (!res.ok) throw new Error(tServer((await res.json().catch(() => ({}))).error || t('player.roomNotFound')));
  return res.json();
}

// The room moved to another episode (or we just noticed): we reload the current
// media. Several close requests = one load.
let reloadRequested = false;
let reloading = false;
async function requestReload() {
  reloadRequested = true;
  if (reloading) return;
  reloading = true;
  try {
    while (reloadRequested) {
      reloadRequested = false;
      applyRoomInfo(await fetchRoomInfo());
    }
  } catch (err) {
    setStatus('gone');
    showError(err.message);
  } finally {
    reloading = false;
  }
}

function handleMediaChange(msg) {
  if (Number.isInteger(msg.index)) currentIndex = msg.index;
  holdRemoteGuard(); // stopping the old media must not send anything to the room
  video.pause();
  pendingState = null;
  metadataLoaded = false;
  setBufferingNote(t('player.nextEpisodeLoading'));
  requestReload();
}

// Room state received while the media is loading: applied as soon as the media is
// ready, with the time elapsed since its reception if playback is running.
function handleRemoteState(msg) {
  if (Number.isInteger(msg.index) && msg.index !== currentIndex) {
    currentIndex = msg.index;
    pendingState = { paused: msg.paused, positionSeconds: msg.positionSeconds, receivedAt: Date.now() };
    metadataLoaded = false;
    requestReload();
    return;
  }
  if (!metadataLoaded) {
    pendingState = { paused: msg.paused, positionSeconds: msg.positionSeconds, receivedAt: Date.now() };
    return;
  }
  applyRemoteState(msg);
}

video.addEventListener('loadedmetadata', () => {
  if (!pendingState) return;
  const { paused, positionSeconds, receivedAt } = pendingState;
  pendingState = null;
  applyRemoteState({ paused, positionSeconds: positionSeconds + (paused ? 0 : (Date.now() - receivedAt) / 1000) });
});

/* --------------------------------------------------------- room sync */
// Only play/pause/seek are shared: the choice of audio/subtitle track stays
// personal to each viewer.

let ws = null;
let applyingRemote = false;
const DRIFT_TOLERANCE_SECONDS = 1;

const MAX_RECONNECT_ATTEMPTS = 20;
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 10000;
let reconnectAttempts = 0;
let reconnectTimer = null;
let intentionalClose = false;

function setStatus(state) {
  const map = {
    connected: { label: t('status.connected'), dot: 'dot ok' },
    reconnecting: { label: t('status.reconnecting'), dot: 'dot warn pulse' },
    gone: { label: t('status.gone'), dot: 'dot err' },
  };
  statusLabel.textContent = map[state].label;
  statusDot.className = map[state].dot;
}

function scheduleReconnect() {
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    setStatus('gone');
    showError(t('player.connectionLost'));
    return;
  }
  setStatus('reconnecting');
  const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempts, RECONNECT_MAX_DELAY_MS);
  reconnectAttempts += 1;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectWebSocket, delay);
}

// The host locked the room before we arrived, kicked us, or closed the room: no more
// reconnection (it would be refused every time), playback stops and the reason is
// shown. Close codes 4401 (kicked), 4403 (locked) and 4410 (room closed), see
// wsHandler.js and roomManager.js.
const REFUSAL_TEXT = {
  kicked: () => t('refusal.kicked'),
  locked: () => t('refusal.locked'),
  closed: () => t('refusal.closed'),
};
function stopForRefusal(reason) {
  intentionalClose = true;
  clearTimeout(reconnectTimer);
  try { video.pause(); } catch { /* nothing to stop */ }
  teardownMedia();
  setStatus('gone');
  showError(REFUSAL_TEXT[reason]?.() || t('refusal.denied'));
}

function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws/${roomId}?${authQuery()}`);
  ws.addEventListener('open', () => {
    reconnectAttempts = 0;
    setStatus('connected');
    sendHello();
    // Custom image: sent again on every connection, then announced with its id.
    if (myAvatarDataUrl) ensureAvatarUploaded().then(sendHello).catch(() => { /* the room refuses or is unreachable: we stay on the icon */ });
  });
  ws.addEventListener('close', (event) => {
    if (event.code === 4401) stopForRefusal('kicked');
    else if (event.code === 4403) stopForRefusal('locked');
    else if (event.code === 4410) stopForRefusal('closed');
    else if (!intentionalClose) scheduleReconnect();
  });
  ws.addEventListener('error', () => ws.close());
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'refused') stopForRefusal(msg.reason);
    if (msg.type === 'kicked') stopForRefusal('kicked');
    if (msg.type === 'closed') stopForRefusal('closed');
    if (msg.type === 'state') handleRemoteState(msg);
    if (msg.type === 'tick') {
      if (Number.isInteger(msg.index) && msg.index !== currentIndex) requestReload();
      else if (metadataLoaded) applyTick(msg.positionSeconds);
    }
    if (msg.type === 'media') handleMediaChange(msg);
    if (msg.type === 'playlist') handlePlaylist(msg);
    if (msg.type === 'countdown') showCountdown(msg);
    if (msg.type === 'countdown-cancel') hideCountdown();
    if (msg.type === 'history' && Array.isArray(msg.events)) {
      panelLog.replaceChildren(); // reconnection: the log restarts from the server's history, without duplicates
      msg.events.forEach(renderLogEvent);
    }
    if (msg.type === 'event') renderLogEvent(msg.event);
    if (msg.type === 'viewers') {
      viewersPill.hidden = false;
      viewersCount.textContent = msg.count;
      renderViewers(msg);
    }
  });
}

window.addEventListener('beforeunload', () => { intentionalClose = true; });

// Anti-echo guard: while WE apply a state coming from the room, the
// play/pause/seeked events it triggers must not go back to the room. A single timer,
// restarted on each application.
let remoteGuardTimer = null;
function holdRemoteGuard() {
  applyingRemote = true;
  clearTimeout(remoteGuardTimer);
  remoteGuardTimer = setTimeout(() => { applyingRemote = false; }, 300);
}

// Jump coming from the room (received state, resync). Its destination is remembered
// to recognise its `seeked` when it arrives, even well after the 300 ms guard (target
// not loaded yet): see remoteSeek.js. Without this, the page sent the jump back
// under the viewer's name, and the log showed "Alice jumped to 2:25" after "Alex
// skipped the intro" although Alice had touched nothing.
const remoteSeeks = createRemoteSeekTracker();
function seekFromRoom(seconds) {
  const target = Number.isFinite(video.duration) ? Math.min(seconds, video.duration) : seconds;
  remoteSeeks.expect(target, Date.now());
  video.currentTime = seconds;
}

function applyRemoteState({ paused, positionSeconds }) {
  const needSeek = Math.abs(video.currentTime - positionSeconds) > DRIFT_TOLERANCE_SECONDS;
  const needPause = paused && !video.paused;
  const needPlay = !paused && video.paused;
  // The room also sends the sender the state of their own action: the video is already
  // in that state, there is nothing to apply. In that case we do NOT raise the guard,
  // otherwise the viewer's next action (e.g. space right after an arrow) would be
  // swallowed for 300 ms.
  if (!needSeek && !needPause && !needPlay) return;
  holdRemoteGuard();
  if (needSeek) seekFromRoom(positionSeconds);
  if (needPause) video.pause();
  if (needPlay) {
    video.play().catch(() => {
      // Autoplay policy of mobile browsers: a play() triggered without a direct user
      // gesture on THIS video element can be silently refused (rejected promise). The
      // position is already up to date (assigned above, never blocked) - only the start is.
      // We guarantee the central play button is visible: a tap on it is a real user
      // gesture, always accepted by the browser.
      setHidden(centerPlay, false);
    });
  }
}

// Soft resync: every 10 s during playback the server sends the reference position; a
// viewer who has drifted (buffering, slow network) catches up on their own. The
// precautions (never during a load, never right after their own jump, at most once
// every 15 s) are in syncDrift.js. A resync is never sent back to the room.
let lastCorrectionAt = 0;
let lastLocalSeekAt = 0;

function applyTick(serverTime) {
  const now = Date.now();
  if (!shouldCorrectDrift({
    localTime: video.currentTime,
    serverTime,
    localPaused: video.paused,
    seeking: video.seeking,
    readyState: video.readyState,
    now,
    lastCorrectionAt,
    lastLocalSeekAt,
    applyingRemote,
  })) return;
  console.info(`[sync] resynced by ${(serverTime - video.currentTime).toFixed(1)} s to the room position`);
  lastCorrectionAt = now;
  holdRemoteGuard();
  seekFromRoom(serverTime);
}

// `force`: the jump was decided by the viewer BEFORE a room state arrived (see the
// send delay below); it goes out even if a remote state has just been applied,
// otherwise a deliberate jump could be lost.
function sendAction(type, { force = false } = {}) {
  if ((applyingRemote && !force) || !ws || ws.readyState !== WebSocket.OPEN) return;
  const message = { type, positionSeconds: video.currentTime };
  // A jump triggered by "Skip intro" is reported as such to the log.
  if (type === 'seek' && pendingSeekVia) {
    message.via = pendingSeekVia;
    pendingSeekVia = null;
  }
  ws.send(JSON.stringify(message));
}

video.addEventListener('play', () => sendAction('play'));
video.addEventListener('pause', () => sendAction('pause'));

// Several close jumps (arrow key held down, repeated clicks on +10 s) are only sent
// once, at the final position: otherwise each step would flood the room with
// messages and make everyone's playback jump.
const SEEK_SEND_DELAY_MS = 200;
let seekSendTimer = null;

video.addEventListener('seeking', () => {
  if (!applyingRemote) lastLocalSeekAt = Date.now();
});
video.addEventListener('seeked', () => {
  // A jump applied for the room never goes back to it, whatever its duration; the
  // 300 ms guard only covers the quick cases. Must be evaluated even during a drag, to
  // settle the wait.
  const fromRoom = remoteSeeks.consume(video.currentTime, Date.now());
  if (fromRoom || scrubbing || applyingRemote) return; // the final seek goes out on cursor release / seek received from the room
  lastLocalSeekAt = Date.now();
  clearTimeout(seekSendTimer);
  seekSendTimer = setTimeout(() => sendAction('seek', { force: true }), SEEK_SEND_DELAY_MS);
});

/* -------------------------------------------------------------- startup */

async function init() {
  setStatus('reconnecting');
  if (!roomId || !token) {
    showError(t('player.invalidLink'));
    return;
  }
  try {
    applyRoomInfo(await fetchRoomInfo());
    connectWebSocket();
    syncVolumeIcons();
  } catch (err) {
    setStatus('gone');
    showError(err.message);
  }
}

init();
