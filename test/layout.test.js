// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOp, computeLayout, contentBounds, frameAt, hitTest, intersectRects, originOf, wrapText,
} from '../src/engine/index.js';
import { sampleDoc } from './helpers.js';

/** One unit per character makes wrapping easy to reason about. */
const mono = (/** @type {string} */ s) => s.length;
const font = { size: 10, family: 'x', weight: 'normal' };

test('children are placed relative to their parent', () => {
  const layout = computeLayout(sampleDoc());
  assert.deepEqual(layout.boxes.get('r1')?.world, { x: 30, y: 30, width: 50, height: 50 });
  assert.deepEqual(layout.boxes.get('e1')?.world, { x: 150, y: 150, width: 100, height: 100 });
  assert.deepEqual(originOf(layout, 'inner'), { x: 110, y: 110 });
  assert.deepEqual(layout.order, ['outer', 'r1', 'inner', 'e1', 't1']);
});

test('clips nest by intersection', () => {
  const layout = computeLayout(sampleDoc());
  assert.equal(layout.boxes.get('outer')?.clip, null);
  assert.deepEqual(layout.boxes.get('inner')?.clip, { x: 10, y: 10, width: 200, height: 200 });
  assert.deepEqual(layout.boxes.get('e1')?.clip, { x: 110, y: 110, width: 80, height: 80 });
});

test('turning clip off lets children use the outer clip', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'set', id: 'inner', props: { clip: false } });
  assert.deepEqual(computeLayout(doc).boxes.get('e1')?.clip, { x: 10, y: 10, width: 200, height: 200 });
});

test('hidden and locked are inherited', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'set', id: 'inner', props: { visible: false } });
  applyOp(doc, { type: 'set', id: 'outer', props: { locked: true } });
  const layout = computeLayout(doc);
  assert.equal(layout.boxes.get('e1')?.visible, false);
  assert.equal(layout.boxes.get('r1')?.visible, true);
  assert.equal(layout.boxes.get('e1')?.locked, true);
});

test('hit testing finds the topmost node and respects clips and ellipse shape', () => {
  const doc = sampleDoc();
  const layout = computeLayout(doc);
  assert.equal(hitTest(doc, layout, { x: 40, y: 40 }), 'r1');
  assert.equal(hitTest(doc, layout, { x: 15, y: 200 }), 'outer');
  // (200, 200) is inside e1 but outside the inner frame's clip, so the outer frame is hit.
  assert.equal(hitTest(doc, layout, { x: 200, y: 200 }), 'outer');
});

test('hit testing skips what clips hide, hidden nodes and locked nodes', () => {
  const doc = sampleDoc();
  let layout = computeLayout(doc);
  // (240, 200): inside e1's ellipse but outside inner's clip → falls through to the page.
  assert.equal(hitTest(doc, layout, { x: 240, y: 200 }), null);
  // (152, 152): inside e1's bounding box corner but outside the ellipse → inner frame.
  assert.equal(hitTest(doc, layout, { x: 152, y: 152 }), 'inner');
  assert.equal(hitTest(doc, layout, { x: 185, y: 185 }), 'e1');
  applyOp(doc, { type: 'set', id: 'e1', props: { visible: false } });
  applyOp(doc, { type: 'set', id: 'r1', props: { locked: true } });
  layout = computeLayout(doc);
  assert.equal(hitTest(doc, layout, { x: 185, y: 185 }), 'inner');
  assert.equal(hitTest(doc, layout, { x: 40, y: 40 }), 'outer');
});

test('frameAt finds the innermost frame and can exclude a subtree', () => {
  const doc = sampleDoc();
  const layout = computeLayout(doc);
  assert.equal(frameAt(doc, layout, { x: 150, y: 150 }), 'inner');
  assert.equal(frameAt(doc, layout, { x: 20, y: 20 }), 'outer');
  assert.equal(frameAt(doc, layout, { x: 500, y: 500 }), 'page');
  assert.equal(frameAt(doc, layout, { x: 150, y: 150 }, 'outer'), 'page');
  assert.equal(frameAt(doc, layout, { x: 150, y: 150 }, 'inner'), 'outer');
});

test('content bounds cover visible content after clipping', () => {
  const layout = computeLayout(sampleDoc());
  const b = contentBounds(layout);
  assert.ok(b);
  assert.equal(b.x, 10);
  assert.equal(b.y, 10);
  assert.equal(b.x + b.width, 500); // text t1 is 200 wide at x=300
  assert.equal(b.y + b.height, 210);
});

test('text wraps at word boundaries and breaks long words', () => {
  assert.deepEqual(wrapText('the quick brown fox', 9, font, mono), ['the quick', 'brown fox']);
  assert.deepEqual(wrapText('abcdefghij', 4, font, mono), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrapText('a\n\nb', 10, font, mono), ['a', '', 'b']);
  assert.deepEqual(wrapText('', 10, font, mono), ['']);
  assert.deepEqual(wrapText('hi supercalifragilistic yo', 5, font, mono), ['hi', 'super', 'calif', 'ragil', 'istic', 'yo']);
});

test('intersectRects never returns negative sizes', () => {
  assert.deepEqual(intersectRects({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 5, height: 5 }), { x: 20, y: 20, width: 0, height: 0 });
});
