// @ts-check
/**
 * Operations: the only way to change a document.
 *
 * There are four:
 *   insert  add a subtree under a container at an index
 *   delete  remove a node and everything under it
 *   move    reparent and/or reorder a node
 *   set     change some properties of a node
 *
 * applyOp checks an operation completely before touching the document, then
 * returns the inverse operation. Applying the inverse restores the document
 * exactly, which is what undo/redo (history.js) is built on.
 */
import { DocumentError, isPlainObject, linkTree, parseNodes } from './document.js';
import { defaultProps, isContainer, validateProp } from './schema.js';

/** @typedef {import('./document.js').DesignDocument} DesignDocument */
/** @typedef {import('./document.js').SerializedNode} SerializedNode */
/** @typedef {import('./document.js').TreeNode} TreeNode */
/** @typedef {import('./schema.js').NodeType} NodeType */

/**
 * @typedef {{ type: 'insert', parent: string, index: number, nodes: SerializedNode[] }} InsertOp
 * @typedef {{ type: 'delete', id: string }} DeleteOp
 * @typedef {{ type: 'move', id: string, parent: string, index: number }} MoveOp
 * @typedef {{ type: 'set', id: string, props: Record<string, any> }} SetOp
 * @typedef {InsertOp | DeleteOp | MoveOp | SetOp} Op
 */

export class OpError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'OpError';
  }
}

/**
 * Apply one operation. Throws OpError (and leaves the document untouched)
 * if the operation is not valid for the document's current state.
 * @param {DesignDocument} doc
 * @param {Op} op
 * @returns {Op} the inverse operation
 */
export function applyOp(doc, op) {
  if (!isPlainObject(op)) throw new OpError('operation must be an object');
  switch (op.type) {
    case 'insert': return applyInsert(doc, op);
    case 'delete': return applyDelete(doc, op);
    case 'move': return applyMove(doc, op);
    case 'set': return applySet(doc, op);
    default: throw new OpError(`unknown operation type "${String(/** @type {any} */ (op).type)}"`);
  }
}

/**
 * Apply several operations as one unit: either all succeed or the document
 * is rolled back to where it started.
 * @param {DesignDocument} doc
 * @param {Op[]} ops
 * @returns {Op[]} inverses, in the order the operations were applied
 */
export function applyOps(doc, ops) {
  /** @type {Op[]} */
  const inverses = [];
  try {
    for (const op of ops) inverses.push(applyOp(doc, op));
  } catch (err) {
    for (let i = inverses.length - 1; i >= 0; i--) applyOp(doc, inverses[i]);
    throw err;
  }
  return inverses;
}

/** @param {DesignDocument} doc @param {string} id */
function requireNode(doc, id) {
  if (typeof id !== 'string') throw new OpError('id must be a string');
  const node = doc.get(id);
  if (!node) throw new OpError(`no node with id "${id}"`);
  return node;
}

/** @param {DesignDocument} doc @param {string} id */
function requireContainer(doc, id) {
  const node = requireNode(doc, id);
  if (!isContainer(node.type)) throw new OpError(`a ${node.type} cannot contain other nodes`);
  return node;
}

/** @param {unknown} index @param {number} max */
function checkIndex(index, max) {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > max) {
    throw new OpError(`index must be a whole number from 0 to ${max}`);
  }
}

/** @param {DesignDocument} doc @param {InsertOp} op @returns {Op} */
function applyInsert(doc, op) {
  const parent = requireContainer(doc, op.parent);
  checkIndex(op.index, parent.children.length);
  if (!Array.isArray(op.nodes) || op.nodes.length === 0) throw new OpError('insert needs at least one node');

  /** @type {Map<string, TreeNode>} */
  const linked = new Map();
  try {
    const parsed = parseNodes(op.nodes, 'nodes');
    const rootId = op.nodes[0].id;
    linkTree(parsed, rootId, linked, parent.id);
    if (linked.size !== parsed.size) throw new DocumentError('every inserted node must be inside the first one');
    if (linked.get(rootId)?.type === 'page') throw new DocumentError('a page cannot be inserted');
  } catch (err) {
    if (err instanceof DocumentError) throw new OpError(`invalid insert: ${err.message}`);
    throw err;
  }
  for (const id of linked.keys()) {
    if (doc.has(id)) throw new OpError(`id "${id}" is already used`);
  }

  for (const [id, node] of linked) doc.nodes.set(id, node);
  const rootId = op.nodes[0].id;
  parent.children.splice(op.index, 0, rootId);
  return { type: 'delete', id: rootId };
}

