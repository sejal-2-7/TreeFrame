// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DesignDocument, OpError, applyOp, applyOps, duplicateNode, insertNode, isContainer, createIdGenerator } from '../src/engine/index.js';
import { rng, sampleDoc } from './helpers.js';

/** @typedef {import('../src/engine/ops.js').Op} Op */

test('insert then its inverse restores the document', () => {
  const doc = sampleDoc();
  const before = doc.toJSON();
  const inverse = applyOp(doc, insertNode({ id: 'new', type: 'rect', parent: 'outer', index: 1 }));
  assert.deepEqual(doc.require('outer').children, ['r1', 'new', 'inner']);
  applyOp(doc, inverse);
  assert.deepEqual(doc.toJSON(), before);
});

test('delete removes the whole subtree and its inverse puts it back in place', () => {
  const doc = sampleDoc();
  const before = doc.toJSON();
  const inverse = applyOp(doc, { type: 'delete', id: 'inner' });
  assert.equal(doc.has('inner'), false);
  assert.equal(doc.has('e1'), false);
  assert.equal(inverse.type, 'insert');
  applyOp(doc, inverse);
  assert.deepEqual(doc.toJSON(), before);
});

test('move reparents and reorders, and its inverse undoes it', () => {
  const doc = sampleDoc();
  const before = doc.toJSON();
  const inverse = applyOp(doc, { type: 'move', id: 'e1', parent: 'page', index: 0 });
  assert.equal(doc.require('e1').parent, 'page');
  assert.deepEqual(doc.root.children, ['e1', 'outer', 't1']);
  applyOp(doc, inverse);
  assert.deepEqual(doc.toJSON(), before);
});

test('moving within the same parent uses indexes after removal', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'move', id: 'r1', parent: 'outer', index: 1 });
  assert.deepEqual(doc.require('outer').children, ['inner', 'r1']);
  assert.throws(() => applyOp(doc, { type: 'move', id: 'r1', parent: 'outer', index: 2 }), OpError);
});

test('set changes props and its inverse holds the old values', () => {
  const doc = sampleDoc();
  const inverse = applyOp(doc, { type: 'set', id: 'r1', props: { x: 99, fill: '#ff0000' } });
  assert.deepEqual(inverse, { type: 'set', id: 'r1', props: { x: 20, fill: '#d9d9d9' } });
  applyOp(doc, inverse);
  assert.equal(doc.require('r1').props.x, 20);
});

/** @type {Array<[string, Op, RegExp]>} */
const INVALID_OPS = [
  ['unknown op', /** @type {any} */ ({ type: 'explode' }), /unknown operation/],
  ['insert into a leaf', insertNode({ id: 'z', type: 'rect', parent: 'r1', index: 0 }), /cannot contain/],
  ['insert at a bad index', insertNode({ id: 'z', type: 'rect', parent: 'outer', index: 5 }), /index must be/],
  ['insert a used id', insertNode({ id: 'r1', type: 'rect', parent: 'page', index: 0 }), /already used/],
  ['insert a page', insertNode({ id: 'z', type: 'page', parent: 'page', index: 0 }), /page/],
  ['insert with a bad prop', insertNode({ id: 'z', type: 'rect', parent: 'page', index: 0, props: { opacity: 2 } }), /opacity/],
  ['insert stray nodes', { type: 'insert', parent: 'page', index: 0, nodes: [{ id: 'a', type: 'rect', props: {} }, { id: 'b', type: 'rect', props: {} }] }, /inside the first/],
  ['delete the page', { type: 'delete', id: 'page' }, /cannot be deleted/],
  ['delete a missing node', { type: 'delete', id: 'nope' }, /no node/],
  ['move into itself', { type: 'move', id: 'outer', parent: 'inner', index: 0 }, /inside itself/],
  ['move onto itself', { type: 'move', id: 'inner', parent: 'inner', index: 0 }, /inside itself/],
  ['move into a leaf', { type: 'move', id: 'e1', parent: 'r1', index: 0 }, /cannot contain/],
  ['move the page', { type: 'move', id: 'page', parent: 'outer', index: 0 }, /cannot be moved/],
  ['set nothing', { type: 'set', id: 'r1', props: {} }, /at least one/],
  ['set an invalid value', { type: 'set', id: 'r1', props: { x: 1, width: 'wide' } }, /width/],
  ['set a prop of another type', { type: 'set', id: 'r1', props: { text: 'hi' } }, /unknown property/],
];

