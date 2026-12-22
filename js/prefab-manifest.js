// Lightweight prefab metadata manifest for the level editor: category colors,
// searchable tags, descriptions and procedurally drawn palette thumbnails.
// Keeps the palette useful as the catalog grows (currently 152 leaves) without
// changing the prefab builder API.

export const PREFAB_CATEGORY_META = {
  buildings: { label: 'Buildings', color: '#c99a55', glyph: 'BLD' },
  structures: { label: 'Structures', color: '#9d968a', glyph: 'STR' },
  tunnels: { label: 'Tunnels', color: '#7f9165', glyph: 'TUN' },
  interior: { label: 'Interior', color: '#b48655', glyph: 'INT' },
  props: { label: 'Props', color: '#a8774f', glyph: 'PRP' },
  traversal: { label: 'Traversal', color: '#a05cff', glyph: 'TRV' },
  pickups: { label: 'Pickups', color: '#7fd88a', glyph: 'PCK' },
};

const TOKEN_TAGS = {
  house: ['house', 'home', 'roof', 'climb', 'town'],
  timber: ['timber', 'medieval', 'house'],
  stone: ['stone', 'house'],
  stone2: ['stone', 'house', 'weathered'],
  wood: ['wood', 'house'],
  longhouse: ['longhouse', 'hall', 'house', 'village'],
  townhouse: ['townhouse', 'tall', 'house', 'urban'],
  manor: ['manor', 'noble', 'house', 'large'],
  hovel: ['hovel', 'poor', 'small', 'house'],
  cottage: ['cottage', 'thatched', 'house'],
  church: ['church', 'religion', 'roof', 'climb'],
  nave: ['church', 'nave', 'large'],
  tower: ['tower', 'climb', 'viewpoint'],
  chapel: ['chapel', 'church', 'small'],
  parish: ['parish', 'church', 'large'],
  cathedral: ['cathedral', 'landmark', 'church', 'large'],
  abbey: ['abbey', 'monastery', 'church', 'large'],
  monastery: ['monastery', 'abbey', 'church'],
  bellTower: ['bell', 'tower', 'climb', 'landmark'],
  tallTower: ['tower', 'tall', 'climb', 'landmark'],
  keep: ['castle', 'keep', 'fort', 'large'],
  greatHall: ['castle', 'hall', 'large'],
  cornerTower: ['castle', 'tower', 'climb'],
  barbican: ['castle', 'gate', 'fort'],
  tavern: ['tavern', 'inn', 'drink', 'town'],
  townHall: ['civic', 'hall', 'town', 'large'],
  guildhall: ['guild', 'civic', 'hall', 'hollow'],
  blacksmith: ['forge', 'smith', 'craft', 'workshop'],
  university: ['university', 'school', 'stone', 'large'],
  bathhouse: ['bath', 'civic', 'water'],
  hall: ['market', 'hall', 'large'],
  granary: ['granary', 'storage', 'farm'],
  exchange: ['merchant', 'market', 'trade'],
  barracks: ['military', 'barracks', 'soldiers'],
  archeryRange: ['military', 'archery', 'training'],
  stable: ['stable', 'animal', 'horse', 'farm'],
  siegeWorkshop: ['military', 'siege', 'workshop', 'craft'],
  guardhouse: ['guard', 'military', 'gate'],
  armory: ['armory', 'weapons', 'military'],
  farmhouse: ['farm', 'house'],
  barn: ['barn', 'farm', 'hay'],
  silo: ['silo', 'grain', 'farm', 'tower'],
  windmill: ['windmill', 'farm', 'landmark', 'climb'],
  dovecote: ['dove', 'farm', 'small', 'tower'],
  monument: ['wonder', 'landmark', 'church', 'large'],
  renaissance: ['hansa', 'hanseatic', 'dutch', 'baltic', 'nordic', '1600s', '1700s', 'renaissance'],
  canalHouse: ['canal', 'gable', 'stepped', 'brick', 'townhouse', 'hansa', 'dutch'],
  warehouse: ['warehouse', 'pakhuis', 'speicher', 'harbor', 'port', 'hoist', 'hansa'],
  weighHouse: ['weigh', 'waag', 'kontor', 'customs', 'civic', 'cupola', 'copper', 'hansa'],
  palaceWing: ['palace', 'citadel', 'governor', 'copper', 'renaissance', 'baltic'],
  onionChapel: ['chapel', 'russian', 'orthodox', 'onion', 'dome', 'baltic', 'church'],
  quayWall: ['quay', 'harbor', 'canal', 'seawall', 'embankment', 'stone', 'wall'],
  path: ['path', 'polyline', 'linear', 'line', 'svg', 'node', 'wall', 'spline'],
  wall: ['wall', 'fortification', 'climb', 'barrier'],
  gate: ['gate', 'entrance', 'arch'],
  palisadeWall: ['palisade', 'wood', 'wall', 'fortification'],
  palisadeGate: ['palisade', 'gate', 'wood'],
  gatehouse: ['gatehouse', 'castle', 'arch', 'tower'],
  roundTower: ['tower', 'round', 'fortification', 'climb'],
  watchtower: ['watchtower', 'wood', 'climb', 'viewpoint'],
  drawbridge: ['bridge', 'castle', 'gate'],
  pier: ['pier', 'dock', 'bridge', 'harbor', 'water', 'wood'],
  barricade: ['barricade', 'defense', 'wood'],
  ruinedWall: ['ruin', 'wall', 'stone', 'ruined'],
  well: ['well', 'water', 'town'],
  stall: ['stall', 'market', 'vendor', 'awning', 'climb'],
  cart: ['cart', 'wagon', 'market'],
  table: ['table', 'furniture', 'market'],
  cross: ['cross', 'monument', 'market'],
  fountain: ['fountain', 'water', 'market'],
  gallows: ['gallows', 'punishment', 'civic', 'platform'],
  stocks: ['stocks', 'punishment', 'civic'],
  pillory: ['pillory', 'punishment', 'civic'],
  executionBlock: ['execution', 'block', 'punishment'],
  bellFrame: ['bell', 'frame', 'civic'],
  gibbet: ['gibbet', 'cage', 'punishment'],
  fence: ['fence', 'boundary', 'wood'],
  gravestone: ['grave', 'churchyard', 'hop'],
  crypt: ['crypt', 'tomb', 'churchyard', 'stone'],
  graveCross: ['grave', 'cross', 'churchyard'],
  lampPost: ['lamp', 'pole', 'climb', 'light'],
  torchPost: ['torch', 'fire', 'light', 'climb'],
  signpost: ['sign', 'direction', 'wood'],
  trebuchet: ['siege', 'engine', 'wood', 'large'],
  mangonel: ['siege', 'engine', 'catapult'],
  scorpion: ['siege', 'ballista', 'weapon'],
  batteringRam: ['siege', 'ram', 'wood'],
  siegeTower: ['siege', 'tower', 'climb'],
  bombard: ['siege', 'cannon', 'iron'],
  mantlet: ['siege', 'shield', 'wood'],
  tent: ['camp', 'tent', 'cloth'],
  pavilion: ['camp', 'tent', 'large', 'command'],
  campfire: ['camp', 'fire', 'light'],
  cauldron: ['camp', 'cooking', 'fire'],
  supplyWagon: ['camp', 'wagon', 'supplies'],
  hitchingPost: ['camp', 'horse', 'stable'],
  portal: ['tunnel', 'entrance', 'portal', 'elevation'],
  straight: ['tunnel', 'gallery', 'underground', 'elevation'],
  slopeDown: ['tunnel', 'slope', 'stairs', 'underground'],
  slopePortal: ['tunnel', 'slope', 'portal', 'entrance', 'stairs'],
  corner: ['tunnel', 'corner', 'underground'],
  junction: ['tunnel', 'junction', 'crossroads'],
  chamber: ['tunnel', 'chamber', 'room', 'underground'],
  support: ['tunnel', 'support', 'timber', 'frame'],
  tightrope: ['tightrope', 'rope', 'roof', 'traversal'],
  flag: ['flag', 'banner', 'swing', 'traversal'],
  ledge: ['ledge', 'handhold', 'climb', 'damage', 'noclmb', 'traversal'],
  herb: ['herb', 'heal', 'pickup', 'roof'],
  barrel: ['container', 'barrel', 'wood'],
  crate: ['container', 'crate', 'wood'],
  sack: ['container', 'sack', 'cloth'],
  hayBale: ['hay', 'farm', 'bale'],
  chest: ['container', 'chest', 'loot'],
  strongbox: ['container', 'chest', 'iron'],
  amphora: ['container', 'clay', 'pot'],
  basket: ['container', 'basket', 'produce'],
  tub: ['container', 'tub', 'water'],
  grainSacks: ['container', 'grain', 'sacks'],
  anvil: ['workshop', 'smith', 'iron'],
  forgeHearth: ['workshop', 'forge', 'fire'],
  bellows: ['workshop', 'smith', 'tool'],
  grindstone: ['workshop', 'tool', 'stone'],
  workbench: ['workshop', 'bench', 'tool'],
  weaponRack: ['workshop', 'weapons', 'military'],
  shieldRack: ['workshop', 'shields', 'military'],
  armorStand: ['workshop', 'armor', 'military'],
  trainingDummy: ['workshop', 'training', 'military'],
  archeryTarget: ['workshop', 'target', 'archery'],
  brazier: ['workshop', 'fire', 'light'],
  trough: ['farm', 'water', 'animal'],
  plow: ['farm', 'tool', 'field'],
  scarecrow: ['farm', 'field', 'prop'],
  beehive: ['farm', 'bees', 'honey'],
  haystack: ['farm', 'hay', 'stack'],
  quern: ['farm', 'mill', 'stone'],
  millstone: ['farm', 'mill', 'stone'],
  firewoodPile: ['farm', 'wood', 'fuel'],
  fishRack: ['market', 'fish', 'rack'],
  produceBasket: ['market', 'produce', 'food'],
  breadTray: ['market', 'bread', 'food'],
  goodsStack: ['market', 'goods', 'trade'],
  bedroll: ['camp', 'bed', 'cloth'],
  nature: ['nature', 'tree', 'park', 'forest'],
  tree: ['tree', 'oak', 'park', 'nature', 'foliage'],
  pine: ['pine', 'tree', 'conifer', 'nature', 'foliage'],
};

