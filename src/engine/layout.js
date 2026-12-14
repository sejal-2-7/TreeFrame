// @ts-check
/**
 * Layout: turn parent-relative positions into page coordinates.
 *
 * In this version every node is placed absolutely: its x/y are relative to
 * its parent frame (or the page). Frames with `clip` on cut off whatever of
 * their children falls outside them. Text is word-wrapped to its box width.
 *
 * The layout is computed from scratch on every call. It is a pure function of
 * the document, so a smarter layout engine can replace it without touching
 * the rest of the system.
 */

/** @typedef {import('./document.js').DesignDocument} DesignDocument */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {{ x: number, y: number }} Point */
/** @typedef {{ size: number, family: string, weight: string }} Font */
/** @typedef {(text: string, font: Font) => number} MeasureText */

/**
 * @typedef {{
 *   id: string,
 *   world: Rect,
 *   clip: Rect | null,
 *   visible: boolean,
 *   locked: boolean,
 *   depth: number,
 * }} LayoutBox
 *
 * @typedef {{
 *   boxes: Map<string, LayoutBox>,
 *   order: string[],
 *   lines: Map<string, string[]>,
 * }} Layout
 */

// Rough average glyph widths, as a fraction of the font size, for measuring
// text without a browser. The editor passes real canvas measurements instead.
const NARROW = new Set([...'il.,:;!|\'`ijtfr()[]']);
const WIDE = new Set([...'mwMW@%']);

/** @type {MeasureText} */
export function approximateTextWidth(text, font) {
  let units = 0;
  for (const ch of text) {
    if (ch === ' ') units += 0.28;
    else if (NARROW.has(ch)) units += 0.3;
    else if (WIDE.has(ch)) units += 0.85;
    else if (ch >= 'A' && ch <= 'Z') units += 0.66;
    else units += 0.55;
  }
  return units * font.size * (font.weight === 'bold' ? 1.06 : 1);
}

/**
 * Greedy word wrap. Explicit newlines always break; a word wider than the
 * box is broken between characters.
 * @param {string} text
 * @param {number} maxWidth
 * @param {Font} font
 * @param {MeasureText} measure
 * @returns {string[]}
 */
export function wrapText(text, maxWidth, font, measure) {
  /** @type {string[]} */
  const lines = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/ +/).filter((w, i, all) => w !== '' || all.length === 1);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate, font) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      if (measure(word, font) <= maxWidth) {
        line = word;
        continue;
      }
      // The word alone does not fit: break it between characters.
      let piece = '';
      for (const ch of word) {
        if (piece && measure(piece + ch, font) > maxWidth) {
          lines.push(piece);
          piece = '';
        }
        piece += ch;
      }
      line = piece;
    }
    lines.push(line);
  }
  return lines;
}

/** @param {Rect} a @param {Rect} b @returns {Rect} */
export function intersectRects(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/** @param {Rect} r @param {Point} p */
export function rectContains(r, p) {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

/**
 * @param {DesignDocument} doc
 * @param {{ measureText?: MeasureText }} [options]
 * @returns {Layout}
 */
export function computeLayout(doc, { measureText = approximateTextWidth } = {}) {
  /** @type {Map<string, LayoutBox>} */
  const boxes = new Map();
  /** @type {Map<string, string[]>} */
  const lines = new Map();
  /** @type {string[]} */
  const order = [];

  const root = doc.root;
  boxes.set(root.id, {
    id: root.id,
    world: { x: 0, y: 0, width: 0, height: 0 },
    clip: null,
    visible: true,
    locked: false,
    depth: 0,
  });

  // Children inherit their parent's origin, clip, visibility and lock.
  /** @type {Array<{ id: string, origin: Point, clip: Rect | null, visible: boolean, locked: boolean, depth: number }>} */
  const stack = [];
  const pushChildren = (/** @type {string} */ id, /** @type {Point} */ origin, /** @type {Rect | null} */ clip,
    /** @type {boolean} */ visible, /** @type {boolean} */ locked, /** @type {number} */ depth) => {
    const kids = doc.require(id).children;
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], origin, clip, visible, locked, depth });
  };
  pushChildren(root.id, { x: 0, y: 0 }, null, true, false, 1);

  while (stack.length) {
    const item = /** @type {(typeof stack)[number]} */ (stack.pop());
    const node = doc.require(item.id);
    const p = node.props;
    const world = { x: item.origin.x + p.x, y: item.origin.y + p.y, width: p.width, height: p.height };
    const visible = item.visible && p.visible !== false;
    const locked = item.locked || p.locked === true;
    boxes.set(node.id, { id: node.id, world, clip: item.clip, visible, locked, depth: item.depth });
    order.push(node.id);

    if (node.type === 'text') {
      const font = { size: p.fontSize, family: p.fontFamily, weight: p.fontWeight };
      lines.set(node.id, wrapText(p.text, p.width, font, measureText));
    }
    if (node.type === 'frame') {
      const childClip = p.clip ? (item.clip ? intersectRects(item.clip, world) : world) : item.clip;
      pushChildren(node.id, { x: world.x, y: world.y }, childClip, visible, locked, item.depth + 1);
    }
  }
  return { boxes, order, lines };
}

