// @ts-check
/**
 * Where everything goes. Pure functions, so that they can be tested without a browser.
 *
 * Blocks stand in columns: a folder is left of the folders it imports from. Folders without any
 * connection to another folder stand in a row below.
 *
 * @typedef {{ id: string, files: string[], hidden: number }} Block
 * @typedef {{ name: string, blocks: Block[], links: [number, number][] }} ProjectMap
 * @typedef {{ x: number, y: number, w: number, h: number }} Box
 * @typedef {{ id: string, name: string, block: number, x: number, y: number }} Dot
 * @typedef {Box & { id: string, hue: number, count: number, hidden: number, first: number }} PlacedBlock
 * @typedef {{ blocks: PlacedBlock[], dots: Dot[], links: [number, number][], left: Box }} Layout
 */

const HEAD = 24;
const PAD = 9;
const GAP_Y = 16;
const MARGIN = 14;

/** Column of each block; -1 for a block with no connection to another. @param {ProjectMap} map @returns {number[]} */
export function columnsOf(map) {
  const owner = map.blocks.flatMap((block, index) => block.files.map(() => index));
  /** @type {Set<number>[]} */
  const uses = map.blocks.map(() => new Set());
  const connected = new Set();
  for (const [from, to] of map.links) {
    if (owner[from] === owner[to]) continue;
    uses[owner[from]].add(owner[to]);
    connected.add(owner[from]).add(owner[to]);
  }

  // Follow the imports, and skip the one that would close a circle.
  /** @type {number[]} */
  const order = [];
  /** @type {('open' | 'done' | undefined)[]} */
  const state = [];
  /** @type {[number, number][]} */
  const forward = [];
  /** @param {number} block */
  const visit = (block) => {
    state[block] = 'open';
    for (const next of uses[block]) {
      if (state[next] === 'open') continue;
      forward.push([block, next]);
      if (state[next] === undefined) visit(next);
    }
    state[block] = 'done';
    order.unshift(block);
  };
  map.blocks.forEach((_, block) => {
    if (state[block] === undefined) visit(block);
  });

  /** @type {number[]} */
  const column = map.blocks.map((_, block) => (connected.has(block) ? 0 : -1));
  for (const block of order) {
    for (const [from, to] of forward) if (from === block) column[to] = Math.max(column[to], column[from] + 1);
  }
  return column;
}

/** Dots per row, so that these blocks fit under each other. @param {Block[]} blocks @param {number} height @param {number} gap */
function dotsPerRow(blocks, height, gap) {
  for (let perRow = 1; perRow < 30; perRow++) {
    const needed = blocks.reduce((sum, b) => sum + HEAD + PAD * 2 + Math.ceil(b.files.length / perRow) * gap + GAP_Y, -GAP_Y);
    if (needed <= height) return perRow;
  }
  return 30;
}

