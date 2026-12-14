// @ts-check
import { DesignDocument, History, insertNode } from '../src/engine/index.js';

/** Small seeded PRNG (mulberry32) so randomized tests are repeatable. @param {number} seed */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * page
 * ├─ frame "outer" (10,10 200x200, clip)
 * │   ├─ rect  "r1"  (20,20 50x50)
 * │   └─ frame "inner" (100,100 80x80, clip)
 * │        └─ ellipse "e1" (40,40 100x100)   overflows inner
 * └─ text "t1" (300, 10)
 */
export function sampleDoc() {
  const doc = new DesignDocument({ title: 'Sample' });
  const history = new History(doc);
  history.transact([
    insertNode({ id: 'outer', type: 'frame', parent: 'page', index: 0, props: { x: 10, y: 10, width: 200, height: 200 } }),
    insertNode({ id: 'r1', type: 'rect', parent: 'outer', index: 0, props: { x: 20, y: 20, width: 50, height: 50 } }),
    insertNode({ id: 'inner', type: 'frame', parent: 'outer', index: 1, props: { x: 100, y: 100, width: 80, height: 80 } }),
    insertNode({ id: 'e1', type: 'ellipse', parent: 'inner', index: 0, props: { x: 40, y: 40, width: 100, height: 100 } }),
    insertNode({ id: 't1', type: 'text', parent: 'page', index: 1, props: { x: 300, y: 10, text: 'Hello' } }),
  ]);
  return doc;
}
