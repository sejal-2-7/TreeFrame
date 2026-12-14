// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DesignDocument, DocumentError, defaultProps, validateProp } from '../src/engine/index.js';
import { sampleDoc } from './helpers.js';

test('a new document has just an empty page', () => {
  const doc = new DesignDocument({ title: 'Blank' });
  assert.equal(doc.size, 1);
  assert.equal(doc.root.type, 'page');
  assert.deepEqual(doc.root.children, []);
  assert.deepEqual(doc.root.props, defaultProps('page'));
});

test('JSON round trip keeps the document identical', () => {
  const doc = sampleDoc();
  const json = doc.toJSON();
  const again = DesignDocument.fromJSON(JSON.parse(JSON.stringify(json)));
  assert.deepEqual(again.toJSON(), json);
  assert.equal(again.require('e1').parent, 'inner');
});

test('walk visits nodes in paint order', () => {
  const ids = [...sampleDoc().walk()].map((n) => n.id);
  assert.deepEqual(ids, ['page', 'outer', 'r1', 'inner', 'e1', 't1']);
});

test('tree queries', () => {
  const doc = sampleDoc();
  assert.deepEqual(doc.ancestors('e1'), ['inner', 'outer', 'page']);
  assert.equal(doc.isAncestor('outer', 'e1'), true);
  assert.equal(doc.isAncestor('e1', 'outer'), false);
  assert.equal(doc.indexOf('inner'), 1);
  assert.equal(doc.indexOf('page'), -1);
  assert.throws(() => doc.require('missing'), DocumentError);
});

test('missing props are filled with defaults when loading', () => {
  const doc = DesignDocument.fromJSON({
    format: 'treeframe', version: 1, title: 'T', root: 'p',
    nodes: [{ id: 'p', type: 'page', children: ['a'] }, { id: 'a', type: 'rect', props: { x: 5 } }],
  });
  assert.equal(doc.require('a').props.x, 5);
  assert.equal(doc.require('a').props.width, 100);
});

/** @param {object[]} nodes @param {Record<string, unknown>} [patch] */
const withNodes = (nodes, patch = {}) => ({ format: 'treeframe', version: 1, title: 'T', root: 'p', nodes, ...patch });

const INVALID = [
  ['not an object', 'hello', /JSON object/],
  ['wrong format', withNodes([], { format: 'other' }), /format/],
  ['future version', withNodes([], { version: 2 }), /unsupported version/],
  ['root missing', withNodes([{ id: 'q', type: 'page' }]), /root "p" is not in nodes/],
  ['root not a page', withNodes([{ id: 'p', type: 'frame' }]), /root must be a page/],
  ['bad id', withNodes([{ id: 'p', type: 'page', children: ['a b'] }, { id: 'a b', type: 'rect' }]), /id must be/],
  ['duplicate id', withNodes([{ id: 'p', type: 'page' }, { id: 'p', type: 'rect' }]), /duplicate id/],
  ['unknown type', withNodes([{ id: 'p', type: 'page', children: ['a'] }, { id: 'a', type: 'star' }]), /unknown node type/],
  ['bad prop', withNodes([{ id: 'p', type: 'page', children: ['a'] }, { id: 'a', type: 'rect', props: { width: -1 } }]), /width must be between/],
  ['unknown prop', withNodes([{ id: 'p', type: 'page', children: ['a'] }, { id: 'a', type: 'rect', props: { bogus: 1 } }]), /unknown property/],
  ['leaf with children', withNodes([{ id: 'p', type: 'page', children: ['a'] }, { id: 'a', type: 'rect', children: ['b'] }, { id: 'b', type: 'rect' }]), /cannot have children/],
  ['dangling child', withNodes([{ id: 'p', type: 'page', children: ['ghost'] }]), /child "ghost" is not in nodes/],
  ['two parents', withNodes([{ id: 'p', type: 'page', children: ['f', 'a'] }, { id: 'f', type: 'frame', children: ['a'] }, { id: 'a', type: 'rect' }]), /more than once/],
  ['cycle', withNodes([{ id: 'p', type: 'page', children: ['f'] }, { id: 'f', type: 'frame', children: ['g'] }, { id: 'g', type: 'frame', children: ['f'] }]), /more than once/],
  ['orphan', withNodes([{ id: 'p', type: 'page' }, { id: 'a', type: 'rect' }]), /not reachable/],
  ['nested page', withNodes([{ id: 'p', type: 'page', children: ['q'] }, { id: 'q', type: 'page' }]), /can only be the root/],
  ['unsafe font', withNodes([{ id: 'p', type: 'page', children: ['t'] }, { id: 't', type: 'text', props: { fontFamily: 'x"><script>' } }]), /not allowed/],
];

for (const [name, input, pattern] of INVALID) {
  test(`rejects invalid document: ${name}`, () => {
    assert.throws(() => DesignDocument.fromJSON(input), (err) => err instanceof DocumentError && /** @type {RegExp} */ (pattern).test(err.message));
  });
}

test('validateProp covers every kind of property', () => {
  assert.equal(validateProp('rect', 'fill', '#12ab34'), null);
  assert.equal(validateProp('rect', 'fill', '#12ab34cc'), null);
  assert.equal(validateProp('rect', 'fill', 'none'), null);
  assert.match(String(validateProp('rect', 'fill', 'red')), /hex colour/);
  assert.match(String(validateProp('rect', 'x', Number.NaN)), /finite/);
  assert.match(String(validateProp('rect', 'visible', 'yes')), /true or false/);
  assert.match(String(validateProp('text', 'align', 'justify')), /one of/);
  assert.match(String(validateProp('text', 'text', 'x'.repeat(10001))), /at most/);
  assert.match(String(validateProp('rect', 'text', 'hi')), /unknown property/);
});
