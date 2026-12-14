// @ts-check
/**
 * Node types, the properties each one carries, and the rules for those
 * properties. Documents and operations are both validated against this table,
 * so a value that breaks a rule never enters the tree.
 */

/** @typedef {'page' | 'frame' | 'rect' | 'ellipse' | 'text'} NodeType */

/**
 * @typedef {{ kind: 'number', min: number, max: number, default: number }
 *   | { kind: 'boolean', default: boolean }
 *   | { kind: 'color', default: string }
 *   | { kind: 'string', default: string, maxLength: number, pattern?: RegExp, multiline?: boolean }
 *   | { kind: 'enum', values: readonly string[], default: string }} PropSpec
 */

/** Node ids end up in SVG attributes and clip-path references, so keep them plain. */
export const NODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const COLOR_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const FONT_FAMILY_RE = /^[A-Za-z0-9 ,_-]{1,100}$/;
const COORD_LIMIT = 1e6;

/** @returns {PropSpec} */
const num = (/** @type {number} */ min, /** @type {number} */ max, /** @type {number} */ def) => ({
  kind: 'number', min, max, default: def,
});
/** @returns {PropSpec} */
const bool = (/** @type {boolean} */ def) => ({ kind: 'boolean', default: def });
/** @returns {PropSpec} */
const color = (/** @type {string} */ def) => ({ kind: 'color', default: def });
/** @returns {PropSpec} */
const str = (/** @type {string} */ def, maxLength = 200, /** @type {Partial<{pattern: RegExp, multiline: boolean}>} */ extra = {}) => ({
  kind: 'string', default: def, maxLength, ...extra,
});
/** @returns {PropSpec} */
const oneOf = (/** @type {readonly string[]} */ values, /** @type {string} */ def) => ({ kind: 'enum', values, default: def });

const COMMON = {
  name: str(''),
  visible: bool(true),
  locked: bool(false),
  opacity: num(0, 1, 1),
};

const BOX = {
  x: num(-COORD_LIMIT, COORD_LIMIT, 0),
  y: num(-COORD_LIMIT, COORD_LIMIT, 0),
  width: num(0, COORD_LIMIT, 100),
  height: num(0, COORD_LIMIT, 100),
};

const PAINT = {
  fill: color('#d9d9d9'),
  stroke: color('none'),
  strokeWidth: num(0, 1000, 0),
};

/** @type {Record<NodeType, Record<string, PropSpec>>} */
export const SCHEMA = {
  page: {
    name: str('Page'),
    background: color('#f5f5f5'),
  },
  frame: {
    ...COMMON, ...BOX, ...PAINT,
    fill: color('#ffffff'),
    cornerRadius: num(0, COORD_LIMIT, 0),
    clip: bool(true),
  },
  rect: {
    ...COMMON, ...BOX, ...PAINT,
    cornerRadius: num(0, COORD_LIMIT, 0),
  },
  ellipse: {
    ...COMMON, ...BOX, ...PAINT,
  },
  text: {
    ...COMMON, ...BOX,
    width: num(0, COORD_LIMIT, 200),
    height: num(0, COORD_LIMIT, 40),
    text: str('Text', 10000, { multiline: true }),
    color: color('#1a1a1a'),
    fontSize: num(1, 1000, 16),
    fontFamily: str('system-ui, sans-serif', 100, { pattern: FONT_FAMILY_RE }),
    fontWeight: oneOf(['normal', 'bold'], 'normal'),
    align: oneOf(['left', 'center', 'right'], 'left'),
    lineHeight: num(0.5, 5, 1.3),
  },
};

/** @type {readonly NodeType[]} */
export const NODE_TYPES = /** @type {NodeType[]} */ (Object.keys(SCHEMA));

const CONTAINERS = new Set(['page', 'frame']);

const hasOwn = (/** @type {object} */ obj, /** @type {string} */ key) => Object.prototype.hasOwnProperty.call(obj, key);

/** @param {unknown} value @returns {value is NodeType} */
export function isNodeType(value) {
  return typeof value === 'string' && hasOwn(SCHEMA, value);
}

/** Containers (the page and frames) hold children; shapes and text do not. */
export function isContainer(/** @type {string} */ type) {
  return CONTAINERS.has(type);
}

/** @param {NodeType} type @param {string} key @returns {PropSpec | undefined} */
export function propSpec(type, key) {
  const specs = SCHEMA[type];
  return hasOwn(specs, key) ? specs[key] : undefined;
}

/** @param {NodeType} type @returns {Record<string, any>} */
export function defaultProps(type) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, spec] of Object.entries(SCHEMA[type])) out[key] = spec.default;
  return out;
}

/**
 * Check one property value. Returns a readable error, or null when valid.
 * @param {NodeType} type @param {string} key @param {unknown} value
 * @returns {string | null}
 */
export function validateProp(type, key, value) {
  const spec = propSpec(type, key);
  if (!spec) return `unknown property "${key}" for ${type}`;
  switch (spec.kind) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${key} must be a finite number`;
      if (value < spec.min || value > spec.max) return `${key} must be between ${spec.min} and ${spec.max}`;
      return null;
    case 'boolean':
      return typeof value === 'boolean' ? null : `${key} must be true or false`;
    case 'color':
      return typeof value === 'string' && (value === 'none' || COLOR_RE.test(value))
        ? null
        : `${key} must be a hex colour such as #3366ff, or "none"`;
    case 'string':
      if (typeof value !== 'string') return `${key} must be text`;
      if (value.length > spec.maxLength) return `${key} must be at most ${spec.maxLength} characters`;
      if (spec.pattern && !spec.pattern.test(value)) return `${key} contains characters that are not allowed`;
      return null;
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value)
        ? null
        : `${key} must be one of ${spec.values.join(', ')}`;
  }
}

/**
 * Check a whole props object. Returns a list of errors (empty when valid).
 * @param {NodeType} type @param {unknown} props
 * @returns {string[]}
 */
export function validateProps(type, props) {
  if (props === null || typeof props !== 'object' || Array.isArray(props)) return ['props must be an object'];
  /** @type {string[]} */
  const errors = [];
  for (const [key, value] of Object.entries(props)) {
    const err = validateProp(type, key, value);
    if (err) errors.push(err);
  }
  return errors;
}