/** @param {ProjectMap} map @param {number} width @param {number} height @returns {Layout} */
export function layout(map, width, height) {
  const column = columnsOf(map);
  const columns = Math.max(0, ...column) + 1;
  const loose = map.blocks.map((_, i) => i).filter((i) => column[i] === -1);
  const left = { x: MARGIN, y: MARGIN, w: 150, h: height - MARGIN * 2 };
  const area = { x: left.x + left.w + 56, y: MARGIN, w: 0, h: 0 };
  area.w = width - area.x - MARGIN;

  const starts = [0];
  for (const block of map.blocks) starts.push(starts[starts.length - 1] + block.files.length);
  /** @type {PlacedBlock[]} */
  const blocks = map.blocks.map((block, i) => ({
    id: block.id, x: 0, y: 0, w: 0, h: 0, count: block.files.length, hidden: block.hidden, first: starts[i],
    // Neighbours in the list get colours far apart. Golden angle.
    hue: Math.round((205 + i * 137.508) % 360),
  }));
  /** @type {Dot[]} */
  const dots = map.blocks.flatMap((block, i) => block.files.map((id) => ({ id, name: id.slice(id.lastIndexOf('/') + 1), block: i, x: 0, y: 0 })));

  /** @param {number} i @param {Box} box @param {number} perRow @param {number} gapX @param {number} gapY */
  const place = (i, box, perRow, gapX, gapY) => {
    const block = Object.assign(blocks[i], box);
    const inset = (box.w - (perRow - 1) * gapX) / 2;
    for (let n = 0; n < block.count; n++) {
      const dot = dots[block.first + n];
      dot.x = box.x + inset + (n % perRow) * gapX;
      dot.y = box.y + HEAD + PAD + gapY / 2 + Math.floor(n / perRow) * gapY;
    }
  };

  // The row of folders without connections.
  let rowHeight = 0;
  if (loose.length > 0) {
    const w = Math.min(170, (area.w - (loose.length - 1) * 10) / loose.length);
    const gap = 12;
    const perRow = Math.max(1, Math.floor((w - PAD * 2) / gap));
    const rows = Math.min(6, Math.max(...loose.map((i) => Math.ceil(blocks[i].count / perRow))));
    rowHeight = HEAD + PAD * 2 + rows * gap;
    loose.forEach((i, n) => {
      const box = { x: area.x + n * (w + 10), y: height - MARGIN - rowHeight, w, h: rowHeight };
      const needed = Math.ceil(blocks[i].count / perRow);
      place(i, box, perRow, gap, needed > rows ? (gap * rows) / needed : gap);
    });
  }

  // The columns, each block near the blocks that use it.
  area.h = height - MARGIN * 2 - (rowHeight > 0 ? rowHeight + GAP_Y : 0);
  const owner = dots.map((dot) => dot.block);
  /** @type {Map<number, number>} */
  const middle = new Map();
  const step = area.w / columns;
  for (let c = 0; c < columns; c++) {
    const members = map.blocks.map((_, i) => i).filter((i) => column[i] === c);
    if (members.length === 0) continue;
    /** @param {number} i */
    const pull = (i) => {
      const at = map.links.filter(([a, b]) => owner[b] === i && middle.has(owner[a])).map(([a]) => /** @type {number} */ (middle.get(owner[a])));
      return at.length === 0 ? area.h / 2 : at.reduce((sum, y) => sum + y, 0) / at.length;
    };
    const wanted = new Map(members.map((i) => [i, pull(i)]));
    members.sort((a, b) => /** @type {number} */ (wanted.get(a)) - /** @type {number} */ (wanted.get(b)));

    const list = members.map((i) => map.blocks[i]);
    let gapY = 15;
    let perRow = dotsPerRow(list, area.h, gapY);
    const widest = Math.max(1, Math.floor((step * 0.62 - PAD * 2) / 15));
    if (perRow > widest) {
      perRow = widest;
      const rows = list.reduce((sum, b) => sum + Math.ceil(b.files.length / perRow), 0);
      gapY = Math.max(3, (area.h - list.length * (HEAD + PAD * 2 + GAP_Y)) / rows);
    }
    const w = Math.min(step * 0.7, Math.max(112, (perRow - 1) * 15 + 40));
    const heights = list.map((b) => HEAD + PAD * 2 + Math.max(1, Math.ceil(b.files.length / perRow)) * gapY);
    const spare = area.h - heights.reduce((sum, h) => sum + h, 0);
    const between = Math.min(46, spare / Math.max(1, list.length - 1));
    const x = columns === 1 ? area.x + (area.w - w) / 2 : area.x + (c * (area.w - w)) / (columns - 1);
    let y = area.y + Math.max(0, (spare - between * (list.length - 1)) / 2);
    members.forEach((i, n) => {
      place(i, { x, y, w, h: heights[n] }, perRow, Math.min(20, (w - 34) / Math.max(1, perRow - 1)), gapY);
      middle.set(i, y + heights[n] / 2);
      y += heights[n] + between;
    });
  }
  return { blocks, dots, links: map.links, left };
}

/**
 * What a held or planned path stands for: one file, a whole folder, or a file that is not on the map
 * yet. `block` is -1 when it belongs to none.
 *
 * @param {Layout} plan @param {string} resource @returns {{ dots: number[], block: number, whole: boolean }}
 */
export function locate(plan, resource) {
  const wanted = resource.split('#', 1)[0].replace(/\/+$/, '').toLowerCase();
  const dot = plan.dots.findIndex((d) => d.id.toLowerCase() === wanted);
  if (dot !== -1) return { dots: [dot], block: plan.dots[dot].block, whole: false };

  const inside = plan.dots.flatMap((d, i) => (d.id.toLowerCase().startsWith(`${wanted}/`) ? [i] : []));
  if (inside.length > 0) return { dots: inside, block: plan.dots[inside[0]].block, whole: true };

  let block = -1;
  plan.blocks.forEach((b, i) => {
    if (wanted.startsWith(`${b.id.toLowerCase()}/`) && (block === -1 || b.id.length > plan.blocks[block].id.length)) block = i;
  });
  if (block === -1) block = plan.blocks.findIndex((b) => b.id === (wanted.includes('/') ? '*' : '.'));
  return { dots: [], block, whole: false };
}
