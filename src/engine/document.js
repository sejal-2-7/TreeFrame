// @ts-check
/**
 * The design document: a tree of nodes rooted at a single page.
 *
 * The document only exposes reads. All changes go through operations
 * (see ops.js), which validate first and return their own inverse, so every
 * edit can be undone and the tree is never left half-changed.
 */
import { NODE_ID_RE, defaultProps, isContainer, isNodeType, validateProps } from './schema.js';

/** @typedef {import('./schema.js').NodeType} NodeType */

/**
 * A node as it lives inside the document.
 * @typedef {{ id: string, type: NodeType, parent: string | null, children: string[], props: Record<string, any> }} TreeNode
 */

/**
 * A node as it is written to JSON: parents are implied by `children`.
 * @typedef {{ id: string, type: NodeType, props: Record<string, any>, children?: string[] }} SerializedNode
 */

/**
 * @typedef {{ format: string, version: number, title: string, root: string, nodes: SerializedNode[] }} DocumentJSON
 */

export const FORMAT = 'treeframe';
export const FORMAT_VERSION = 1;
export const MAX_NODES = 50000;

export class DocumentError extends Error {
  /** @param {string} message @param {string} [path] where in the input the problem is */
  constructor(message, path) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'DocumentError';
    this.path = path;
  }
}

export class DesignDocument {
  /** @param {{ title?: string, rootId?: string }} [options] */
  constructor({ title = 'Untitled', rootId = 'page' } = {}) {
    if (!NODE_ID_RE.test(rootId)) throw new DocumentError(`invalid root id "${rootId}"`);
    /** @type {string} */
    this.title = title;
    /** @type {string} */
    this.rootId = rootId;
    /** @type {Map<string, TreeNode>} */
    this.nodes = new Map();
    this.nodes.set(rootId, { id: rootId, type: 'page', parent: null, children: [], props: defaultProps('page') });
  }

  /** @returns {TreeNode} */
  get root() {
    return /** @type {TreeNode} */ (this.nodes.get(this.rootId));
  }

  get size() {
    return this.nodes.size;
  }

  /** @param {string} id */
  has(id) {
    return this.nodes.has(id);
  }

  /** @param {string} id @returns {TreeNode | undefined} */
  get(id) {
    return this.nodes.get(id);
  }

  /** @param {string} id @returns {TreeNode} */
  require(id) {
    const node = this.nodes.get(id);
    if (!node) throw new DocumentError(`no node with id "${id}"`);
    return node;
  }

  /** Position of a node among its siblings (-1 for the root). @param {string} id */
  indexOf(id) {
    const node = this.require(id);
    if (node.parent === null) return -1;
    return this.require(node.parent).children.indexOf(id);
  }

  /** True if `ancestorId` is `id` itself or any node above it. @param {string} ancestorId @param {string} id */
  isAncestor(ancestorId, id) {
    /** @type {string | null} */
    let cur = id;
    while (cur !== null) {
      if (cur === ancestorId) return true;
      cur = this.require(cur).parent;
    }
    return false;
  }

  /** Ids from the node's parent up to the root. @param {string} id @returns {string[]} */
  ancestors(id) {
    const out = [];
    let cur = this.require(id).parent;
    while (cur !== null) {
      out.push(cur);
      cur = this.require(cur).parent;
    }
    return out;
  }