const thumbCache = new Map();
const CAT_COLORS = {
  buildings: ['#4a3a2a', '#c99a55', '#8a5a3a'],
  structures: ['#33363b', '#9d968a', '#6e6a64'],
  tunnels: ['#263024', '#7f9165', '#4a573e'],
  interior: ['#35291d', '#b48655', '#7a573a'],
  props: ['#32271c', '#a8774f', '#715136'],
  traversal: ['#2b2140', '#a05cff', '#6b3fb5'],
  pickups: ['#1f3324', '#7fd88a', '#3d7a4d'],
};

export function prefabMeta(prefabId) {
  const parts = prefabId.split('.');
  const category = parts[0];
  const leaf = parts[parts.length - 1];
  const sub = parts.length > 2 ? parts[2] : parts[1];
  const tokenTags = [
    ...(TOKEN_TAGS[leaf] || []),
    ...(TOKEN_TAGS[sub] || []),
  ];
  const tags = [...new Set([category, ...parts.slice(1), ...tokenTags])];
  const cat = PREFAB_CATEGORY_META[category] || { label: category, color: '#888', glyph: '?' };
  return {
    id: prefabId,
    category,
    categoryLabel: cat.label,
    color: cat.color,
    tags,
    thumbnail: prefabThumbnail(prefabId),
  };
}

