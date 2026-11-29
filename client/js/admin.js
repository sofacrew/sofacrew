import { episodeLabel, inviteMessage } from './invite.js';
import { createPlaylistDialog } from './playlistDialog.js';
import { createAvatar } from './avatars.js';
import { initI18n, t, tServer } from './i18n.js';
import { createHostPasswordStore } from './hostPasswordStore.js';

initI18n({ storage: localStorage });

const gate = document.getElementById('gate');
const gateForm = document.getElementById('gate-form');
const gatePassword = document.getElementById('gate-password');
const gateRemember = document.getElementById('gate-remember');
const gateError = document.getElementById('gate-error');
const app = document.getElementById('app');

// Reading a storage can throw (blocked site data): the store copes with a missing one.
const storageOrNull = (name) => { try { return window[name]; } catch { return null; } };
const passwordStore = createHostPasswordStore({ session: storageOrNull('sessionStorage'), local: storageOrNull('localStorage') });
let pollTimer = null;
let currentView = 'library';

const getPassword = () => passwordStore.get();

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), 'x-host-password': getPassword() },
  });
  if (res.status === 401) {
    passwordStore.clear();
    showGate(t('gate.wrongPassword'));
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ? tServer(body.error) : `HTTP ${res.status}`);
  }
  return res;
}

function showGate(message) {
  clearInterval(pollTimer);
  app.hidden = true;
  gate.hidden = false;
  gateError.hidden = !message;
  gateError.textContent = message || '';
  gatePassword.focus();
}

function showApp() {
  gate.hidden = true;
  app.hidden = false;
  clearInterval(pollTimer);
  pollTimer = setInterval(() => refresh({ silent: true }), 5000);
  refresh();
}

gateForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  passwordStore.save(gatePassword.value, gateRemember.checked);
  gatePassword.value = '';
  try {
    await api('/api/admin/files');
    showApp();
  } catch {
    /* showGate already triggered by api() on a 401 */
  }
});

/* ------------------------------------------------------------------ format */