/**
 * The topmost node under a point: visible, not locked, inside every clip
 * above it. Ellipses are tested against their actual outline.
 * @param {DesignDocument} doc
 * @param {Layout} layout
 * @param {Point} point page coordinates
 * @returns {string | null}
 */
export function hitTest(doc, layout, point) {
  for (let i = layout.order.length - 1; i >= 0; i--) {
    const box = /** @type {LayoutBox} */ (layout.boxes.get(layout.order[i]));
    if (!box.visible || box.locked) continue;
    if (box.clip && !rectContains(box.clip, point)) continue;
    if (!rectContains(box.world, point)) continue;
    if (doc.require(box.id).type === 'ellipse' && !ellipseContains(box.world, point)) continue;
    return box.id;
  }
  return null;
}

/** @param {Rect} r @param {Point} p */
function ellipseContains(r, p) {
  if (r.width === 0 || r.height === 0) return false;
  const nx = (p.x - (r.x + r.width / 2)) / (r.width / 2);
  const ny = (p.y - (r.y + r.height / 2)) / (r.height / 2);
  return nx * nx + ny * ny <= 1;
}

/**
 * The innermost visible frame containing a point, or the page if none does.
 * Used to decide where a new or dropped node belongs. `exclude` skips a node
 * and everything inside it (a node cannot be dropped into itself).
 * @param {DesignDocument} doc
 * @param {Layout} layout
 * @param {Point} point
 * @param {string} [exclude]
 * @returns {string}
 */
export function frameAt(doc, layout, point, exclude) {
  for (let i = layout.order.length - 1; i >= 0; i--) {
    const id = layout.order[i];
    const node = doc.require(id);
    if (node.type !== 'frame') continue;
    if (exclude !== undefined && doc.isAncestor(exclude, id)) continue;
    const box = /** @type {LayoutBox} */ (layout.boxes.get(id));
    if (!box.visible) continue;
    if (box.clip && !rectContains(box.clip, point)) continue;
    if (rectContains(box.world, point)) return id;
  }
  return doc.rootId;
}

/**
 * Where a container's children are measured from, in page coordinates.
 * @param {Layout} layout @param {string} containerId @returns {Point}
 */
export function originOf(layout, containerId) {
  const box = layout.boxes.get(containerId);
  return box ? { x: box.world.x, y: box.world.y } : { x: 0, y: 0 };
}

/**
 * The smallest rectangle around every visible node, or null for an empty page.
 * @param {Layout} layout @returns {Rect | null}
 */
export function contentBounds(layout) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of layout.order) {
    const box = /** @type {LayoutBox} */ (layout.boxes.get(id));
    if (!box.visible) continue;
    const r = box.clip ? intersectRects(box.clip, box.world) : box.world;
    if (box.clip && (r.width === 0 || r.height === 0)) continue;
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return minX === Infinity ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
