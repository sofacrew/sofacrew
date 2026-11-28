// Drawing of the profile badges: an ink-coloured disc, a border in the chosen
// colour and, in the centre, either a drawn icon or the two letters of the name.
// The icons (avatarShapes.js) are simple, generic shapes, no existing character,
// drawn for Sofacrew. They are constants: nothing that comes from another viewer is
// ever interpreted as HTML (the name goes through textContent, the colour and the
// icon through fixed lists).
import { ringOf, defaultColorId, initialsOf, PROFILE_ICON_IDS } from './profile.js';
import { ICON_SHAPES } from './avatarShapes.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// A single icon drawing (profile picker grid), at the wanted size.
export function createIconGlyph(iconId, size = 24) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  if (PROFILE_ICON_IDS.has(iconId) && ICON_SHAPES[iconId]) svg.innerHTML = ICON_SHAPES[iconId]; // constant of this file, never external data
  return svg;
}

// Full badge. name: plain text; color: colour id (unknown or missing: the default
// colour for the name); icon: id or null (two letters). imageUrl: the viewer's
// custom image (room URL or local image), which takes the icon's place; if it does
// not load, the badge falls back to the icon or the letters.
export function createAvatar({ name = '', color = null, icon = null, imageUrl = null, size = 28 } = {}) {
  const span = document.createElement('span');
  span.className = 'avatar';
  span.style.setProperty('--ring', ringOf(color) ?? ringOf(defaultColorId(name)));
  span.style.width = `${size}px`;
  span.style.height = `${size}px`;
  const fallback = () => {
    if (icon && PROFILE_ICON_IDS.has(icon)) return createIconGlyph(icon, Math.round(size * 0.64));
    const letters = document.createElement('span');
    letters.className = 'avatar-letters';
    letters.style.fontSize = `${Math.max(9, Math.round(size * 0.36))}px`;
    letters.textContent = initialsOf(name);
    return letters;
  };
  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'avatar-img';
    img.alt = '';
    img.addEventListener('error', () => span.replaceChildren(fallback()));
    img.src = imageUrl;
    span.append(img);
  } else {
    span.append(fallback());
  }
  return span;
}