function formatDuration(seconds) {
  const total = Math.round(seconds || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// An estimate, not an exact countdown (linear extrapolation on the server from
// the elapsed time); the "≈" in the display says so.
function formatEta(etaSeconds) {
  if (etaSeconds === null || etaSeconds === undefined) return null;
  return t('eta.remaining', { time: formatDuration(etaSeconds) });
}

function formatBytes(bytes) {
  if (!bytes) return '—';
  const units = ['b', 'kb', 'mb', 'gb', 'tb'].map((u) => t(`unit.${u}`));
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatAge(timestamp) {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}min`;
  return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}`;
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const STATUS = {
  none: { dot: '', label: 'status.none' },
  queued: { dot: 'warn', label: 'status.queued' },
  ready: { dot: 'ok', label: 'status.ready' },
  processing: { dot: 'warn pulse', label: 'status.processing' },
  error: { dot: 'err', label: 'status.error' },
};

function toast(message) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.remove(), 2600);
}

/* ------------------------------------------------------------------- views */

const filterEncoded = document.getElementById('f-encoded');
const filterRaw = document.getElementById('f-raw');
const filterWatched = document.getElementById('f-watched');
let lastFiles = [];

function renderQueue(queue) {
  const banner = document.getElementById('queue-banner');
  const waiting = queue.pending.length;
  if (!queue.current && waiting === 0) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  banner.className = 'queue-banner';
  const pct = Math.round((queue.current?.progress || 0) * 100);
  const eta = formatEta(queue.current?.etaSeconds);
  const what = queue.current?.phase === 'previews' ? t('queue.previews') : t('queue.encoding');
  banner.innerHTML = `${queue.current
    ? `<span class="dot warn pulse"></span>${what} <span class="mono">${escapeHtml(queue.current.relativePath)}</span>
       <span class="mono">${pct}%</span>${eta ? ` <span class="sep">·</span> <span class="mono">${eta}</span>` : ''}${waiting ? ` <span class="sep">·</span> ${t('queue.waiting', { count: waiting })}` : ''}`
    : `<span class="dot warn"></span>${t('queue.filesQueued', { count: waiting })}`}
    <span class="spacer"></span><button class="danger" data-cancel-all>${t('queue.cancelAll')}</button>`;
  banner.querySelector('[data-cancel-all]').addEventListener('click', cancelAll);
}

async function cancelJob(relativePath, isRunning) {
  if (!confirm(isRunning ? t('cancel.confirmRunning') : t('cancel.confirmQueued'))) return;
  try {
    await api('/api/admin/queue/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    });
    toast(isRunning ? t('cancel.doneRunning') : t('cancel.doneQueued'));
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

async function cancelAll() {
  if (!confirm(t('cancelAll.confirm'))) return;
  try {
    const res = await api('/api/admin/queue/cancel-all', { method: 'POST' });
    const { pending, current } = await res.json();
    toast(t('cancelAll.done', { what: current ? t('cancelAll.current') : t('cancelAll.nothing'), count: pending }));
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

/* --------------------------------------------------- library by series */
// The groups (series, episode order, series order) are computed on the server
// (server/library/groups.js); the console only has to display them.

const COLLAPSE_KEY = 'sofacrew:admin:collapsed-groups';
let lastGroups = [];
let collapseOverrides = {};
try { collapseOverrides = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}') || {}; } catch { collapseOverrides = {}; }

// A fully watched series is collapsed by default; after that the host's click
// wins, and it is remembered.
function isCollapsed(group, filesById) {
  if (Object.hasOwn(collapseOverrides, group.key)) return collapseOverrides[group.key];
  const files = group.mediaIds.map((id) => filesById.get(id));
  return files.length > 0 && files.every((f) => f.watched);
}

function toggleCollapsed(group, filesById) {
  collapseOverrides[group.key] = !isCollapsed(group, filesById);
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapseOverrides)); } catch { /* storage unavailable */ }
  renderLibrary(lastFiles, lastGroups);
}

// Series posters: the image needs the host password in a header (never in the
// URL), so it is fetched with fetch and shown through an object URL, kept for the
// whole session (the list is redrawn every 5 s).
const POSTER_HASH = /^[0-9a-f]{16}$/;
const posterUrls = new Map(); // id -> Promise<object URL | null>

function posterUrl(hash) {
  if (!POSTER_HASH.test(String(hash))) return Promise.resolve(null);
  if (!posterUrls.has(hash)) {
    posterUrls.set(hash, api(`/api/admin/posters/${hash}`)
      .then((res) => res.blob())
      .then((blob) => URL.createObjectURL(blob))
      .catch(() => { posterUrls.delete(hash); return null; })); // a failure is not remembered: we will try again
  }
  return posterUrls.get(hash);
}

async function showPoster(img, hash) {
  const url = await posterUrl(hash);
  if (url && img.isConnected) {
    img.src = url;
    img.hidden = false;
  }
}

function hydratePosters(root) {
  root.querySelectorAll('img[data-poster]').forEach((img) => { showPoster(img, img.dataset.poster); });
}

const canEncode = (file) => !file.encoded && file.hasSource && file.status !== 'processing' && file.status !== 'queued';

function renderFileRow(file) {
  const m = file.manifest;
  const status = file.phase === 'previews'
    ? { dot: 'warn pulse', label: t('status.previews') }
    : (STATUS[file.status] ? { dot: STATUS[file.status].dot, label: t(STATUS[file.status].label) } : { dot: '', label: file.status });
  const title = m?.title || file.fileName.replace(/\.[^.]+$/, '');
  const pct = Math.round((file.progress || 0) * 100);
  const eta = formatEta(file.etaSeconds);
  const busy = file.status === 'processing' || file.status === 'queued';
  const label = episodeLabel(file);
  const dot = file.isNew && !busy ? 'new' : status.dot;
  return `
    <div class="row${file.watched ? ' watched' : ''}${file.isNew ? ' is-new' : ''}">
      <div class="row-main">
        <div class="row-title">
          <span class="dot ${dot}"></span>${label ? `<span class="ep-label">${label}</span>` : ''}<span class="title-text">${escapeHtml(title)}</span>
          ${file.isNew ? `<span class="tag accent">${t('row.new')}</span>` : ''}
          ${file.watched ? `<span class="tag" title="${file.watchedHow === 'auto' ? t('row.watchedAuto') : t('row.watchedManual')}">${t('row.watched')}</span>` : ''}
          ${!file.hasSource ? `<span class="tag">${t('row.sourceMissing')}</span>` : ''}
        </div>
        <div class="row-meta">
          <span>${status.label}</span>
          ${file.encoded ? `<span class="sep">·</span><span>${formatDuration(m.durationSeconds)}</span>
            <span class="sep">·</span><span>${t('row.audioCount', { count: m.audioTracks?.length || 0 })}</span>
            <span class="sep">·</span><span>${t('row.subtitleCount', { count: m.subtitleTracks?.length || 0 })}</span>
            <span class="sep">·</span><span>${t('row.cache', { size: formatBytes(m.diskBytes) })}</span>
            ${m.encoder ? `<span class="sep">·</span><span>${escapeHtml(m.encoder)}</span>` : ''}
            ${file.progressSeconds && !file.watched ? `<span class="sep">·</span><span class="resume">${t('row.resume', { time: formatDuration(file.progressSeconds) })}</span>` : ''}
            ${m.thumbnails ? '' : `<span class="sep">·</span><span>${t('row.noPreview')}</span>`}
            ${m.chapters === undefined ? `<span class="sep">·</span><span>${t('row.chaptersUnread')}</span>` : ''}`
          : `${file.sizeBytes ? `<span class="sep">·</span><span>${formatBytes(file.sizeBytes)}</span>` : ''}
             <span class="sep">·</span><span>${escapeHtml(file.relativePath)}</span>`}
          ${file.status === 'error' ? `<span class="sep">·</span><span>${escapeHtml(tServer(m?.error || ''))}</span>` : ''}
        </div>
        ${file.status === 'processing' ? `<div class="progress-row">
          <div class="progress"><span style="width:${pct}%"></span></div>
          <span class="progress-pct mono">${pct}%${eta ? ` · ${eta}` : ''}</span>
        </div>` : ''}
      </div>
      <div class="row-actions">
        ${file.encoded ? `<button class="primary" data-create-room="${file.mediaId}">${t('row.createRoom')}</button>` : ''}
        ${canEncode(file) ? `<button class="primary" data-encode="${escapeHtml(file.relativePath)}">${t('row.encode')}</button>` : ''}
        ${needsCompletion(file) && !busy
          ? `<button data-previews="${escapeHtml(file.relativePath)}" title="${t('row.completeTitle')}">${t('row.complete')}</button>` : ''}
        ${file.encoded && file.hasSource && !busy ? `<button data-reencode="${escapeHtml(file.relativePath)}">${t('row.reencode')}</button>` : ''}
        ${busy ? `<button class="danger" data-cancel="${escapeHtml(file.relativePath)}" data-running="${file.status === 'processing'}">${file.status === 'processing' ? t('row.cancel') : t('row.removeFromQueue')}</button>` : ''}
        <button class="ghost" data-watched="${file.mediaId}" data-value="${!file.watched}" title="${file.watched ? t('row.unwatchTitle') : t('row.watchTitle')}">${file.watched ? t('row.markUnwatched') : t('row.markWatched')}</button>
        ${file.manifest && !busy ? `<button class="danger" data-delete-media="${file.mediaId}" title="${t('row.deleteCacheTitle')}">${t('row.deleteCache')}</button>` : ''}
      </div>
    </div>`;
}

function renderLibrary(files, groups = lastGroups) {
  lastFiles = files;
  lastGroups = groups;
  const body = document.getElementById('library-body');
  const filesById = new Map(files.map((f) => [f.mediaId, f]));

  const encodedCount = files.filter((f) => f.encoded).length;
  document.getElementById('f-encoded-count').textContent = encodedCount;
  document.getElementById('f-raw-count').textContent = files.length - encodedCount;
  document.getElementById('f-watched-count').textContent = files.filter((f) => f.watched).length;

  document.getElementById('playlist-open').hidden = encodedCount === 0; // nothing to queue while nothing is encoded

  const previewsAll = document.getElementById('previews-all');
  const needPreviews = files.filter(needsCompletion).length;
  previewsAll.hidden = needPreviews === 0;
  previewsAll.textContent = t('lib.completeAll', { count: needPreviews });

  const encodeNew = document.getElementById('encode-new');
  const newToEncode = files.filter((f) => f.isNew && canEncode(f));
  encodeNew.hidden = newToEncode.length === 0;
  encodeNew.textContent = t('lib.encodeNew', { count: newToEncode.length });

  const isVisible = (f) => (f.encoded ? filterEncoded.checked : filterRaw.checked) && (f.watched ? filterWatched.checked : true);
  const visibleCount = files.filter(isVisible).length;
  if (currentView === 'library') {
    document.getElementById('view-sub').textContent = t('lib.visibleOfTotal', { visible: visibleCount, count: files.length });
  }

  if (files.length === 0) {
    body.innerHTML = `<div class="empty"><strong>${t('lib.emptyTitle')}</strong>
      ${t('lib.emptyBody')}</div>`;
    return;
  }
  if (visibleCount === 0) {
    body.innerHTML = `<div class="empty"><strong>${t('lib.nothingTitle')}</strong>${t('lib.nothingBody')}</div>`;
    return;
  }

  body.innerHTML = `<div class="rows">${groups.map((group) => {
    const all = group.mediaIds.map((id) => filesById.get(id)).filter(Boolean);
    const visible = all.filter(isVisible);
    if (visible.length === 0) return '';
    const collapsed = isCollapsed(group, filesById);
    const newCount = all.filter((f) => f.isNew).length;
    const watchedCount = all.filter((f) => f.watched).length;
    const unwatched = all.filter((f) => !f.watched);
    const allWatched = unwatched.length === 0;
    // Watched episodes whose transcoded cache still takes up space.
    const reclaimable = all.filter((f) => f.watched && f.manifest && f.status !== 'processing' && f.status !== 'queued');
    const summary = [
      t('group.episodes', { count: all.length }),
      newCount ? t('group.new', { count: newCount }) : null,
      watchedCount ? t('group.watched', { count: watchedCount }) : null,
    ].filter(Boolean).join(' · ');
    return `
      <div class="group${collapsed ? ' collapsed' : ''}${allWatched ? ' all-watched' : ''}" data-group="${escapeHtml(group.key)}">
        <div class="group-head" data-toggle-group="${escapeHtml(group.key)}">
          <span class="chev" aria-hidden="true">▾</span>
          ${group.poster ? `<img class="group-poster" data-poster="${escapeHtml(group.poster)}" alt="" hidden>` : ''}
          <span class="group-title">${escapeHtml(tServer(group.title))}</span>
          <span class="mono group-summary">${summary}</span>
          <span class="spacer"></span>
          ${reclaimable.length > 0
            ? `<button class="ghost" data-free-group="${escapeHtml(group.key)}" title="${t('group.freeCacheTitle')}">${t('group.freeCache', { size: formatBytes(reclaimable.reduce((sum, f) => sum + (f.manifest.diskBytes || 0), 0)) })}</button>` : ''}
          ${unwatched.length > 0
            ? `<button class="ghost" data-watched-group="${escapeHtml(group.key)}" data-value="true">${t('group.markAllWatched')}</button>`
            : `<button class="ghost" data-watched-group="${escapeHtml(group.key)}" data-value="false">${t('group.markAllUnwatched')}</button>`}
        </div>
        ${collapsed ? '' : visible.map(renderFileRow).join('')}
      </div>`;
  }).join('')}</div>`;

  hydratePosters(body);
  body.querySelectorAll('[data-toggle-group]').forEach((head) => {
    head.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      toggleCollapsed(groups.find((g) => g.key === head.dataset.toggleGroup), filesById);
    });
  });
  body.querySelectorAll('[data-free-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = groups.find((g) => g.key === btn.dataset.freeGroup);
      freeWatchedCache(group.mediaIds.map((id) => filesById.get(id)).filter((f) => f?.watched && f.manifest && f.status !== 'processing' && f.status !== 'queued'));
    });
  });
  body.querySelectorAll('[data-watched-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = groups.find((g) => g.key === btn.dataset.watchedGroup);
      setWatched(group.mediaIds, btn.dataset.value === 'true');
    });
  });
  body.querySelectorAll('[data-watched]').forEach((btn) => {
    btn.addEventListener('click', () => setWatched([btn.dataset.watched], btn.dataset.value === 'true'));
  });
  body.querySelectorAll('[data-create-room]').forEach((btn) => {
    btn.addEventListener('click', () => createRoom(btn.dataset.createRoom));
  });
  body.querySelectorAll('[data-delete-media]').forEach((btn) => {
    btn.addEventListener('click', () => deleteMedia(btn.dataset.deleteMedia));
  });
  body.querySelectorAll('[data-encode]').forEach((btn) => {
    btn.addEventListener('click', () => encodeFile(btn.dataset.encode, false));
  });
  body.querySelectorAll('[data-reencode]').forEach((btn) => {
    btn.addEventListener('click', () => encodeFile(btn.dataset.reencode, true));
  });
  body.querySelectorAll('[data-previews]').forEach((btn) => {
    btn.addEventListener('click', () => generatePreviews(btn.dataset.previews));
  });
  body.querySelectorAll('[data-cancel]').forEach((btn) => {
    btn.addEventListener('click', () => cancelJob(btn.dataset.cancel, btn.dataset.running === 'true'));
  });
}