/** @param {DesignDocument} doc @param {DeleteOp} op @returns {Op} */
function applyDelete(doc, op) {
  const node = requireNode(doc, op.id);
  if (node.parent === null) throw new OpError('the page cannot be deleted');
  const parent = doc.require(node.parent);
  const index = parent.children.indexOf(node.id);
  const nodes = doc.snapshot(node.id);

  for (const n of nodes) doc.nodes.delete(n.id);
  parent.children.splice(index, 1);
  return { type: 'insert', parent: parent.id, index, nodes };
}

/** @param {DesignDocument} doc @param {MoveOp} op @returns {Op} */
function applyMove(doc, op) {
  const node = requireNode(doc, op.id);
  if (node.parent === null) throw new OpError('the page cannot be moved');
  const target = requireContainer(doc, op.parent);
  if (doc.isAncestor(node.id, target.id)) throw new OpError('a node cannot be moved inside itself');

  const oldParent = doc.require(node.parent);
  const oldIndex = oldParent.children.indexOf(node.id);
  const max = target === oldParent ? target.children.length - 1 : target.children.length;
  checkIndex(op.index, max);

  oldParent.children.splice(oldIndex, 1);
  target.children.splice(op.index, 0, node.id);
  node.parent = target.id;
  return { type: 'move', id: node.id, parent: oldParent.id, index: oldIndex };
}

/** @param {DesignDocument} doc @param {SetOp} op @returns {Op} */
function applySet(doc, op) {
  const node = requireNode(doc, op.id);
  if (!isPlainObject(op.props) || Object.keys(op.props).length === 0) {
    throw new OpError('set needs at least one property');
  }
  for (const [key, value] of Object.entries(op.props)) {
    const err = validateProp(node.type, key, value);
    if (err) throw new OpError(err);
  }
  /** @type {Record<string, any>} */
  const previous = {};
  for (const [key, value] of Object.entries(op.props)) {
    previous[key] = node.props[key];
    node.props[key] = value;
  }
  return { type: 'set', id: node.id, props: previous };
}

// ---------------------------------------------------------------------------
// Builders for common edits. They only create operations; nothing is applied.

/**
 * An operation that creates a single new node.
 * @param {{ id: string, type: NodeType, parent: string, index: number, props?: Record<string, any> }} spec
 * @returns {InsertOp}
 */
export function insertNode({ id, type, parent, index, props = {} }) {
  /** @type {SerializedNode} */
  const node = { id, type, props: { ...defaultProps(type), ...props } };
  if (isContainer(type)) node.children = [];
  return { type: 'insert', parent, index, nodes: [node] };
}

/**
 * An operation that copies a subtree with fresh ids, placed just after the
 * original and shifted by (dx, dy).
 * @param {DesignDocument} doc
 * @param {string} id
 * @param {() => string} newId
 * @param {{ dx?: number, dy?: number }} [offset]
 * @returns {InsertOp}
 */
export function duplicateNode(doc, id, newId, { dx = 0, dy = 0 } = {}) {
  const node = doc.require(id);
  if (node.parent === null) throw new OpError('the page cannot be duplicated');
  const snapshot = doc.snapshot(id);
  /** @type {Map<string, string>} */
  const renamed = new Map(snapshot.map((n) => [n.id, newId()]));
  const nodes = snapshot.map((n, i) => {
    const copy = {
      id: /** @type {string} */ (renamed.get(n.id)),
      type: n.type,
      props: { ...n.props },
      ...(n.children ? { children: n.children.map((c) => /** @type {string} */ (renamed.get(c))) } : {}),
    };
    if (i === 0) {
      copy.props.x += dx;
      copy.props.y += dy;
    }
    return copy;
  });
  return { type: 'insert', parent: node.parent, index: doc.indexOf(id) + 1, nodes };
}