export function prefabThumbnail(prefabId) {
  if (thumbCache.has(prefabId)) return thumbCache.get(prefabId);
  const parts = prefabId.split('.');
  const category = parts[0];
  const leaf = parts[parts.length - 1];
  const palette = CAT_COLORS[category] || CAT_COLORS.props;
  const c = document.createElement('canvas');
  c.width = 72; c.height = 52;
  const x = c.getContext('2d');
  const grd = x.createLinearGradient(0, 0, 0, 52);
  grd.addColorStop(0, '#242c37'); grd.addColorStop(1, palette[0]);
  x.fillStyle = grd; x.fillRect(0, 0, 72, 52);
  // faint ground ellipse
  x.fillStyle = 'rgba(0,0,0,0.28)';
  x.beginPath(); x.ellipse(36, 44, 24, 6, 0, 0, 7); x.fill();
  const wall = palette[1], dark = palette[2];
  const tokenIs = (...tokens) => tokens.some((t) => parts.includes(t) || leaf.includes(t));
  if (category === 'tunnels') {
    x.fillStyle = dark;
    x.beginPath(); x.moveTo(12, 42); x.quadraticCurveTo(36, 2, 60, 42); x.closePath(); x.fill();
    x.fillStyle = '#14181c';
    x.beginPath(); x.arc(36, 42, 15, Math.PI, 0); x.lineTo(51, 42); x.closePath(); x.fill();
    x.fillStyle = '#ffd28a'; x.fillRect(34, 32, 4, 4);
  } else if (tokenIs('tower', 'keep', 'silo', 'dovecote', 'stand', 'post', 'lampPost', 'flag')) {
    x.fillStyle = wall; x.fillRect(26, 10, 20, 32);
    x.fillStyle = dark; x.fillRect(23, 7, 26, 6);
    x.fillStyle = '#211a13'; x.fillRect(33, 25, 6, 10);
    if (parts[0] === 'traversal') x.fillStyle = '#c23b32', x.fillRect(46, 12, 14, 9);
  } else if (category === 'buildings') {
    x.fillStyle = wall; x.fillRect(18, 24, 36, 18);
    x.fillStyle = dark;
    x.beginPath(); x.moveTo(12, 26); x.lineTo(36, 8); x.lineTo(60, 26); x.closePath(); x.fill();
    x.fillStyle = '#211a13'; x.fillRect(32, 32, 8, 10);
    x.fillStyle = '#9bd6ff'; x.fillRect(23, 30, 5, 6); x.fillRect(43, 30, 5, 6);
  } else if (tokenIs('tree', 'pine')) {
    x.fillStyle = '#6b5440'; x.fillRect(33, 28, 6, 16);
    x.fillStyle = '#3b5932';
    if (tokenIs('pine')) {
      x.beginPath(); x.moveTo(36, 6); x.lineTo(20, 32); x.lineTo(52, 32); x.closePath(); x.fill();
      x.fillStyle = '#4b6e3b';
      x.beginPath(); x.moveTo(36, 10); x.lineTo(24, 24); x.lineTo(48, 24); x.closePath(); x.fill();
    } else {
      x.beginPath(); x.arc(36, 20, 12, 0, 7); x.fill();
      x.fillStyle = '#5d8244'; x.beginPath(); x.arc(40, 17, 8, 0, 7); x.fill();
    }
  } else if (tokenIs('wall', 'fence', 'palisade', 'barricade', 'bridge', 'pier')) {
    x.fillStyle = wall; x.fillRect(10, 28, 52, 10);
    x.fillStyle = dark; x.fillRect(10, 23, 52, 5);
    for (let px = 14; px <= 58; px += 11) x.fillRect(px, 20, 4, 20);
  } else if (category === 'interior') {
    x.fillStyle = wall; x.fillRect(20, 18, 32, 26);
    x.fillStyle = dark; x.fillRect(20, 18, 32, 5);
    x.fillStyle = '#e0b070'; x.fillRect(28, 28, 16, 3);
  } else if (parts[0] === 'traversal') {
    if (leaf === 'ledge') {
      x.fillStyle = '#38f2ff'; x.fillRect(10, 22, 52, 6);
      x.fillStyle = '#d9b96e'; x.fillRect(14, 28, 6, 8); x.fillRect(52, 28, 6, 8);
    } else {
      x.strokeStyle = '#b57cff'; x.lineWidth = 3;
      x.beginPath(); x.moveTo(12, 18); x.lineTo(60, 34); x.stroke();
      x.fillStyle = wall; x.fillRect(9, 12, 6, 30); x.fillRect(57, 28, 6, 18);
    }
  } else if (parts[0] === 'pickups') {
    x.fillStyle = '#7fd88a'; x.beginPath(); x.arc(36, 28, 11, 0, 7); x.fill();
    x.fillStyle = '#d8ffdf'; x.beginPath(); x.arc(33, 24, 4, 0, 7); x.fill();
  } else {
    x.fillStyle = wall;
    if (tokenIs('stall', 'table', 'cart', 'wagon', 'anvil', 'tent', 'pavilion')) {
      x.fillRect(16, 26, 40, 12);
      x.fillStyle = dark; x.beginPath(); x.moveTo(12, 27); x.lineTo(36, 12); x.lineTo(60, 27); x.closePath(); x.fill();
    } else if (tokenIs('well', 'fountain', 'barrel', 'crate', 'hay', 'sack', 'chest', 'basket', 'tub', 'amphora')) {
      x.beginPath(); x.ellipse(36, 32, 18, 12, 0, 0, 7); x.fill();
      x.fillStyle = dark; x.beginPath(); x.ellipse(36, 27, 14, 7, 0, 0, 7); x.fill();
    } else {
      x.fillRect(20, 22, 32, 22);
      x.fillStyle = dark; x.fillRect(18, 18, 36, 6);
    }
  }
  x.strokeStyle = 'rgba(255,255,255,0.08)'; x.strokeRect(0.5, 0.5, 71, 51);
  let url = '';
  try { url = c.toDataURL('image/png'); } catch { url = ''; }
  thumbCache.set(prefabId, url);
  return url;
}