// Deletes the transcoded cache of a series' watched episodes (disk space). The
// sources are not touched: an episode can be re-encoded whenever you want. Each
// deletion goes through the usual route (refused if a room or an encoding uses the
// media) and is logged by the server.
async function freeWatchedCache(files) {
  if (files.length === 0) return;
  const bytes = files.reduce((sum, f) => sum + (f.manifest.diskBytes || 0), 0);
  if (!confirm(t('free.confirm', { count: files.length, size: formatBytes(bytes) }))) return;
  let deleted = 0;
  let refused = 0;
  for (const file of files) {
    try {
      await api(`/api/admin/media/${file.mediaId}`, { method: 'DELETE' });
      deleted += 1;
    } catch {
      refused += 1; // room open or encoding in progress on this episode
    }
  }
  toast(`${t('free.deleted', { count: deleted })}${refused ? `, ${t('free.refused', { count: refused })}` : ''}`);
  refresh();
}

async function setWatched(mediaIds, watched) {
  try {
    await api('/api/admin/library/watched', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaIds, watched }),
    });
    refresh({ silent: true });
  } catch (err) {
    toast(err.message);
  }
}

async function encodeNew() {
  const paths = lastFiles.filter((f) => f.isNew && canEncode(f)).map((f) => f.relativePath);
  if (paths.length === 0) return toast(t('encode.noneNew'));
  if (!confirm(t('encode.confirmNew', { count: paths.length }))) return;
  try {
    const res = await api('/api/admin/files/encode-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePaths: paths }),
    });
    const { queued, skipped } = await res.json();
    toast(`${t('encode.queued', { count: queued })}${skipped.length ? `, ${t('encode.skipped', { count: skipped.length })}` : ''}`);
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

// Encoded media whose source is still there, without previews or without probed
// chapters: a candidate for the "complete" job (no re-encoding). chapters absent =
// never probed.
const needsCompletion = (file) => file.encoded && file.hasSource
  && (!file.manifest?.thumbnails || file.manifest?.chapters === undefined);

async function generatePreviews(relativePath) {
  try {
    const res = await api('/api/admin/files/previews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    });
    const result = await res.json();
    toast(result.queued ? t('previews.queuedOne') : t('common.skipped', { reason: tServer(result.reason) }));
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

async function generateAllPreviews() {
  const res = await api('/api/admin/files/previews-all', { method: 'POST' });
  const { queued } = await res.json();
  toast(queued ? t('previews.queuedMany', { count: queued }) : t('previews.nothing'));
  refresh();
}

document.getElementById('previews-all').addEventListener('click', () => generateAllPreviews().catch((err) => toast(err.message)));

async function encodeFile(relativePath, isReencode) {
  if (isReencode && !confirm(t('reencode.confirm'))) return;
  try {
    const res = await api('/api/admin/files/encode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    });
    const result = await res.json();
    toast(result.queued ? t('encode.queuedOne') : t('common.skipped', { reason: tServer(result.reason) }));
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

async function encodeAll() {
  const pending = lastFiles.filter((f) => !f.encoded && f.hasSource && f.status !== 'processing' && f.status !== 'queued');
  if (pending.length === 0) return toast(t('encodeAll.nothing'));
  if (!confirm(t('encodeAll.confirm', { count: pending.length }))) return;
  const res = await api('/api/admin/files/encode-all', { method: 'POST' });
  const { queued } = await res.json();
  toast(t('encode.queued', { count: queued }));
  refresh();
}

document.getElementById('encode-all').addEventListener('click', encodeAll);

[filterEncoded, filterRaw, filterWatched].forEach((box) => {
  box.addEventListener('change', () => renderLibrary(lastFiles));
});

document.getElementById('encode-new').addEventListener('click', encodeNew);

let lastRooms = [];

function renderRooms(rooms) {
  lastRooms = rooms;
  const body = document.getElementById('rooms-body');
  if (currentView === 'rooms') {
    document.getElementById('view-sub').textContent = t('rooms.count', { count: rooms.length });
  }

  if (rooms.length === 0) {
    body.innerHTML = `<div class="empty"><strong>${t('rooms.emptyTitle')}</strong>
      ${t('rooms.emptyBody')}</div>`;
    return;
  }

  body.innerHTML = `
    <div class="rows">
      <div class="row-head"><span class="micro">${t('rooms.head')}</span></div>
      ${rooms.map((room) => `
        <div class="row">
          <div class="row-main">
            <div class="row-title">
              <span class="dot ${room.viewers > 0 ? 'ok' : ''}"></span>${escapeHtml(room.title)}
            </div>
            <div class="row-meta">
              <span class="mono">${escapeHtml(room.roomId)}</span>
              ${room.total > 1 ? `<span class="sep">·</span><span>${t('rooms.episodeOf', { index: room.index + 1, total: room.total })}</span>` : ''}
              <span class="sep">·</span><span>${t('rooms.viewers', { count: room.viewers })}</span>
              <span class="sep">·</span><span>${t(room.paused ? 'rooms.pausedAt' : 'rooms.playingAt', { time: formatDuration(room.positionSeconds) })}</span>
              <span class="sep">·</span><span>${t('rooms.openFor', { age: formatAge(room.createdAt) })}</span>
              ${room.locked ? `<span class="sep">·</span><span class="tag accent" title="${t('rooms.lockedTitle')}">${t('rooms.locked')}</span>` : ''}
              ${room.bannedCount > 0 ? `<span class="sep">·</span><span>${t('rooms.banned', { count: room.bannedCount })}</span>` : ''}
            </div>
            <div class="room-viewers" data-room-viewers="${escapeHtml(room.roomId)}"></div>
          </div>
          <div class="row-actions">
            <button data-invite="${escapeHtml(inviteMessage([lastFiles.find((f) => f.mediaId === room.mediaId)], roomUrl(room.roomId, room.token)))}">${t('rooms.copyInvite')}</button>
            <button data-copy="${escapeHtml(roomUrl(room.roomId, room.token))}">${t('rooms.copyLink')}</button>
            <button data-add-episodes="${escapeHtml(room.roomId)}" title="${t('rooms.addEpisodesTitle')}">${t('rooms.addEpisodes')}</button>
            <button data-lock-room="${escapeHtml(room.roomId)}" data-locked="${room.locked ? 'true' : 'false'}" title="${room.locked ? t('rooms.unlockTitle') : t('rooms.lockTitle')}">${room.locked ? t('rooms.unlock') : t('rooms.lock')}</button>
            <button class="danger" data-close-room="${escapeHtml(room.roomId)}">${t('rooms.close')}</button>
          </div>
        </div>`).join('')}
    </div>`;

  // Who is here, with a button to kick (names and icons as plain text: a name comes
  // from another browser; the custom image is not shown here, the console has no key).
  for (const room of rooms) {
    const holder = body.querySelector(`[data-room-viewers="${room.roomId}"]`);
    if (!holder) continue;
    holder.replaceChildren(...(room.viewerList || []).map((viewer) => {
      const chip = document.createElement('span');
      chip.className = 'room-viewer';
      const name = document.createElement('span');
      name.className = 'room-viewer-name';
      name.textContent = viewer.name;
      const kick = document.createElement('button');
      kick.type = 'button';
      kick.className = 'ghost room-kick';
      kick.textContent = t('rooms.kick');
      kick.title = t('rooms.kickTitle', { name: viewer.name });
      kick.addEventListener('click', () => kickViewer(room.roomId, viewer.viewerId, viewer.name));
      chip.append(createAvatar({ name: viewer.name, color: viewer.color, icon: viewer.icon, size: 22 }), name, kick);
      return chip;
    }));
  }
  body.querySelectorAll('[data-lock-room]').forEach((btn) => {
    btn.addEventListener('click', () => lockRoom(btn.dataset.lockRoom, btn.dataset.locked !== 'true'));
  });
  body.querySelectorAll('[data-add-episodes]').forEach((btn) => {
    btn.addEventListener('click', () => openAddEpisodes(btn.dataset.addEpisodes));
  });

  body.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copyLink(btn.dataset.copy));
  });
  body.querySelectorAll('[data-invite]').forEach((btn) => {
    btn.addEventListener('click', () => copyInvitation(btn.dataset.invite));
  });
  body.querySelectorAll('[data-close-room]').forEach((btn) => {
    btn.addEventListener('click', () => closeRoom(btn.dataset.closeRoom));
  });
}

/* ----------------------------------------------------------------- actions */

async function copyLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    toast(t('toast.linkCopied'));
  } catch {
    toast(url);
  }
}

const roomUrl = (roomId, token) => `${location.origin}/room/${roomId}?token=${token}`;

// Copies the invitation message ("Come watch with me ...: link"). Returns false if
// the browser refuses (the message then stays displayed in the link box, to be
// selected by hand).
async function copyInvitation(message, { notice = t('toast.inviteCopied') } = {}) {
  try {
    await navigator.clipboard.writeText(message);
    toast(notice);
    return true;
  } catch {
    toast(t('toast.copyFailed'));
    return false;
  }
}

// Playlist mode (replaces the old "Start the series", limited to ONE series):
// ready episodes from several series, ticked and ordered, then a room.
const playlistDialog = createPlaylistDialog({
  elements: {
    dialog: document.getElementById('playlist-dialog'),
    library: document.getElementById('pl-library'),
    order: document.getElementById('pl-order'),
    summary: document.getElementById('pl-summary'),
    create: document.getElementById('pl-create'),
    next: document.getElementById('pl-next'),
    clear: document.getElementById('pl-clear'),
    cancel: document.getElementById('pl-cancel'),
    title: document.getElementById('playlist-title'),
    sub: document.getElementById('pl-sub'),
    orderHead: document.getElementById('pl-order-head'),
    position: document.getElementById('pl-position'),
  },
  showPoster,
  onCreate: async (ids) => {
    try {
      await createRoom(ids);
    } catch (err) {
      toast(err.message);
    }
  },
  onAdd: async (ids, { position, target }) => {
    try {
      await addEpisodes(target.roomId, ids, position);
    } catch (err) {
      toast(err.message);
    }
  },
});
document.getElementById('playlist-open').addEventListener('click', () => {
  playlistDialog.open({ groups: lastGroups, files: lastFiles });
});

// Add episodes to a running room: the same dialog, with the episodes the room
// already has greyed out. The room is not interrupted (see
// POST /api/admin/rooms/:id/episodes).
function openAddEpisodes(roomId) {
  const room = lastRooms.find((r) => r.roomId === roomId);
  if (!room) {
    toast(t('rooms.gone'));
    return;
  }
  playlistDialog.open({ groups: lastGroups, files: lastFiles, target: { roomId, mediaIds: room.mediaIds || [room.mediaId] } });
}

async function addEpisodes(roomId, mediaIds, position) {
  const res = await api(`/api/admin/rooms/${roomId}/episodes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIds, position }),
  });
  const { added, skipped } = await res.json();
  toast(`${t('episodes.added', { count: added })}${skipped ? ` (${t('episodes.alreadyThere', { count: skipped })})` : ''}`);
  refresh({ silent: true });
}

async function createRoom(mediaIds) {
  const ids = Array.isArray(mediaIds) ? mediaIds : [mediaIds];
  const res = await api('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ids.length === 1 ? { mediaId: ids[0] } : { mediaIds: ids }),
  });
  const { roomId, token, resumedAt } = await res.json();
  const url = roomUrl(roomId, token);
  // The copied message: "Come watch with me <series and episode> on Sofacrew: <link>".
  const files = ids.map((id) => lastFiles.find((f) => f.mediaId === id)).filter(Boolean);
  const message = inviteMessage(files, url);
  const box = document.getElementById('room-link');
  box.hidden = false;
  box.innerHTML = `<span class="micro">${ids.length > 1 ? t('invite.boxTitleMany', { count: ids.length }) : t('invite.boxTitle')}</span><code>${escapeHtml(message)}</code>`;
  const copy = document.createElement('button');
  copy.className = 'primary';
  copy.textContent = t('invite.copy');
  copy.addEventListener('click', () => copyInvitation(message));
  const open = document.createElement('button');
  open.textContent = t('invite.open');
  open.addEventListener('click', () => window.open(url, '_blank'));
  box.append(copy, open);
  // Automatic copy on creation; the resume position, if there is one, is announced in
  // the same message (only one toast at a time).
  await copyInvitation(message, {
    notice: resumedAt
      ? t('invite.copiedResume', { time: formatDuration(resumedAt) })
      : t('invite.copiedPlain'),
  });
  refresh({ silent: true });
}

async function deleteMedia(mediaId) {
  if (!confirm(t('media.deleteConfirm'))) return;
  try {
    await api(`/api/admin/media/${mediaId}`, { method: 'DELETE' });
    toast(t('media.deleted'));
    refresh();
  } catch (err) {
    toast(err.message);
  }
}

async function closeRoom(roomId) {
  if (!confirm(t('rooms.closeConfirm'))) return;
  await api(`/api/admin/rooms/${roomId}`, { method: 'DELETE' });
  toast(t('rooms.closed'));
  refresh();
}

// Locks (nobody new gets in, those already here can come back) or reopens.
async function lockRoom(roomId, locked) {
  try {
    await api(`/api/admin/rooms/${roomId}/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked }),
    });
    toast(locked ? t('rooms.lockedToast') : t('rooms.reopened'));
  } catch (err) {
    toast(err.message);
  }
  refresh();
}