for (const [name, op, pattern] of INVALID_OPS) {
  test(`rejects without changing anything: ${name}`, () => {
    const doc = sampleDoc();
    const before = doc.toJSON();
    assert.throws(() => applyOp(doc, op), (err) => err instanceof OpError && pattern.test(err.message));
    assert.deepEqual(doc.toJSON(), before);
  });
}

test('applyOps is all-or-nothing', () => {
  const doc = sampleDoc();
  const before = doc.toJSON();
  assert.throws(() => applyOps(doc, [
    { type: 'set', id: 'r1', props: { x: 1 } },
    { type: 'delete', id: 'inner' },
    { type: 'move', id: 'e1', parent: 'page', index: 0 }, // e1 was deleted with inner
  ]), OpError);
  assert.deepEqual(doc.toJSON(), before);
});

test('duplicate copies a subtree with fresh ids next to the original', () => {
  const doc = sampleDoc();
  const newId = createIdGenerator({ prefix: 'copy', taken: (id) => doc.has(id) });
  const op = duplicateNode(doc, 'inner', newId, { dx: 10, dy: 5 });
  applyOp(doc, op);
  assert.deepEqual(doc.require('outer').children, ['r1', 'inner', 'copy-0']);
  const copy = doc.require('copy-0');
  assert.deepEqual(copy.children, ['copy-1']);
  assert.equal(copy.props.x, 110);
  assert.equal(copy.props.y, 105);
  assert.equal(doc.require('copy-1').props.x, 40);
});

/**
 * Pick a random valid operation for the current document.
 * @param {DesignDocument} doc @param {() => number} rand @param {() => string} newId
 * @returns {Op}
 */
function randomOp(doc, rand, newId) {
  const nodes = [...doc.walk()];
  const pick = /** @template T @param {T[]} list @returns {T} */ (list) => list[Math.floor(rand() * list.length)];
  const containers = nodes.filter((n) => isContainer(n.type));
  const movable = nodes.filter((n) => n.parent !== null);
  const roll = rand();
  if (roll < 0.35 || movable.length === 0) {
    const parent = pick(containers);
    const type = pick(/** @type {const} */ (['frame', 'rect', 'ellipse', 'text']));
    return insertNode({ id: newId(), type, parent: parent.id, index: Math.floor(rand() * (parent.children.length + 1)), props: { x: Math.round(rand() * 300) } });
  }
  const node = pick(movable);
  if (roll < 0.5) return { type: 'delete', id: node.id };
  if (roll < 0.75) {
    const targets = containers.filter((c) => !doc.isAncestor(node.id, c.id));
    const target = pick(targets);
    const max = target.id === node.parent ? target.children.length - 1 : target.children.length;
    return { type: 'move', id: node.id, parent: target.id, index: Math.floor(rand() * (max + 1)) };
  }
  return { type: 'set', id: node.id, props: { x: Math.round(rand() * 500), opacity: Math.round(rand() * 100) / 100 } };
}

test('random edit sequences always undo back to the start (500 seeds)', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rand = rng(seed);
    const doc = sampleDoc();
    const newId = createIdGenerator({ prefix: `s${seed}`, taken: (id) => doc.has(id) });
    const start = JSON.stringify(doc.toJSON());
    /** @type {Op[]} */
    const inverses = [];
    /** @type {string[]} */
    const states = [];
    for (let i = 0; i < 25; i++) {
      states.push(JSON.stringify(doc.toJSON()));
      inverses.push(applyOp(doc, randomOp(doc, rand, newId)));
      DesignDocument.fromJSON(doc.toJSON()); // still a valid document after every step
    }
    for (let i = inverses.length - 1; i >= 0; i--) {
      applyOp(doc, inverses[i]);
      assert.equal(JSON.stringify(doc.toJSON()), states[i], `seed ${seed}, step ${i}`);
    }
    assert.equal(JSON.stringify(doc.toJSON()), start);
  }
});
