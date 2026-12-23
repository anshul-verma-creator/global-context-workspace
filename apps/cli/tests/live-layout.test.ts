import { describe, expect, it } from 'vitest';
import { columnsOf, layout, locate } from '../web/layout.js';

const block = (id: string, count: number): { id: string; files: string[]; hidden: number } => ({
  id,
  files: Array.from({ length: count }, (_, i) => `${id}/f${String(i)}.ts`),
  hidden: 0,
});
/** app uses lib and core, lib uses core, docs stands alone. */
const MAP = {
  name: 'p',
  blocks: [block('app', 3), block('core', 40), block('docs', 9), block('lib', 5)],
  links: [[0, 3], [1, 52], [53, 4], [0, 1]] as [number, number][],
};

describe('columnsOf', () => {
  it('puts a folder left of what it imports, and one without connections nowhere', () => {
    expect(columnsOf(MAP)).toEqual([0, 2, -1, 1]);
  });

  it('copes with folders that import each other', () => {
    const circle = { ...MAP, links: [...MAP.links, [5, 0]] as [number, number][] };
    const columns = columnsOf(circle);
    expect(columns.filter((column) => column >= 0)).toHaveLength(3);
    expect(Math.max(...columns)).toBeLessThan(3);
  });
});

describe('layout', () => {
  it.each([[1600, 900], [1000, 560]])('keeps every block on the page, apart from the others, with its dots inside (%i x %i)', (width, height) => {
    const { blocks, dots } = layout(MAP, width, height);
    for (const [i, a] of blocks.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w).toBeLessThanOrEqual(width);
      expect(a.y + a.h).toBeLessThanOrEqual(height);
      for (const b of blocks.slice(i + 1)) {
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart, `${a.id} and ${b.id}`).toBe(true);
      }
    }
    for (const dot of dots) {
      const home = blocks[dot.block];
      expect(home !== undefined && dot.x > home.x && dot.x < home.x + home.w && dot.y > home.y && dot.y < home.y + home.h, dot.id).toBe(true);
    }
  });

  it('copes with a project without files', () => {
    expect(layout({ name: 'empty', blocks: [], links: [] }, 1000, 600).blocks).toEqual([]);
  });
});

describe('locate', () => {
  const plan = layout(MAP, 1600, 900);

  it.each([
    ['a file, whatever its case', 'LIB/f1.ts', { dots: [53], block: 3, whole: false }],
    ['one function in a file', 'lib/f1.ts#save', { dots: [53], block: 3, whole: false }],
    ['a folder', 'app/', { dots: [0, 1, 2], block: 0, whole: true }],
    ['a file that is new', 'app/new.ts', { dots: [], block: 0, whole: false }],
    ['a file nowhere on the map', 'other/x.ts', { dots: [], block: -1, whole: false }],
  ])('finds %s', (_name, resource, expected) => {
    expect(locate(plan, resource)).toEqual(expected);
  });
});
