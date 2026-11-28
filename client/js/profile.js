// A viewer's profile: a border colour and an icon, chosen from FIXED lists. Pure
// module, shared between the page (which draws) and the server (which validates what
// a browser sends it): a single source of identifiers, so no gap is possible between
// what the interface offers and what the server accepts. No free-form colour or icon
// ever circulates.

// Display names are not stored here: they are translated in locales/*.js under
// 'profile.color.<id>', 'profile.group.<id>' and 'profile.icon.<id>' (a test checks that
// every identifier has one in every language).
export const PROFILE_COLORS = [
  { id: 'copper', ring: '#e08348' },
  { id: 'steel', ring: '#6aa6e8' },
  { id: 'mint', ring: '#5fcf8b' },
  { id: 'lilac', ring: '#b69be8' },
  { id: 'pink', ring: '#e879a6' },
  { id: 'amber', ring: '#e8c24a' },
  { id: 'cyan', ring: '#4fc6d6' },
  { id: 'slate', ring: '#99a2b0' },
];

// The default two letters are not an icon: they are the absence of an icon (null).
export const PROFILE_ICON_GROUPS = [
  {
    id: 'animals',
    icons: [
      { id: 'cat' }, { id: 'fox' }, { id: 'owl' }, { id: 'panda' },
      { id: 'rabbit' }, { id: 'frog' }, { id: 'octopus' }, { id: 'bear' },
      { id: 'wolf' }, { id: 'lion' }, { id: 'shark' }, { id: 'turtle' },
      { id: 'penguin' }, { id: 'monkey' }, { id: 'bat' }, { id: 'butterfly' },
      { id: 'deer' }, { id: 'elephant' }, { id: 'crab' }, { id: 'whale' },
      { id: 'spider' }, { id: 'pig' }, { id: 'duck' }, { id: 'fish' },
    ],
  },
  {
    id: 'adventure',
    icons: [
      { id: 'ninja' }, { id: 'mage' }, { id: 'knight' }, { id: 'robot' },
      { id: 'ghost' }, { id: 'slime' }, { id: 'oni' }, { id: 'pirate' },
      { id: 'dragon' }, { id: 'orc' }, { id: 'elf' }, { id: 'dwarf' },
      { id: 'zombie' }, { id: 'viking' }, { id: 'vampire' }, { id: 'astronaut' },
      { id: 'samurai' }, { id: 'archer' }, { id: 'thief' }, { id: 'witch' },
      { id: 'skeleton' }, { id: 'cyborg' }, { id: 'golem' }, { id: 'angel' },
      { id: 'paladin' }, { id: 'barbarian' }, { id: 'necromancer' }, { id: 'druid' },
      { id: 'assassin' }, { id: 'captain' }, { id: 'cowboy' }, { id: 'detective' },
      { id: 'monk' }, { id: 'pharaoh' }, { id: 'goblin' }, { id: 'troll' },
      { id: 'cyclops' }, { id: 'minotaur' }, { id: 'fairy' }, { id: 'unicorn' },
      { id: 'yeti' }, { id: 'mummy' }, { id: 'alien' }, { id: 'android' },
      { id: 'pilot' }, { id: 'soldier' }, { id: 'king' }, { id: 'jester' },
    ],
  },
  {
    id: 'objects',
    icons: [
      { id: 'gamepad' }, { id: 'joystick' }, { id: 'd20' }, { id: 'sword' },
      { id: 'shield' }, { id: 'potion' }, { id: 'chest' }, { id: 'gem' },
      { id: 'crown' }, { id: 'bomb' }, { id: 'key' }, { id: 'coin' },
      { id: 'trophy' }, { id: 'helmet' }, { id: 'crosshair' }, { id: 'spellbook' },
      { id: 'axe' }, { id: 'bow' }, { id: 'hammer' }, { id: 'dagger' },
      { id: 'wand' }, { id: 'crystal_ball' }, { id: 'scroll' }, { id: 'treasure_map' },
      { id: 'compass' }, { id: 'lantern' }, { id: 'torch' }, { id: 'pouch' },
      { id: 'ring' }, { id: 'amulet' }, { id: 'crossed_swords' }, { id: 'quiver' },
      { id: 'handheld' }, { id: 'cartridge' }, { id: 'floppy' }, { id: 'd6' },
      { id: 'playing_card' }, { id: 'pawn' }, { id: 'puzzle' }, { id: 'rocket' },
    ],
  },
  {
    id: 'symbols',
    icons: [
      { id: 'star' }, { id: 'lightning' }, { id: 'flame' }, { id: 'moon' },
      { id: 'sun' }, { id: 'heart' }, { id: 'snowflake' }, { id: 'clover' },
      { id: 'cloud' }, { id: 'rainbow' }, { id: 'leaf' }, { id: 'anchor' },
      { id: 'feather' }, { id: 'planet' }, { id: 'music_note' }, { id: 'yin_yang' },
    ],
  },
];

export const PROFILE_COLOR_IDS = new Set(PROFILE_COLORS.map((c) => c.id));
export const PROFILE_ICON_IDS = new Set(PROFILE_ICON_GROUPS.flatMap((g) => g.icons.map((i) => i.id)));

export const ringOf = (colorId) => PROFILE_COLORS.find((c) => c.id === colorId)?.ring ?? null;

// Colour chosen by default from the name (FNV-1a): two viewers with different names
// almost always get two different colours without having chosen anything, and the
// same colour for everyone (the computation is identical here and on the server).
export function defaultColorId(name) {
  let hash = 0x811c9dc5;
  for (const ch of String(name ?? '')) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return PROFILE_COLORS[hash % PROFILE_COLORS.length].id;
}

// What the browser sends: never trustworthy. An unknown identifier, of another type
// or missing gives null (default colour, two letters).
export function sanitizeProfile(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    color: typeof source.color === 'string' && PROFILE_COLOR_IDS.has(source.color) ? source.color : null,
    icon: typeof source.icon === 'string' && PROFILE_ICON_IDS.has(source.icon) ? source.icon : null,
  };
}

// A viewer's effective profile: always a concrete colour.
export function resolveProfile(name, raw) {
  const { color, icon } = sanitizeProfile(raw);
  return { color: color ?? defaultColorId(name), icon };
}

// Two letters for the badge: initials of the first two words, or the first two
// letters of a single word. "Guest 482" (default name) gives "GU", not "G4". Counted
// in real characters: an emoji is never cut in two.
export function initialsOf(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = (word) => [...word];
  const second = words[1];
  if (second && /^\p{L}/u.test(second)) {
    return (letters(words[0])[0] + letters(second)[0]).toUpperCase();
  }
  return letters(words[0]).slice(0, 2).join('').toUpperCase();
}
