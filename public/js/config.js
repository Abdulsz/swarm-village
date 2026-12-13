export const TW = 64, TH = 32;           // iso cell size in px
export const R = 26;                      // map half-size in cells
export const iso = (gx, gy) => ({ x: (gx - gy) * TW / 2, y: (gx + gy) * TH / 2 });
export const unIso = (x, y) => ({ gx: x / TW + y / TH, gy: y / TH - x / TW });

export const HEROES = {
  paladin:      { name: 'Paladin',      guild: 'barracks',   color: '#5b8cff' },
  ranger:       { name: 'Ranger',       guild: 'lodge',      color: '#59c36a' },
  alchemist:    { name: 'Alchemist',    guild: 'apothecary', color: '#b06cff' },
  engineer:     { name: 'Engineer',     guild: 'workshop',   color: '#ffb23d' },
  wizard:       { name: 'Wizard',       guild: 'magetower',  color: '#6d7bff' },
  smith:        { name: 'Smith',        guild: 'forge',      color: '#ff7a4d' },
  scout:        { name: 'Scout',        guild: 'outpost',    color: '#3fd0c0' },
  bard:         { name: 'Bard',         guild: 'stage',      color: '#ff6fb1' },
  monk:         { name: 'Monk',         guild: 'library',    color: '#ffb547' },
  druid:        { name: 'Druid',        guild: 'lodge',      color: '#7bd35a' },
  valkyrie:     { name: 'Valkyrie',     guild: 'barracks',   color: '#9fd2ff' },
  captain:      { name: 'Captain',      guild: 'workshop',   color: '#ff5e5e' },
  viking:       { name: 'Viking',       guild: 'forge',      color: '#e0a060' },
  sorceress:    { name: 'Sorceress',    guild: 'apothecary', color: '#ff5470' },
  rogue:        { name: 'Rogue',        guild: 'outpost',    color: '#9a7bff' },
  cleric:       { name: 'Cleric',       guild: 'library',    color: '#ffe08a' },
  cartographer: { name: 'Cartographer', guild: 'outpost',    color: '#d9b07a' },
  astronomer:   { name: 'Astronomer',   guild: 'magetower',  color: '#7fa8ff' },
};

export const CAT = {
  scout:     { icon: 'scout',     label: 'Scouting',   verb: 'is scouting',  color: 0x9fe3ff },
  forge:     { icon: 'forge',     label: 'Forging',    verb: 'is forging',   color: 0xffa23a },
  brew:      { icon: 'brew',      label: 'Brewing',    verb: 'is brewing',   color: 0x9be86b },
  messenger: { icon: 'messenger', label: 'Messenger',  verb: 'sent word to', color: 0xffffff },
  summon:    { icon: 'summon',    label: 'Summoning',  verb: 'summons',      color: 0xffd34d },
  trade:     { icon: 'trade',     label: 'Trading',    verb: 'is trading',   color: 0xffd34d },
  tinker:    { icon: 'tinker',    label: 'Tinkering',  verb: 'is tinkering', color: 0xd0d0d0 },
};

export const niceType = (t = 'agent') => {
  if (t.includes(':')) t = t.split(':').pop();
  return t.replace(/[-_]/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
};
export const heroTitle = (a) => `${a.name || 'Unnamed'} the ${HEROES[a.avatar]?.name || 'Hero'}`;

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
