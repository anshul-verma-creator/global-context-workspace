// @ts-check
/**
 * Where things are on the canvas, and in which colour. Nothing here touches the page, so it can be tested alone.
 *
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ x: number, y: number, w: number, h: number }} Box
 * @typedef {{ x: number, y: number, zoom: number }} View A point p of the canvas is seen at p * zoom + (x, y).
 * @typedef {{ id: string, slot: number, w: number, h: number, at?: Point }} Item `at` is set once somebody moved it.
 */

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 2.5;

/** @param {number} zoom */
const clamp = (zoom) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** Zooms so that what is under `point` stays there. @param {View} view @param {Point} point @param {number} factor @returns {View} */
export function zoomAt(view, point, factor) {
  const zoom = clamp(view.zoom * factor);
  const by = zoom / view.zoom;
  return { zoom, x: point.x - (point.x - view.x) * by, y: point.y - (point.y - view.y) * by };
}

/** The view that shows all boxes, centred, and never larger than life. @param {Box[]} boxes @param {{ w: number, h: number }} size @param {number} margin @returns {View} */
export function frame(boxes, size, margin = 40) {
  if (boxes.length === 0) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const w = Math.max(...boxes.map((b) => b.x + b.w)) - left;
  const h = Math.max(...boxes.map((b) => b.y + b.h)) - top;
  const zoom = clamp(Math.min(1, (size.w - margin * 2) / w, (size.h - margin * 2) / h));
  return { zoom, x: (size.w - w * zoom) / 2 - left * zoom, y: (size.h - h * zoom) / 2 - top * zoom };
}

/** The lowest number not in use, so that a project keeps its place when another one leaves. @param {number[]} used */
export function freeSlot(used) {
  let slot = 0;
  while (used.includes(slot)) slot++;
  return slot;
}

/**
 * A colour for a new project: one that no project on the canvas has, then the one that the fewest had before.
 * @param {number} count @param {number[]} shown Colours on the canvas now. @param {number[]} given Colours of all projects ever seen.
 */
export function freeColour(count, shown, given) {
  /** @param {number[]} list @param {number} colour */
  const times = (list, colour) => list.filter((other) => other === colour).length;
  const colours = [...Array(count).keys()];
  return colours.sort((a, b) => times(shown, a) - times(shown, b) || times(given, a) - times(given, b) || a - b)[0];
}

/** How many projects stand side by side, so that they stay readable in a narrow window. @param {number} width */
export const columnsFor = (width) => (width < 700 ? 1 : width < 1200 ? 2 : 3);

/** @param {Box} a @param {Box} b @param {number} gap */
const touches = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Moved items stay where they were put. The others stand in columns and make room for those.
 * @param {Item[]} items @param {number} columns @param {number} gap @returns {Map<string, Box>}
 */
export function arrange(items, columns, gap) {
  /** @type {Map<string, Box>} */
  const placed = new Map();
  for (const { id, w, h, at } of items) if (at !== undefined) placed.set(id, { ...at, w, h });
  const width = Math.max(0, ...items.map((item) => item.w));
  for (const { id, slot, w, h } of items.filter((item) => item.at === undefined).sort((a, b) => a.slot - b.slot)) {
    const box = { x: (slot % columns) * (width + gap), y: 0, w, h };
    for (;;) {
      const inTheWay = [...placed.values()].filter((other) => touches(box, other, gap));
      if (inTheWay.length === 0) break;
      box.y = Math.max(...inTheWay.map((other) => other.y + other.h)) + gap;
    }
    placed.set(id, box);
  }
  return placed;
}
