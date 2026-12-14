// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History, OpError, insertNode } from '../src/engine/index.js';
import { sampleDoc } from './helpers.js';

test('undo and redo step through transactions', () => {
  const doc = sampleDoc();
  const history = new History(doc);
  const s0 = JSON.stringify(doc.toJSON());
  history.transact([{ type: 'set', id: 'r1', props: { x: 1 } }], { label: 'A' });
  const s1 = JSON.stringify(doc.toJSON());
  history.transact([{ type: 'delete', id: 'inner' }], { label: 'B' });
  const s2 = JSON.stringify(doc.toJSON());

  assert.equal(history.undo(), true);
  assert.equal(JSON.stringify(doc.toJSON()), s1);
  assert.equal(history.undo(), true);
  assert.equal(JSON.stringify(doc.toJSON()), s0);
  assert.equal(history.undo(), false);
  assert.equal(history.redo(), true);
  assert.equal(history.redo(), true);
  assert.equal(JSON.stringify(doc.toJSON()), s2);
  assert.equal(history.redo(), false);
});

test('a new transaction clears the redo stack', () => {
  const history = new History(sampleDoc());
  history.transact([{ type: 'set', id: 'r1', props: { x: 1 } }]);
  history.undo();
  assert.equal(history.canRedo, true);
  history.transact([{ type: 'set', id: 'r1', props: { x: 2 } }]);
  assert.equal(history.canRedo, false);
});

test('transactions with the same coalesce key become one undo step', () => {
  const doc = sampleDoc();
  const history = new History(doc);
  for (let x = 1; x <= 10; x++) history.transact([{ type: 'set', id: 'r1', props: { x } }], { coalesce: 'drag-1' });
  history.transact([{ type: 'move', id: 'r1', parent: 'page', index: 0 }], { coalesce: 'drag-1' });
  assert.equal(history.undoStack.length, 1);
  history.undo();
  assert.equal(doc.require('r1').props.x, 20);
  assert.equal(doc.require('r1').parent, 'outer');
  history.redo();
  assert.equal(doc.require('r1').props.x, 10);
  assert.equal(doc.require('r1').parent, 'page');
});

test('seal and different keys start new steps', () => {
  const history = new History(sampleDoc());
  history.transact([{ type: 'set', id: 'r1', props: { x: 1 } }], { coalesce: 'k' });
  history.seal();
  history.transact([{ type: 'set', id: 'r1', props: { x: 2 } }], { coalesce: 'k' });
  history.transact([{ type: 'set', id: 'r1', props: { x: 3 } }], { coalesce: 'other' });
  assert.equal(history.undoStack.length, 3);
});

test('a failed transaction changes nothing and records nothing', () => {
  const doc = sampleDoc();
  const history = new History(doc);
  const before = JSON.stringify(doc.toJSON());
  assert.throws(() => history.transact([
    insertNode({ id: 'ok', type: 'rect', parent: 'page', index: 0 }),
    { type: 'delete', id: 'page' },
  ]), OpError);
  assert.equal(JSON.stringify(doc.toJSON()), before);
  assert.equal(history.canUndo, false);
});

test('listeners hear every change and the stack respects its limit', () => {
  const history = new History(sampleDoc(), { limit: 3 });
  /** @type {string[]} */
  const events = [];
  const off = history.onChange((e) => events.push(e.kind));
  for (let x = 0; x < 5; x++) history.transact([{ type: 'set', id: 'r1', props: { x } }]);
  history.undo();
  history.redo();
  off();
  history.undo();
  assert.deepEqual(events, ['transact', 'transact', 'transact', 'transact', 'transact', 'undo', 'redo']);
  assert.equal(history.undoStack.length, 2);
});
