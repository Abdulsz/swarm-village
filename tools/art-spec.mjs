// Art direction + every sprite sheet the village uses.
export const STYLE =
  'Premium stylized 3D-rendered fantasy strategy game art in the quality of a high-budget mobile game: hand-painted textures, ' +
  'chunky rounded proportions with slightly exaggerated shapes, soft warm late-morning sunlight from the upper left, gentle ambient occlusion, ' +
  'subtle rim light, rich saturated but harmonious colors, crisp clean silhouettes, highly detailed and polished. ' +
  'Isometric three-quarter top-down camera at about 35 degrees elevation, every object viewed from its front-left corner. ' +
  'Plain flat solid light grey background, no ground plane, no grass base, no cast shadows on the background, no text, no letters, no labels, no UI, no watermark.';

export const CHAR_STYLE =
  'Premium stylized 3D-rendered fantasy strategy game character art in the quality of a high-budget mobile game: hand-painted textures, ' +
  'chibi-heroic proportions (large head, sturdy body), expressive friendly faces, soft warm sunlight from the upper left, subtle rim light, ' +
  'rich saturated harmonious colors, crisp clean silhouettes, highly detailed and polished. Each character full body, standing, ' +
  'seen from slightly above, body turned three-quarters toward the viewer\'s left. ' +
  'Plain flat solid light grey background, no ground, no cast shadows, no text, no letters, no labels, no watermark.';

export const ICON_STYLE =
  'Premium fantasy mobile game UI icons: glossy hand-painted 3D-rendered objects, bold readable shapes, warm lighting from the upper left, ' +
  'gold and rich colors, slight front three-quarter view, each icon a single object with no frame and no background plate. ' +
  'Plain flat solid light grey background, no text, no letters, no watermark.';

const grid = (c, r, n) =>
  `Arrange exactly ${n} separate objects in a strict ${c} by ${r} grid, each one centered in its own cell with generous empty space around it, ` +
  `nothing touching or crossing the cell borders, all drawn at the same consistent scale and camera angle. The objects, in reading order (left to right, top to bottom):`;

const list = (items) => items.map((s, i) => `${i + 1}) ${s}`).join(' ');

