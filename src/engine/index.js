// @ts-check
/** Public entry point of the Treeframe engine. Runs unchanged in Node and in the browser. */
export {
  SCHEMA, NODE_TYPES, NODE_ID_RE, isNodeType, isContainer, propSpec, defaultProps, validateProp, validateProps,
} from './schema.js';
export { DesignDocument, DocumentError, FORMAT, FORMAT_VERSION } from './document.js';
export { applyOp, applyOps, OpError, insertNode, duplicateNode } from './ops.js';
export { History } from './history.js';
export {
  computeLayout, hitTest, frameAt, originOf, contentBounds, wrapText, approximateTextWidth, intersectRects, rectContains,
} from './layout.js';
export { renderBody, renderSVG, escapeXml } from './render-svg.js';
export { createIdGenerator } from './ids.js';
