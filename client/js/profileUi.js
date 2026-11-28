// Small "Your profile" window under the name, at the top of the page: border colour,
// icon or custom image. The choice is remembered in the browser (key
// `sofacrew:profile`, and `sofacrew:avatar` for the image) and announced to the room by
// the `hello` message; the name itself stays managed by the page (field in this
// window). Nothing is interpreted as HTML.
import { PROFILE_COLORS, PROFILE_ICON_GROUPS, sanitizeProfile, defaultColorId, initialsOf } from './profile.js';
import { createAvatar, createIconGlyph } from './avatars.js';
import { t } from './i18n.js';

export const PROFILE_KEY = 'sofacrew:profile';

export function loadProfile(storage) {
  try {
    return sanitizeProfile(JSON.parse(storage.getItem(PROFILE_KEY) || 'null'));
  } catch {
    return sanitizeProfile(null); // storage unavailable or unreadable: default profile
  }
}

function saveProfile(storage, profile) {
  try { storage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch { /* storage unavailable: holds for this session */ }
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

// els: { button, avatarSlot, nameLabel, pop, preview, colors, tabs, icons }
// getName: the current name; onChange(profile): called on each choice.
// avatar: { get(): local URL of the custom image or null, async pick(file): shrinks and
//   sends the image (throws an Error with a sentence to display), remove(): forgets it }.
export function createProfileUi({ storage, getName, onChange, els, avatar }) {
  let profile = loadProfile(storage);
  let activeTab = 'letters';
  let imageMessage = '';
  let busy = false;

  const effective = () => {
    const name = getName();
    return { name, color: profile.color ?? defaultColorId(name), icon: profile.icon, imageUrl: avatar?.get() ?? null };
  };

  function renderButton() {
    const { name, color, icon, imageUrl } = effective();
    els.avatarSlot.replaceChildren(createAvatar({ name, color, icon, imageUrl, size: 22 }));
    els.nameLabel.textContent = name;
  }

  function renderImageTab() {
    const { name, color, imageUrl } = effective();
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.hidden = true;
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) pickFile(file);
    });

    const choose = el('button', imageUrl ? 'pp-btn' : 'pp-btn pp-choose', imageUrl ? t('profile.image.change') : t('profile.image.choose'));
    choose.type = 'button';
    choose.disabled = busy;
    choose.addEventListener('click', () => input.click());

    const rows = [];
    if (imageUrl) {
      const current = el('div', 'pp-image-current');
      const remove = el('button', 'pp-btn pp-ghost', t('profile.image.remove'));
      remove.type = 'button';
      remove.disabled = busy;
      remove.addEventListener('click', () => {
        avatar.remove();
        imageMessage = '';
        profile = { ...profile };
        renderButton();
        renderPopover();
        onChange(profile);
      });
      current.append(createAvatar({ name, color, imageUrl, size: 64 }), el('div', 'pp-image-actions'));
      current.lastChild.append(choose, remove);
      rows.push(current);
    } else {
      rows.push(choose);
    }
    rows.push(el('p', 'pp-hint', busy ? t('profile.image.busy') : t('profile.image.hint')));
    if (imageMessage) {
      const error = el('p', 'pp-error', imageMessage);
      error.setAttribute('role', 'alert');
      rows.push(error);
    }
    els.icons.className = 'pp-image';
    els.icons.replaceChildren(...rows, input);
  }

  function renderPopover() {
    const { name, color, icon, imageUrl } = effective();
    els.preview.replaceChildren(createAvatar({ name, color, icon, imageUrl, size: 46 }));

    const auto = el('button', `pp-auto${profile.color === null ? ' selected' : ''}`, t('profile.auto'));
    auto.type = 'button';
    auto.title = t('profile.autoTitle');
    auto.setAttribute('aria-pressed', String(profile.color === null));
    auto.addEventListener('click', () => commit({ color: null }));
    const swatches = PROFILE_COLORS.map((c) => {
      const b = el('button', `pp-swatch${profile.color === c.id ? ' selected' : ''}`);
      b.type = 'button';
      b.style.background = c.ring;
      b.title = t(`profile.color.${c.id}`);
      b.setAttribute('aria-label', t('profile.borderAria', { label: t(`profile.color.${c.id}`) }));
      b.setAttribute('aria-pressed', String(profile.color === c.id));
      b.addEventListener('click', () => commit({ color: c.id }));
      return b;
    });
    els.colors.replaceChildren(...swatches, auto);

    const tabs = [
      { id: 'letters', label: t('profile.tab.letters') },
      ...PROFILE_ICON_GROUPS.map((g) => ({ id: g.id, label: t(`profile.group.${g.id}`) })),
      { id: 'image', label: t('profile.tab.image') },
    ];
    els.tabs.replaceChildren(...tabs.map((tab) => {
      const b = el('button', `pp-tab${tab.id === activeTab ? ' selected' : ''}`, tab.label);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(tab.id === activeTab));
      b.addEventListener('click', () => { activeTab = tab.id; imageMessage = ''; renderPopover(); });
      return b;
    }));

    if (activeTab === 'image') {
      renderImageTab();
      return;
    }
    els.icons.className = 'pp-icons';
    // Without a custom image, "letters" and the icons are exclusive choices; with an
    // image, none is ticked (the image takes the place), and choosing one removes it.
    const noImage = !imageUrl;
    if (activeTab === 'letters') {
      const selected = noImage && profile.icon === null;
      const b = el('button', `pp-icon pp-letters${selected ? ' selected' : ''}`);
      b.type = 'button';
      b.title = t('profile.lettersTitle');
      b.setAttribute('aria-pressed', String(selected));
      b.append(el('span', 'pp-letters-text', initialsOf(name)), el('span', 'pp-letters-hint', t('profile.lettersHint')));
      b.addEventListener('click', () => commit({ icon: null }));
      els.icons.replaceChildren(b);
    } else {
      const group = PROFILE_ICON_GROUPS.find((g) => g.id === activeTab);
      els.icons.replaceChildren(...group.icons.map((i) => {
        const selected = noImage && profile.icon === i.id;
        const b = el('button', `pp-icon${selected ? ' selected' : ''}`);
        b.type = 'button';
        b.title = t(`profile.icon.${i.id}`);
        b.setAttribute('aria-label', t(`profile.icon.${i.id}`));
        b.setAttribute('aria-pressed', String(selected));
        b.append(createIconGlyph(i.id, 24));
        b.addEventListener('click', () => commit({ icon: i.id }));
        return b;
      }));
    }
  }

  // Choosing an icon or the letters replaces the custom image (one choice at a time);
  // changing the border colour does not (the border surrounds the image).
  function commit(patch) {
    if ('icon' in patch && avatar?.get()) avatar.remove();
    profile = { ...profile, ...patch };
    saveProfile(storage, profile);
    renderButton();
    renderPopover();
    onChange(profile);
  }

  async function pickFile(file) {
    busy = true;
    imageMessage = '';
    renderPopover();
    try {
      await avatar.pick(file);
      profile = { ...profile, icon: null };
      saveProfile(storage, profile);
    } catch (err) {
      imageMessage = err?.message || t('profile.image.failed');
    }
    busy = false;
    renderButton();
    renderPopover();
    onChange(profile);
  }

  function open() {
    // The starting tab is the image's, or the current icon's.
    const group = PROFILE_ICON_GROUPS.find((g) => g.icons.some((i) => i.id === profile.icon));
    activeTab = avatar?.get() ? 'image' : (group ? group.id : 'letters');
    imageMessage = '';
    renderPopover();
    els.pop.hidden = false;
    els.button.setAttribute('aria-expanded', 'true');
  }

  function close() {
    els.pop.hidden = true;
    els.button.setAttribute('aria-expanded', 'false');
  }

  els.button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (els.pop.hidden) open(); else close();
  });
  document.addEventListener('click', (event) => {
    // composedPath and not event.target: a click inside the window redraws its content,
    // so the clicked button is no longer in the page when this code runs and the window
    // would close by itself.
    const path = event.composedPath();
    if (!els.pop.hidden && !path.includes(els.pop) && !path.includes(els.button)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.pop.hidden) {
      close();
      els.button.focus();
    }
  }, true);

  renderButton();

  return {
    // The name changed: the two letters and the default colour follow.
    refresh() { renderButton(); if (!els.pop.hidden) renderPopover(); },
    get profile() { return { ...profile }; },
  };
}