export const SHEETS = [
  {
    id: 'dolphins', group: 'animals', grid: [1, 3], aspect: '9:16',
    customStyle: 'Polished fantasy strategy game creature sprites, hand-painted 3D rendering, warm upper left light and cool rim light. ' +
      'Plain flat solid light grey background, no shadows on background, no text, no labels, no watermark.',
    names: ['dolphin_rise', 'dolphin', 'dolphin_dive'],
    prompt: 'Vertical animation sheet. Divide the canvas into THREE equal height rows with no drawn dividers. ' +
      'Center exactly ONE full-body bottlenose dolphin in each row, at the same scale, with clear margin all around each. ' +
      'All three are the SAME individual seen in side profile, facing RIGHT, slightly from above. ' +
      'Friendly but anatomically convincing, graceful long body, blue indigo back, sky blue sides, creamy white belly, ' +
      'a short smiling beak, small glossy dark eye, one swept dorsal fin, paired pectoral fins, horizontal forked tail flukes. ' +
      'Keep the main body horizontal in all three poses. Top third: streamline, tail nearly straight, fins swept back. ' +
      'Middle third: leaping, gracefully arched convex back, tail curves down, fins out. ' +
      'Bottom third: diving, beak bends down slightly, tail flicked up. No water, droplets, glow, speed lines or props.',
  },
  {
    id: 'citadel', group: 'buildings', grid: [1, 1], aspect: '1:1', style: 'world', names: ['citadel'],
    prompt: 'A single grand ancient citadel that serves as the town hall of a fantasy city: massive weathered honey-colored sandstone walls with carved reliefs, ' +
      'a tall central keep crowned by a blue-tiled dome with a golden spire, two round flanking towers with conical blue tile roofs, gilded trims, ' +
      'a great arched wooden gate with iron studs, warm glowing windows, golden banners, stone stairs at the front. Majestic, the centerpiece of the city.',
  },
  {
    id: 'city1', group: 'buildings', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel'],
    names: ['temple', 'tavern', 'library', 'watchtower'],
    items: [
      'an ancient marble temple with fluted columns, a triangular pediment and a weathered bronze-green roof, small braziers at the steps',
      'a cozy two-storey timber-framed tavern with a steep red tiled roof, a blank hanging wooden sign, barrels and a bench outside',
      'an ancient stone library with a small copper dome, tall arched windows and hanging blue scroll banners',
      'a tall round stone watchtower with a wooden lookout top and a red conical roof with a pennant',
    ],
  },
  {
    id: 'city2', group: 'buildings', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel', 'city1'],
    names: ['windmill', 'cottage', 'townhouse', 'well'],
    items: [
      'a stone windmill with a wooden cap and four large cloth sails',
      'a small stone cottage with a thick golden thatched roof, flower boxes and a round wooden door',
      'a narrow two-storey townhouse with cream plaster, dark timber beams and a terracotta roof with a chimney',
      'a round stone well with a little wooden shingle roof, a crank and a bucket',
    ],
  },
  {
    id: 'city3', group: 'buildings', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel', 'city1'],
    names: ['stall_red', 'stall_blue', 'ruins', 'fountain'],
    items: [
      'a wooden market stall with a red and cream striped awning, crates of colorful fruit and vegetables',
      'a wooden market stall with a blue and white striped awning, displaying pottery, rugs and spices',
      'ancient ruins: broken white marble columns and a crumbling arch overgrown with ivy and moss',
      'an ornate round stone fountain with a tiered basin, sparkling blue water and a small golden statue on top',
    ],
  },
  {
    id: 'guilds1', group: 'guilds', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel', 'city1'],
    names: ['forge', 'magetower', 'apothecary', 'workshop'],
    items: [
      'a blacksmith forge: stone building with an open front, glowing orange furnace, an anvil, a big stone chimney and a slate roof',
      'a slender wizard tower with a twisted purple tiled spire roof, star-shaped windows and small glowing crystals floating around the top',
      'an alchemist apothecary shop with green glass bottle windows, a bubbling cauldron outside, herb pots and a teal roof',
      'an inventor workshop with brass pipes, big cogs on the wall, a small wooden crane and an orange tiled roof',
    ],
  },
  {
    id: 'guilds2', group: 'guilds', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel', 'guilds1'],
    names: ['lodge', 'barracks', 'outpost', 'stage'],
    items: [
      'a ranger lodge: a sturdy log cabin with a mossy green roof, antlers over the door and an archery target beside it',
      'a stone paladin barracks chapel with blue banners, a shield emblem over the door and a small bell tower',
      'a scout outpost: a tall wooden lookout platform on stilts with a ladder, a spyglass on a tripod and colorful flags',
      'a small open-air bard theater stage with red velvet curtains, wooden steps, lanterns and a pink roof canopy',
    ],
  },
  {
    id: 'nature1', group: 'nature', grid: [3, 3], aspect: '1:1', style: 'world', ref: ['citadel'],
    names: ['oak', 'pine', 'birch', 'cherry', 'maple', 'willow', 'bush', 'bush_flower', 'pine_small'],
    items: [
      'a broad lush oak tree with a big rounded canopy', 'a tall dark green fir pine tree', 'a slender birch tree with white bark and light green leaves',
      'a pink cherry blossom tree', 'a fiery orange autumn maple tree', 'a graceful weeping willow tree',
      'a round green bush', 'a bush covered in pink and white flowers', 'a small young pine tree',
    ],
  },
  {
    id: 'nature2', group: 'nature', grid: [3, 3], aspect: '1:1', style: 'world', ref: ['citadel', 'nature1'],
    names: ['boulder', 'rocks', 'crystals', 'log', 'mushrooms', 'flowers', 'stump', 'haystack', 'crates'],
    items: [
      'a large mossy grey boulder', 'a cluster of small grey rocks', 'a cluster of glowing blue crystals growing from rock',
      'a fallen mossy log with small mushrooms', 'a cluster of red spotted mushrooms', 'a patch of colorful wildflowers',
      'a tree stump with an axe in it', 'a golden haystack', 'a stack of wooden crates and barrels',
    ],
  },
  {
    id: 'mountains', group: 'terrain', grid: [2, 2], aspect: '1:1', style: 'world', ref: ['citadel', 'nature1'],
    names: ['mountain_big', 'mountain_wide', 'cave', 'hill'],
    items: [
      'a large majestic rocky mountain peak with a snowy cap and a few pine trees on its lower slopes',
      'a wide rocky mountain ridge with two smaller peaks, grey and brown stone with green patches',
      'a rocky mountain cliff with a dark cave entrance lit by two torches, wooden support beams and a minecart track leading in',
      'a small grassy rocky hill with a couple of pine trees',
    ],
  },
  {
    id: 'heroes1', group: 'heroes', grid: [3, 3], aspect: '1:1', style: 'char', ref: ['citadel'],
    names: ['paladin', 'ranger', 'alchemist', 'engineer', 'wizard', 'smith', 'scout', 'bard', 'monk'],
    items: [
      'a paladin in shining steel armor with a blue tabard, gold trim and a red-plumed helmet, holding a sword and shield',
      'an elven ranger woman in a green hooded cloak with a longbow and quiver',
      'an alchemist with purple robes, brass goggles on the forehead, holding up a bubbling green potion',
      'a gnome engineer with a yellow hard hat, oversized wrench and tool belt',
      'an old wizard with a long white beard, tall starry blue hat and a glowing staff',
      'a stout dwarf blacksmith with a braided red beard, leather apron and a big hammer',
      'a nimble young scout in a teal bandana and leather vest holding a spyglass',
      'a cheerful bard with a feathered cap and colorful doublet playing a lute',
      'a calm monk in saffron robes holding a wooden staff',
    ],
  },
  {
    id: 'heroes2', group: 'heroes', grid: [3, 3], aspect: '1:1', style: 'char', ref: ['heroes1'],
    names: ['druid', 'valkyrie', 'captain', 'viking', 'sorceress', 'rogue', 'cleric', 'cartographer', 'astronomer'],
    items: [
      'a druid with antler headdress, leafy green cloak and a gnarled staff with vines',
      'a valkyrie warrior woman with a winged silver helmet, braided golden hair and a spear',
      'a swashbuckling sky-ship captain with a tricorn hat, long red coat and a brass compass',
      'a burly viking warrior with a horned helmet, fur cloak and round wooden shield',
      'a sorceress in crimson and gold robes with a small fireball floating above her hand',
      'a hooded rogue in dark purple leather with twin daggers',
      'a kind cleric healer in white and gold robes holding a glowing holy book',
      'a cartographer with round spectacles carrying a large rolled map and a quill',
      'an astronomer in a midnight blue robe covered in stars carrying a brass telescope',
    ],
  },
  {
    id: 'villagers', group: 'villagers', grid: [3, 3], aspect: '1:1', style: 'char', ref: ['heroes1'],
    names: ['farmer', 'merchant', 'baker', 'child', 'elder', 'guard', 'fisher', 'water_carrier', 'lumberjack'],
    items: [
      'a farmer in a straw hat and overalls carrying a pitchfork',
      'a plump merchant in rich velvet clothes holding a coin pouch',
      'a baker with a white apron carrying a basket of bread loaves',
      'a happy village child running with a small wooden toy sword',
      'an elderly villager with a walking cane and a shawl',
      'a town guard in a simple helmet and tunic holding a spear',
      'a fisherman with a fishing rod over his shoulder and a fish in his hand',
      'a village woman carrying two clay water jugs',
      'a lumberjack in a plaid shirt with an axe on his shoulder',
    ],
  },
  {
    id: 'animals', group: 'animals', grid: [3, 3], aspect: '1:1', style: 'char', ref: ['heroes1'],
    names: ['sheep', 'cow', 'chicken', 'horse', 'pig', 'deer', 'fox', 'dog', 'cat'],
    items: [
      'a fluffy white sheep', 'a brown and white spotted cow', 'a plump white chicken',
      'a chestnut horse', 'a pink pig', 'a graceful deer with antlers',
      'a red fox', 'a friendly golden dog', 'an orange tabby cat',
    ],
  },
  {
    id: 'icons', group: 'icons', grid: [3, 3], aspect: '1:1', style: 'icon',
    names: ['scout', 'forge', 'brew', 'messenger', 'summon', 'trade', 'tinker', 'trophy', 'scroll'],
    items: [
      'a brass spyglass', 'a blacksmith hammer striking a glowing anvil', 'a round glass potion flask with bubbling green liquid',
      'a white dove carrying a sealed letter', 'a golden war horn', 'a pile of shiny gold coins',
      'a brass cog gear with a wrench', 'a golden trophy cup with a ruby', 'a rolled parchment scroll with a red wax seal',
    ],
  },
];

export function buildPrompt(sheet) {
  const style = sheet.customStyle || (sheet.style === 'char' ? CHAR_STYLE : sheet.style === 'icon' ? ICON_STYLE : STYLE);
  const refNote = sheet.ref?.length
    ? 'Match the exact art style, rendering quality, lighting direction, color palette and camera angle of the reference image(s); do not copy their objects. '
    : '';
  const body = sheet.items ? `${grid(sheet.grid[0], sheet.grid[1], sheet.items.length)} ${list(sheet.items)}` : sheet.prompt;
  return `${refNote}${style} ${body}`;
}
