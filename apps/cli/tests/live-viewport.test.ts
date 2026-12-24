import { describe, expect, it } from 'vitest';
import { arrange, columnsFor, frame, freeColour, freeSlot, MAX_ZOOM, MIN_ZOOM, zoomAt } from '../web/viewport.js';

const seen = (view: { x: number; y: number; zoom: number }, p: { x: number; y: number }): number[] => [p.x * view.zoom + view.x, p.y * view.zoom + view.y];

describe('zoomAt', () => {
  it('keeps what is under the pointer in place', () => {
    const view = { x: 30, y: -20, zoom: 0.8 };
    const pointer = { x: 400, y: 300 };
    const under = { x: (pointer.x - view.x) / view.zoom, y: (pointer.y - view.y) / view.zoom };
    const next = zoomAt(view, pointer, 1.5);
    expect(next.zoom).toBeCloseTo(1.2);
    expect(seen(next, under)[0]).toBeCloseTo(400);
    expect(seen(next, under)[1]).toBeCloseTo(300);
  });

  it('stops at both ends without moving', () => {
    const view = { x: 5, y: 6, zoom: MAX_ZOOM };
    expect(zoomAt(view, { x: 100, y: 100 }, 3)).toEqual(view);
    expect(zoomAt({ ...view, zoom: MIN_ZOOM }, { x: 100, y: 100 }, 0.1).zoom).toBe(MIN_ZOOM);
  });
});

describe('frame', () => {
  it('shows every box inside the margins', () => {
    const boxes = [{ x: -500, y: 0, w: 640, h: 300 }, { x: 900, y: 700, w: 640, h: 400 }];
    const view = frame(boxes, { w: 1000, h: 600 }, 40);
    for (const b of boxes) {
      const [left = 0, top = 0] = seen(view, b);
      const [right = 0, bottom = 0] = seen(view, { x: b.x + b.w, y: b.y + b.h });
      expect(Math.min(left, top)).toBeGreaterThanOrEqual(39.9);
      expect(right).toBeLessThanOrEqual(960.1);
      expect(bottom).toBeLessThanOrEqual(560.1);
    }
  });

  it('centres one small box at its real size, and copes with none', () => {
    expect(frame([{ x: 100, y: 100, w: 200, h: 100 }], { w: 1000, h: 600 })).toEqual({ zoom: 1, x: 300, y: 150 });
    expect(frame([], { w: 1000, h: 600 }).zoom).toBe(1);
  });
});

describe('columnsFor', () => {
  it('stacks the projects in a narrow window', () => {
    expect([420, 909, 1600].map(columnsFor)).toEqual([1, 2, 3]);
  });
});

describe('freeColour', () => {
  it('takes one that no project had before', () => {
    expect(freeColour(8, [], [])).toBe(0);
    // Colour 1 belongs to a project that has left and may come back.
    expect(freeColour(8, [0], [0, 1])).toBe(2);
  });
  it('repeats only what is not on the canvas once all have been given', () => {
    expect(freeColour(3, [0, 2], [0, 1, 1, 2])).toBe(1);
  });
});

describe('arrange', () => {
  const item = (id: string, slot: number, h = 100, at?: { x: number; y: number }): { id: string; slot: number; w: number; h: number; at?: { x: number; y: number } } => ({
    id, slot, w: 200, h, ...(at !== undefined ? { at } : {}),
  });

  it('fills columns, each project under the one above it', () => {
    const boxes = arrange([item('a', 0, 300), item('b', 1), item('c', 2)], 2, 10);
    expect(boxes.get('b')).toMatchObject({ x: 210, y: 0 });
    expect(boxes.get('c')).toMatchObject({ x: 0, y: 310 });
  });

  it('leaves the others where they are when a project goes', () => {
    const before = arrange([item('a', 0), item('b', 1), item('c', 2)], 3, 10);
    const after = arrange([item('b', 1), item('c', 2)], 3, 10);
    expect([after.get('b'), after.get('c')]).toEqual([before.get('b'), before.get('c')]);
    expect(freeSlot([1, 2])).toBe(0);
    expect(freeSlot([0, 1])).toBe(2);
  });

  it('keeps a moved project where it was put and puts nothing on top of it', () => {
    const boxes = arrange([item('a', 0), item('moved', 1, 100, { x: 50, y: 40 })], 3, 10);
    expect(boxes.get('moved')).toMatchObject({ x: 50, y: 40 });
    expect(boxes.get('a')?.y).toBe(150);
  });
});