  /**
   * Visit a subtree in paint order (parent before children, earlier siblings first).
   * @param {string} [startId]
   * @returns {Generator<TreeNode>}
   */
  *walk(startId = this.rootId) {
    const stack = [startId];
    while (stack.length) {
      const node = this.require(/** @type {string} */ (stack.pop()));
      yield node;
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
  }

  /**
   * A deep copy of a subtree in paint order, suitable for re-inserting it.
   * @param {string} id
   * @returns {SerializedNode[]}
   */
  snapshot(id) {
    return [...this.walk(id)].map(serializeNode);
  }

  /** @returns {DocumentJSON} */
  toJSON() {
    return {
      format: FORMAT,
      version: FORMAT_VERSION,
      title: this.title,
      root: this.rootId,
      nodes: this.snapshot(this.rootId),
    };
  }

  clone() {
    return DesignDocument.fromJSON(this.toJSON());
  }

  /**
   * Build a document from JSON, checking everything: format, ids, types,
   * properties and tree shape. Throws a DocumentError naming the first problem.
   * Properties left out of a node get their defaults.
   * @param {unknown} data
   * @returns {DesignDocument}
   */
  static fromJSON(data) {
    if (!isPlainObject(data)) throw new DocumentError('document must be a JSON object');
    const json = /** @type {Record<string, unknown>} */ (data);
    if (json.format !== FORMAT) throw new DocumentError(`expected format "${FORMAT}"`, 'format');
    if (json.version !== FORMAT_VERSION) {
      throw new DocumentError(`unsupported version ${String(json.version)} (this build reads ${FORMAT_VERSION})`, 'version');
    }
    if (typeof json.title !== 'string' || json.title.length > 200) {
      throw new DocumentError('title must be text of at most 200 characters', 'title');
    }
    if (typeof json.root !== 'string') throw new DocumentError('root must be a node id', 'root');
    if (!Array.isArray(json.nodes)) throw new DocumentError('nodes must be an array', 'nodes');
    if (json.nodes.length > MAX_NODES) throw new DocumentError(`too many nodes (limit ${MAX_NODES})`, 'nodes');

    const parsed = parseNodes(json.nodes, 'nodes');
    const rootNode = parsed.get(json.root);
    if (!rootNode) throw new DocumentError(`root "${json.root}" is not in nodes`, 'root');
    if (rootNode.type !== 'page') throw new DocumentError('root must be a page', 'root');

    const doc = new DesignDocument({ title: json.title, rootId: json.root });
    doc.nodes.clear();
    linkTree(parsed, json.root, doc.nodes, null);
    if (doc.nodes.size !== parsed.size) {
      const orphan = [...parsed.keys()].find((id) => !doc.nodes.has(id));
      throw new DocumentError(`node "${orphan}" is not reachable from the root`, 'nodes');
    }
    return doc;
  }
}

/** @param {TreeNode} node @returns {SerializedNode} */
function serializeNode(node) {
  /** @type {SerializedNode} */
  const out = { id: node.id, type: node.type, props: { ...node.props } };
  if (isContainer(node.type)) out.children = [...node.children];
  return out;
}

/** @param {unknown} value */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate a flat list of serialized nodes (ids, types, props, children lists)
 * without checking how they connect. Used by documents and by insert operations.
 * @param {unknown[]} list
 * @param {string} path
 * @returns {Map<string, SerializedNode>}
 */
export function parseNodes(list, path) {
  /** @type {Map<string, SerializedNode>} */
  const out = new Map();
  list.forEach((raw, i) => {
    const where = `${path}[${i}]`;
    if (!isPlainObject(raw)) throw new DocumentError('node must be an object', where);
    const n = /** @type {Record<string, unknown>} */ (raw);
    if (typeof n.id !== 'string' || !NODE_ID_RE.test(n.id)) {
      throw new DocumentError('id must be 1-64 letters, digits, "-" or "_"', `${where}.id`);
    }
    if (out.has(n.id)) throw new DocumentError(`duplicate id "${n.id}"`, `${where}.id`);
    if (!isNodeType(n.type)) throw new DocumentError(`unknown node type "${String(n.type)}"`, `${where}.type`);
    const props = n.props === undefined ? {} : n.props;
    const errors = validateProps(n.type, props);
    if (errors.length) throw new DocumentError(errors[0], `${where}.props`);

    /** @type {string[] | undefined} */
    let children;
    if (isContainer(n.type)) {
      const c = n.children === undefined ? [] : n.children;
      if (!Array.isArray(c) || !c.every((x) => typeof x === 'string')) {
        throw new DocumentError('children must be a list of ids', `${where}.children`);
      }
      children = [...c];
    } else if (n.children !== undefined && !(Array.isArray(n.children) && n.children.length === 0)) {
      throw new DocumentError(`a ${n.type} cannot have children`, `${where}.children`);
    }
    out.set(n.id, {
      id: n.id,
      type: n.type,
      props: { ...defaultProps(n.type), .../** @type {object} */ (props) },
      children,
    });
  });
  return out;
}

/**
 * Turn parsed nodes into linked tree nodes, starting at `id`. Each node may be
 * reached only once, which rules out cycles and nodes with two parents.
 * @param {Map<string, SerializedNode>} parsed
 * @param {string} id
 * @param {Map<string, TreeNode>} into
 * @param {string | null} parent
 */
export function linkTree(parsed, id, into, parent) {
  /** @type {Array<[string, string | null]>} */
  const stack = [[id, parent]];
  while (stack.length) {
    const [cur, par] = /** @type {[string, string | null]} */ (stack.pop());
    const src = parsed.get(cur);
    if (!src) throw new DocumentError(`child "${cur}" is not in nodes`, 'nodes');
    if (into.has(cur)) throw new DocumentError(`node "${cur}" appears more than once in the tree`, 'nodes');
    if (par !== null && src.type === 'page') throw new DocumentError(`page "${cur}" can only be the root`, 'nodes');
    const children = src.children ? [...src.children] : [];
    into.set(cur, { id: cur, type: src.type, parent: par, children, props: { ...src.props } });
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], cur]);
  }
}
