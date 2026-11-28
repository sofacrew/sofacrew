// Console "Playlist" dialog: on the left the ready episodes, grouped by series, with a
// checkbox each (and one per series); on the right the order in which the room chains
// them, which can be changed with the arrows. The ordering logic is in playlist.js
// (pure, tested); here there is only display. Every text comes from file names: never
// interpreted as HTML.
//
// Two uses of the same dialog: CREATE a room (default), or ADD episodes to a running
// room (open({ target })): those already in it are greyed out, and you choose to put
// them at the end or right after the current episode.
import {
  toggleEpisode, toggleMany, removeEpisode, moveEpisode, pruneUnavailable,
  nextUnwatchedPerSeries, playlistDuration, seriesCount, formatTotal,
} from './playlist.js';
import { episodeLabel } from './invite.js';
import { t } from './i18n.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

// elements: { dialog, library, order, summary, create, next, clear, cancel }
//   and, for add mode: { title, sub, orderHead, position } (optional).
// showPoster(img, hash): shows a series poster (see admin.js);
// onCreate(ids): creates the room with the episodes in the chosen order;
// onAdd(ids, { position, target }): adds these episodes to the room `target`.
export function createPlaylistDialog({ elements, showPoster = () => {}, onCreate, onAdd = async () => {} }) {
  const { dialog, library, order: orderList, summary, create, next, clear, cancel } = elements;
  const { title, sub, orderHead, position } = elements;
  const defaults = {
    title: () => t('playlist.title'),
    sub: () => t('playlist.sub'),
    orderHead: () => t('playlist.orderHead'),
  };
  let groups = [];
  let filesById = new Map();
  let order = [];
  let target = null; // { roomId, mediaIds } in add mode, otherwise null
  let existing = new Set(); // episodes already in the target room
  let episodeBoxes = new Map(); // mediaId -> checkbox
  let groupBoxes = []; // [{ box, ids }]

  // Episodes that can still be chosen: ready, and not already in the target room.
  const readyIds = () => groups.flatMap((g) => g.mediaIds).filter((id) => filesById.get(id)?.encoded && !existing.has(id));

  // Short name of an episode in the room order: "Moonfall S01E07".
  function shortName(file) {
    const label = episodeLabel(file);
    if (file.series) return label ? `${file.series} ${label}` : file.series;
    return file.manifest?.title || file.fileName;
  }

  function buildLibrary() {
    episodeBoxes = new Map();
    groupBoxes = [];
    const blocks = [];
    for (const group of groups) {
      const ready = group.mediaIds.filter((id) => filesById.get(id)?.encoded);
      if (ready.length === 0) continue;
      const selectable = ready.filter((id) => !existing.has(id));

      const block = el('div', 'pl-group');
      const head = el('label', 'pl-group-head');
      const groupBox = el('input');
      groupBox.type = 'checkbox';
      groupBox.disabled = selectable.length === 0;
      groupBox.setAttribute('aria-label', t('playlist.tickAll', { title: group.title }));
      groupBox.addEventListener('change', () => { order = toggleMany(order, selectable); sync(); });
      head.append(groupBox);
      if (group.poster) {
        const poster = el('img', 'group-poster');
        poster.alt = '';
        poster.hidden = true;
        showPoster(poster, group.poster);
        head.append(poster);
      }
      head.append(el('span', 'pl-group-title', group.title), el('span', 'mono pl-count', t('playlist.readyCount', { count: ready.length })));
      block.append(head);
      if (selectable.length > 0) groupBoxes.push({ box: groupBox, ids: selectable });

      for (const id of ready) {
        const file = filesById.get(id);
        const inRoom = existing.has(id);
        const row = el('label', `pl-item${file.watched ? ' seen' : ''}${inRoom ? ' in-room' : ''}`);
        const box = el('input');
        box.type = 'checkbox';
        box.disabled = inRoom;
        if (!inRoom) {
          box.addEventListener('change', () => { order = toggleEpisode(order, id); sync(); });
          episodeBoxes.set(id, box);
        }
        row.append(box, el('span', 'ep-label', episodeLabel(file) || '·'), el('span', 'name', file.manifest?.title || file.fileName));
        if (inRoom) row.append(el('span', 'tag', t('playlist.inRoom')));
        else if (file.watched) row.append(el('span', 'tag', t('row.watched')));
        else if (file.isNew) row.append(el('span', 'tag accent', t('playlist.new')));
        block.append(row);
      }
      blocks.push(block);
    }
    if (blocks.length === 0) {
      library.replaceChildren(el('p', 'pl-empty', t('playlist.noneReady')));
    } else {
      library.replaceChildren(...blocks);
    }
  }

  function renderOrder(focus) {
    const items = order.map((id, index) => {
      const file = filesById.get(id);
      const li = el('li', 'pl-order-item');
      li.dataset.id = id;
      const seconds = Number(file?.manifest?.durationSeconds);
      li.append(
        el('span', 'mono pl-rank', String(index + 1)),
        el('span', 'pl-order-name', file ? shortName(file) : id),
        el('span', 'mono pl-dur', Number.isFinite(seconds) && seconds > 0 ? formatTotal(seconds) : ''),
      );
      const buttons = [
        ['up', '▲', t('playlist.moveUp'), index === 0],
        ['down', '▼', t('playlist.moveDown'), index === order.length - 1],
        ['remove', '✕', t('playlist.remove'), false],
      ].map(([act, glyph, label, disabled]) => {
        const b = el('button', 'pl-btn ghost', glyph);
        b.type = 'button';
        b.dataset.act = act;
        b.title = label;
        b.setAttribute('aria-label', `${label}: ${file ? shortName(file) : id}`);
        b.disabled = disabled;
        b.addEventListener('click', () => {
          if (act === 'up') order = moveEpisode(order, id, -1);
          else if (act === 'down') order = moveEpisode(order, id, 1);
          else order = removeEpisode(order, id);
          sync({ id, act: act === 'remove' ? null : act });
        });
        return b;
      });
      li.append(...buttons);
      return li;
    });
    if (items.length === 0) {
      orderList.replaceChildren(el('li', 'pl-empty', t('playlist.orderEmpty')));
    } else {
      orderList.replaceChildren(...items);
    }
    if (focus?.act) {
      const button = orderList.querySelector(`[data-id="${CSS.escape(focus.id)}"] [data-act="${focus.act}"]:not(:disabled)`)
        || orderList.querySelector(`[data-id="${CSS.escape(focus.id)}"] [data-act]:not(:disabled)`);
      button?.focus();
    }
  }

  // Brings the display back in line with the order: checkboxes, summary, create button.
  function sync(focus) {
    const chosen = new Set(order);
    for (const [id, box] of episodeBoxes) box.checked = chosen.has(id);
    for (const { box, ids } of groupBoxes) {
      const count = ids.filter((id) => chosen.has(id)).length;
      box.checked = ids.length > 0 && count === ids.length;
      box.indeterminate = count > 0 && count < ids.length;
    }
    renderOrder(focus);
    const n = order.length;
    if (n === 0) {
      summary.textContent = '';
    } else {
      const series = seriesCount(order, filesById);
      summary.textContent = `${t('playlist.summaryEpisodes', { count: n })} · ${formatTotal(playlistDuration(order, filesById))} · ${t('playlist.summarySeries', { count: series })}`;
    }
    if (target) create.textContent = n > 1 ? t('playlist.addMany', { count: n }) : t('playlist.addOne');
    else create.textContent = n > 1 ? t('playlist.createMany', { count: n }) : t('playlist.createOne');
    create.disabled = n === 0;
  }

  next.addEventListener('click', () => {
    // Adds, after what is already ticked, the next unwatched episode of each series
    // (except those the room already has).
    let merged = order;
    for (const id of nextUnwatchedPerSeries(groups, filesById)) {
      if (!merged.includes(id) && !existing.has(id)) merged = toggleEpisode(merged, id);
    }
    order = merged;
    sync();
  });
  clear.addEventListener('click', () => { order = []; sync(); });
  cancel.addEventListener('click', () => dialog.close());
  create.addEventListener('click', async () => {
    // A cache deleted or re-encoded while the dialog was open: it is dropped.
    const ids = pruneUnavailable(order, new Set(readyIds()));
    if (ids.length === 0) return;
    const adding = target;
    const chosenPosition = position?.querySelector('input[name="pl-position"]:checked')?.value === 'next' ? 'next' : 'end';
    dialog.close();
    if (adding) await onAdd(ids, { position: chosenPosition, target: adding });
    else await onCreate(ids);
  });

  // Texts and choices specific to each use of the dialog.
  function applyMode() {
    if (target) {
      if (title) title.textContent = t('playlist.addTitle');
      if (sub) sub.textContent = t('playlist.addSub');
      if (orderHead) orderHead.textContent = t('playlist.addOrderHead');
    } else {
      if (title) title.textContent = defaults.title();
      if (sub) sub.textContent = defaults.sub();
      if (orderHead) orderHead.textContent = defaults.orderHead();
    }
    if (position) {
      position.hidden = !target;
      const first = position.querySelector('input[value="end"]');
      if (first) first.checked = true;
    }
  }

  return {
    // groups: [{ key, title, mediaIds, poster }] in the console's order;
    // files: all the console's files; target: { roomId, mediaIds } to add to a running
    // room (mediaIds: its current episodes), absent when creating.
    open({ groups: nextGroups, files, target: nextTarget = null }) {
      groups = nextGroups;
      filesById = new Map(files.map((f) => [f.mediaId, f]));
      order = [];
      target = nextTarget;
      existing = new Set(nextTarget?.mediaIds ?? []);
      applyMode();
      buildLibrary();
      sync();
      dialog.showModal();
    },
  };
}
