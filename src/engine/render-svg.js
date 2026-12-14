// @ts-check
/**
 * SVG renderer. Works anywhere (Node or browser) because it only builds a
 * string. All text and attribute values are escaped.
 */
import { computeLayout, contentBounds } from './layout.js';

/** @typedef {import('./document.js').DesignDocument} DesignDocument */
/** @typedef {import('./layout.js').Layout} Layout */
/** @typedef {import('./layout.js').Rect} Rect */
/** @typedef {import('./layout.js').MeasureText} MeasureText */

/** @param {unknown} value */
export function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Short, stable number formatting. @param {number} n */
function fmt(n) {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

/** @param {Record<string, string | number | undefined | null>} attrs */
function attrs(attrs) {
  let out = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    out += ` ${k}="${escapeXml(typeof v === 'number' ? fmt(v) : v)}"`;
  }
  return out;
}

/** @param {Record<string, any>} p */
function paintAttrs(p) {
  const hasStroke = p.stroke !== 'none' && p.strokeWidth > 0;
  return {
    fill: p.fill,
    stroke: hasStroke ? p.stroke : undefined,
    'stroke-width': hasStroke ? p.strokeWidth : undefined,
  };
}

const ANCHOR = { left: 'start', center: 'middle', right: 'end' };

/**
 * Markup for everything on the page (without the page background), using
 * page coordinates. `idPrefix` keeps clip-path ids unique if several
 * documents share one HTML page.
 * @param {DesignDocument} doc
 * @param {Layout} layout
 * @param {{ idPrefix?: string }} [options]
 * @returns {string}
 */
export function renderBody(doc, layout, { idPrefix = 'tf' } = {}) {
  /** @param {string} id @returns {string} */
  const renderNode = (id) => {
    const node = doc.require(id);
    const box = layout.boxes.get(id);
    if (!box || !box.visible) return '';
    const p = node.props;
    const w = box.world;
    let inner = '';

    switch (node.type) {
      case 'frame': {
        inner += `<rect${attrs({ x: w.x, y: w.y, width: w.width, height: w.height, rx: p.cornerRadius || undefined, ...paintAttrs(p) })}/>`;
        const kids = node.children.map(renderNode).join('');
        if (kids && p.clip) {
          const clipId = `${idPrefix}-clip-${node.id}`;
          inner += `<clipPath${attrs({ id: clipId })}><rect${attrs({ x: w.x, y: w.y, width: w.width, height: w.height, rx: p.cornerRadius || undefined })}/></clipPath>`;
          inner += `<g${attrs({ 'clip-path': `url(#${clipId})` })}>${kids}</g>`;
        } else {
          inner += kids;
        }
        break;
      }
      case 'rect':
        inner = `<rect${attrs({ x: w.x, y: w.y, width: w.width, height: w.height, rx: p.cornerRadius || undefined, ...paintAttrs(p) })}/>`;
        break;
      case 'ellipse':
        inner = `<ellipse${attrs({ cx: w.x + w.width / 2, cy: w.y + w.height / 2, rx: w.width / 2, ry: w.height / 2, ...paintAttrs(p) })}/>`;
        break;
      case 'text': {
        const lines = layout.lines.get(id) ?? [p.text];
        const lineGap = p.fontSize * p.lineHeight;
        const anchor = /** @type {keyof typeof ANCHOR} */ (p.align);
        const tx = anchor === 'center' ? w.x + w.width / 2 : anchor === 'right' ? w.x + w.width : w.x;
        // Place the first baseline so the line box is centred on the font size.
        const firstBaseline = w.y + (lineGap - p.fontSize) / 2 + p.fontSize * 0.8;
        const spans = lines
          .map((line, i) => `<tspan${attrs({ x: tx, y: firstBaseline + i * lineGap })}>${escapeXml(line)}</tspan>`)
          .join('');
        inner = `<text${attrs({
          'font-size': p.fontSize,
          'font-family': p.fontFamily,
          'font-weight': p.fontWeight,
          fill: p.color,
          'text-anchor': ANCHOR[anchor],
          'xml:space': 'preserve',
        })}>${spans}</text>`;
        break;
      }
      default:
        return '';
    }
    return `<g${attrs({ 'data-id': node.id, opacity: p.opacity < 1 ? p.opacity : undefined })}>${inner}</g>`;
  };

  return doc.root.children.map(renderNode).join('');
}

/**
 * A complete, standalone SVG file for the document.
 * @param {DesignDocument} doc
 * @param {{ layout?: Layout, measureText?: MeasureText, padding?: number, viewBox?: Rect }} [options]
 *   Without a viewBox, the drawing is framed around the content plus padding.
 * @returns {string}
 */
export function renderSVG(doc, { layout, measureText, padding = 32, viewBox } = {}) {
  const lay = layout ?? computeLayout(doc, { measureText });
  const bounds = contentBounds(lay) ?? { x: 0, y: 0, width: 0, height: 0 };
  const vb = viewBox ?? {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
  };
  const background = doc.root.props.background;
  const bg = background === 'none' ? '' : `<rect${attrs({ x: vb.x, y: vb.y, width: vb.width, height: vb.height, fill: background })}/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg"${attrs({
    viewBox: `${fmt(vb.x)} ${fmt(vb.y)} ${fmt(vb.width)} ${fmt(vb.height)}`,
    width: vb.width,
    height: vb.height,
  })}><title>${escapeXml(doc.title)}</title>${bg}${renderBody(doc, lay)}</svg>\n`;
}