// Kicks a viewer: disconnects them, and that browser cannot come back. This is a
// measure against someone who should not have been there, not against a determined
// person (they can clear their browser storage): to close the door, locking the
// room remains the right move.
async function kickViewer(roomId, viewerId, name) {
  if (!confirm(t('rooms.kickConfirm', { name }))) return;
  try {
    await api(`/api/admin/rooms/${roomId}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewerId }),
    });
    toast(t('rooms.kicked', { name }));
  } catch (err) {
    toast(err.message);
  }
  refresh();
}

/* ------------------------------------------------------------------- cycle */

async function refresh({ silent = false } = {}) {
  try {
    const [filesPayload, rooms] = await Promise.all([
      api('/api/admin/files').then((r) => r.json()),
      api('/api/admin/rooms').then((r) => r.json()),
    ]);
    const { files, groups, queue } = filesPayload;

    document.getElementById('nav-count-media').textContent = files.length;
    document.getElementById('nav-count-rooms').textContent = rooms.length;
    document.getElementById('stat-disk').textContent =
      formatBytes(files.reduce((sum, f) => sum + (f.manifest?.diskBytes || 0), 0));
    document.getElementById('stat-viewers').textContent = rooms.reduce((sum, r) => sum + r.viewers, 0);
    document.getElementById('stat-host').textContent = location.host;

    renderQueue(queue);
    renderLibrary(files, groups);
    renderRooms(rooms);
  } catch (err) {
    if (!silent && err.message !== 'unauthorized') toast(t('error.prefix', { message: err.message }));
  }
}

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    currentView = item.dataset.view;
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n === item));
    document.getElementById('view-library').hidden = currentView !== 'library';
    document.getElementById('view-rooms').hidden = currentView !== 'rooms';
    document.getElementById('view-title').textContent = currentView === 'library' ? t('nav.library') : t('nav.rooms');
    refresh({ silent: true });
  });
});

document.getElementById('refresh').addEventListener('click', () => refresh());

if (getPassword()) showApp();
else showGate();
