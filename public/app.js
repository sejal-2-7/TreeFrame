// @ts-check
/**
 * The Treeframe editor. All document changes go through History.transact,
 * so everything here is undoable; the UI just turns gestures into operations
 * and redraws from the document.
 */
import {
  DesignDocument, History, SCHEMA, computeLayout, contentBounds, createIdGenerator, duplicateNode, frameAt,
  hitTest, insertNode, originOf, renderBody, renderSVG, validateProp,
} from '/engine/index.js';

/** @typedef {import('/engine/layout.js').Layout} Layout */
/** @typedef {import('/engine/layout.js').Point} Point */
/** @typedef {import('/engine/ops.js').Op} Op */
/** @typedef {import('/engine/schema.js').NodeType} NodeType */

/** @template {Element} T @param {string} sel @returns {T} */
const $ = (sel) => /** @type {T} */ (document.querySelector(sel));

const els = {
  canvas: /** @type {SVGSVGElement} */ ($('#canvas')),
  viewport: $('#viewport'),
  content: $('#content'),
  overlay: $('#overlay'),
  layers: /** @type {HTMLUListElement} */ ($('#layers')),
  props: /** @type {HTMLDivElement} */ ($('#props')),
  title: /** @type {HTMLInputElement} */ ($('#title')),
  docSelect: /** @type {HTMLSelectElement} */ ($('#doc-select')),
  status: /** @type {HTMLSpanElement} */ ($('#status')),
  undo: /** @type {HTMLButtonElement} */ ($('#undo')),
  redo: /** @type {HTMLButtonElement} */ ($('#redo')),
  zoomLabel: /** @type {HTMLSpanElement} */ ($('#zoom-label')),
  errorBanner: /** @type {HTMLDivElement} */ ($('#error-banner')),
};

const TOOL_KEYS = { v: 'select', f: 'frame', r: 'rect', o: 'ellipse', t: 'text' };
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;

const state = {
  /** @type {string | null} */ docId: null,
  doc: new DesignDocument(),
  /** @type {History} */ history: /** @type {any} */ (null),
  /** @type {Layout} */ layout: /** @type {any} */ (null),
  /** @type {string | null} */ selected: null,
  /** @type {string | null} */ hovered: null,
  tool: 'select',
  view: { x: 0, y: 0, zoom: 1 },
  dirty: false,
  savedJson: '',
  spaceDown: false,
  newId: () => '',
  /** @type {any} */ gesture: null,
  gestureCounter: 0,
  /** @type {string | null} */ propsFor: null,
};

// ---------------------------------------------------------------------------
// Text measurement with the browser's real fonts.

const measureCtx = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
const measureCache = new Map();
/** @param {string} text @param {{ size: number, family: string, weight: string }} font */
function measureText(text, font) {
  const css = `${font.weight} ${font.size}px ${font.family}`;
  const key = `${css}\u0000${text}`;
  let width = measureCache.get(key);
  if (width === undefined) {
    if (measureCache.size > 20000) measureCache.clear();
    measureCtx.font = css;
    width = measureCtx.measureText(text).width;
    measureCache.set(key, width);
  }
  return width;
}

// ---------------------------------------------------------------------------
// Server API

/** @param {string} path @param {RequestInit} [init] */
async function api(path, init) {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (res.status === 204) return null;
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `request failed (${res.status})`);
  return body;
}

/** @param {string} message */
function showError(message) {
  els.errorBanner.textContent = message;
  els.errorBanner.hidden = false;
  clearTimeout(/** @type {any} */ (showError).timer);
  /** @type {any} */ (showError).timer = setTimeout(() => { els.errorBanner.hidden = true; }, 4000);
}

async function refreshDocList() {
  /** @type {{ id: string, title: string }[]} */
  const docs = await api('/api/docs');
  els.docSelect.replaceChildren(...docs.map((d) => {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = d.title;
    return opt;
  }));
  if (state.docId) els.docSelect.value = state.docId;
  return docs;
}

/** @param {string} id */
async function openDoc(id) {
  if (state.dirty && !confirm('Discard unsaved changes?')) {
    if (state.docId) els.docSelect.value = state.docId;
    return;
  }
  const json = await api(`/api/docs/${encodeURIComponent(id)}`);
  loadDocument(id, DesignDocument.fromJSON(json));
}

/** @param {string} id @param {DesignDocument} doc */
function loadDocument(id, doc) {
  state.docId = id;
  state.doc = doc;
  state.history = new History(doc);
  state.history.onChange(() => {
    updateDirty();
    render();
  });
  state.newId = createIdGenerator({ taken: (candidate) => doc.has(candidate) });
  state.selected = null;
  state.propsFor = null;
  els.title.value = doc.title;
  els.docSelect.value = id;
  render();
  fitToContent();
  markSaved();
}

async function save() {
  if (!state.docId) return;
  try {
    await api(`/api/docs/${encodeURIComponent(state.docId)}`, { method: 'PUT', body: JSON.stringify(state.doc.toJSON()) });
    markSaved();
    await refreshDocList();
  } catch (err) {
    showError(`Save failed: ${/** @type {Error} */ (err).message}`);
  }
}

async function newDocument() {
  if (state.dirty && !confirm('Discard unsaved changes?')) return;
  const title = prompt('Title for the new document', 'Untitled');
  if (title === null) return;
  const { id } = await api('/api/docs', { method: 'POST', body: JSON.stringify({ title }) });
  state.dirty = false;
  await refreshDocList();
  await openDoc(id);
}

function markSaved() {
  state.savedJson = JSON.stringify(state.doc.toJSON());
  updateDirty();
}

/** Unsaved means different from the last save, so undoing back to it counts as saved. */
function updateDirty() {
  const dirty = JSON.stringify(state.doc.toJSON()) !== state.savedJson;
  state.dirty = dirty;
  els.status.textContent = dirty ? 'Unsaved' : 'Saved';
  els.status.classList.toggle('unsaved', dirty);
}

function exportSvg() {
  const svg = renderSVG(state.doc, { layout: state.layout });
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.doc.title.replace(/[^\w -]+/g, '').trim() || 'design'}.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Editing helpers. Each turns an intent into operations.

/** @param {Op[]} ops @param {{ label?: string, coalesce?: string }} [options] */
function edit(ops, options) {
  try {
    state.history.transact(ops, options);
    return true;
  } catch (err) {
    showError(/** @type {Error} */ (err).message);
    return false;
  }
}

/** @param {string} type */
function nextName(type) {
  const label = type[0].toUpperCase() + type.slice(1);
  let n = 1;
  for (const node of state.doc.walk()) if (node.type === type) n++;
  return `${label} ${n}`;
}

/**
 * Move a node under a new parent without changing where it appears on the page.
 * @param {string} id @param {string} parentId @param {string} [coalesce]
 */
function reparent(id, parentId, coalesce) {
  const box = state.layout.boxes.get(id);
  const parent = state.doc.get(parentId);
  if (!box || !parent) return;
  const origin = originOf(state.layout, parentId);
  edit([
    { type: 'move', id, parent: parentId, index: parent.children.length },
    { type: 'set', id, props: { x: Math.round(box.world.x - origin.x), y: Math.round(box.world.y - origin.y) } },
  ], { label: 'Move into frame', coalesce });
}

/** @param {1 | -1} direction 1 brings forward (drawn later), -1 sends backward */
function restack(direction) {
  const id = state.selected;
  if (!id) return;
  const node = state.doc.require(id);
  if (node.parent === null) return;
  const index = state.doc.indexOf(id);
  const siblings = state.doc.require(node.parent).children.length;
  const target = index + direction;
  if (target < 0 || target >= siblings) return;
  edit([{ type: 'move', id, parent: node.parent, index: target }], { label: direction > 0 ? 'Bring forward' : 'Send backward' });
}

function deleteSelected() {
  if (!state.selected || state.selected === state.doc.rootId) return;
  const id = state.selected;
  state.selected = null;
  edit([{ type: 'delete', id }], { label: 'Delete' });
}

function duplicateSelected() {
  if (!state.selected || state.selected === state.doc.rootId) return;
  const op = duplicateNode(state.doc, state.selected, state.newId, { dx: 16, dy: 16 });
  if (edit([op], { label: 'Duplicate' })) select(op.nodes[0].id);
}

/** @param {number} dx @param {number} dy */
function nudge(dx, dy) {
  const id = state.selected;
  if (!id || id === state.doc.rootId) return;
  const p = state.doc.require(id).props;
  edit([{ type: 'set', id, props: { x: p.x + dx, y: p.y + dy } }], { label: 'Nudge', coalesce: `nudge:${id}:${state.gestureCounter}` });
}

/** @param {string | null} id */
function select(id) {
  state.selected = id;
  render();
}

/** @param {string} tool */
function setTool(tool) {
  state.tool = tool;
  for (const btn of document.querySelectorAll('[data-tool]')) {
    btn.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (btn).dataset.tool === tool));
  }
  els.canvas.classList.toggle('creating', tool !== 'select');
}

// ---------------------------------------------------------------------------
// Viewport

/** @param {{ clientX: number, clientY: number }} e @returns {Point} */
function toWorld(e) {
  const r = els.canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left - state.view.x) / state.view.zoom, y: (e.clientY - r.top - state.view.y) / state.view.zoom };
}

/** @param {number} zoom @param {Point} [anchor] screen point (relative to the canvas) that stays fixed */
function zoomTo(zoom, anchor) {
  const r = els.canvas.getBoundingClientRect();
  const a = anchor ?? { x: r.width / 2, y: r.height / 2 };
  const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  const wx = (a.x - state.view.x) / state.view.zoom;
  const wy = (a.y - state.view.y) / state.view.zoom;
  state.view = { zoom: z, x: a.x - wx * z, y: a.y - wy * z };
  applyView();
}

function fitToContent() {
  const r = els.canvas.getBoundingClientRect();
  const b = contentBounds(state.layout);
  if (!b || r.width === 0) {
    state.view = { x: 40, y: 40, zoom: 1 };
  } else {
    const pad = 48;
    const zoom = Math.min(2, Math.max(MIN_ZOOM, Math.min((r.width - pad * 2) / Math.max(b.width, 1), (r.height - pad * 2) / Math.max(b.height, 1))));
    state.view = {
      zoom,
      x: (r.width - b.width * zoom) / 2 - b.x * zoom,
      y: (r.height - b.height * zoom) / 2 - b.y * zoom,
    };
  }
  applyView();
}

function applyView() {
  const { x, y, zoom } = state.view;
  els.viewport.setAttribute('transform', `translate(${x} ${y}) scale(${zoom})`);
  els.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  drawOverlay();
}

// ---------------------------------------------------------------------------
// Rendering

function render() {
  const doc = state.doc;
  if (state.selected && !doc.has(state.selected)) state.selected = null;
  if (state.hovered && !doc.has(state.hovered)) state.hovered = null;
  state.layout = computeLayout(doc, { measureText });
  els.content.innerHTML = renderBody(doc, state.layout);
  const bg = doc.root.props.background;
  els.canvas.style.background = bg === 'none' ? '#ffffff' : bg;
  applyView();
  renderLayers();
  renderProps();
  els.undo.disabled = !state.history.canUndo;
  els.redo.disabled = !state.history.canRedo;
  if (document.activeElement !== els.title) els.title.value = doc.title;
}

/** @param {{ x: number, y: number, width: number, height: number }} r */
function toScreenRect(r) {
  const { x, y, zoom } = state.view;
  return { x: r.x * zoom + x, y: r.y * zoom + y, width: r.width * zoom, height: r.height * zoom };
}

const HANDLES = ['nw', 'ne', 'sw', 'se'];

function drawOverlay() {
  if (!state.layout) return;
  let out = '';
  const hov = state.hovered && state.hovered !== state.selected ? state.layout.boxes.get(state.hovered) : null;
  if (hov) {
    const r = toScreenRect(hov.world);
    out += `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="none" stroke="#2f6fed" stroke-width="1" stroke-dasharray="4 3"/>`;
  }
  const sel = state.selected ? state.layout.boxes.get(state.selected) : null;
  if (sel && state.selected !== state.doc.rootId) {
    const r = toScreenRect(sel.world);
    out += `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="none" stroke="#2f6fed" stroke-width="1.5"/>`;
    if (!sel.locked) {
      for (const h of HANDLES) {
        const hx = h.includes('w') ? r.x : r.x + r.width;
        const hy = h.includes('n') ? r.y : r.y + r.height;
        out += `<rect data-handle="${h}" x="${hx - 4}" y="${hy - 4}" width="8" height="8" fill="#fff" stroke="#2f6fed" stroke-width="1.5" class="handle-${h}"/>`;
      }
    }
  }
  const g = state.gesture;
  if (g?.kind === 'create' && g.current) {
    const r = toScreenRect(normalizeRect(g.start, g.current));
    out += `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="rgba(47,111,237,0.08)" stroke="#2f6fed" stroke-width="1"/>`;
  }
  if (g?.kind === 'move' && g.dropTarget && g.dropTarget !== state.doc.rootId) {
    const box = state.layout.boxes.get(g.dropTarget);
    if (box) {
      const r = toScreenRect(box.world);
      out += `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="none" stroke="#12b886" stroke-width="2"/>`;
    }
  }
  els.overlay.innerHTML = out;
  for (const el of els.overlay.querySelectorAll('[data-handle]')) {
    const h = /** @type {SVGElement} */ (el).dataset.handle;
    /** @type {SVGElement} */ (el).style.cursor = h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize';
  }
}

/** @param {Point} a @param {Point} b */
function normalizeRect(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

const TYPE_ICONS = { frame: '#', rect: '▭', ellipse: '◯', text: 'T' };

function renderLayers() {
  const doc = state.doc;
  /** @type {HTMLLIElement[]} */
  const rows = [];
  /** @param {string} id @param {number} depth */
  const addRows = (id, depth) => {
    const node = doc.require(id);
    // Topmost first, like most design tools.
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = doc.require(node.children[i]);
      const li = document.createElement('li');
      li.className = 'layer';
      li.dataset.id = child.id;
      li.setAttribute('role', 'treeitem');
      li.setAttribute('aria-selected', String(child.id === state.selected));
      li.classList.toggle('selected', child.id === state.selected);
      li.classList.toggle('hidden', !child.props.visible);
      li.style.paddingLeft = `${6 + depth * 14}px`;

      const icon = document.createElement('span');
      icon.className = 'icon';
      icon.textContent = TYPE_ICONS[/** @type {keyof typeof TYPE_ICONS} */ (child.type)] ?? '?';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = child.props.name || child.type;
      const vis = document.createElement('button');
      vis.className = `toggle${child.props.visible ? '' : ' on'}`;
      vis.dataset.action = 'visible';
      vis.title = child.props.visible ? 'Hide' : 'Show';
      vis.textContent = child.props.visible ? 'hide' : 'show';
      const lock = document.createElement('button');
      lock.className = `toggle${child.props.locked ? ' on' : ''}`;
      lock.dataset.action = 'locked';
      lock.title = child.props.locked ? 'Unlock' : 'Lock';
      lock.textContent = child.props.locked ? 'locked' : 'lock';
      li.append(icon, name, vis, lock);
      rows.push(li);
      if (child.type === 'frame') addRows(child.id, depth + 1);
    }
  };
  addRows(doc.rootId, 0);
  els.layers.replaceChildren(...rows);
}

// ---------------------------------------------------------------------------
// Properties panel. Rebuilt only when the selection changes, so typing in a
// field is never interrupted; otherwise values are refreshed in place.

const LABELS = {
  x: 'X', y: 'Y', width: 'Width', height: 'Height', strokeWidth: 'Stroke width', cornerRadius: 'Corner radius',
  fontSize: 'Font size', fontFamily: 'Font family', fontWeight: 'Weight', lineHeight: 'Line height',
};
const WIDE_KINDS = new Set(['string', 'color']);

/** @param {string} key */
function labelFor(key) {
  return LABELS[/** @type {keyof typeof LABELS} */ (key)] ?? key[0].toUpperCase() + key.slice(1);
}

function renderProps() {
  const id = state.selected ?? state.doc.rootId;
  const node = state.doc.get(id);
  if (!node) return;
  const key = `${state.docId}:${id}`;
  if (state.propsFor !== key) {
    state.propsFor = key;
    buildProps(node);
  }
  for (const field of els.props.querySelectorAll('[data-key]')) {
    const input = /** @type {HTMLInputElement} */ (field);
    if (input === document.activeElement) continue;
    const value = node.props[/** @type {string} */ (input.dataset.key)];
    if (input.type === 'checkbox') input.checked = value;
    else if (input.type === 'color') input.value = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000';
    else input.value = String(value);
  }
  const parentSelect = /** @type {HTMLSelectElement | null} */ (els.props.querySelector('#parent-select'));
  if (parentSelect && node.parent !== null && parentSelect !== document.activeElement) fillParentSelect(parentSelect, node.id);
}

/** @param {import('/engine/document.js').TreeNode} node */
function buildProps(node) {
  const container = els.props;
  container.replaceChildren();
  const meta = document.createElement('p');
  meta.className = 'meta';
  meta.textContent = node.parent === null ? 'Page (select a layer to edit it)' : `${node.type} · ${node.id}`;
  container.append(meta);

  const grid = document.createElement('div');
  grid.className = 'grid';
  container.append(grid);

  if (node.parent !== null) {
    const field = document.createElement('label');
    field.className = 'field wide';
    const span = document.createElement('span');
    span.textContent = 'Parent';
    const sel = document.createElement('select');
    sel.id = 'parent-select';
    fillParentSelect(sel, node.id);
    sel.addEventListener('change', () => reparent(node.id, sel.value));
    field.append(span, sel);
    grid.append(field);
  }

  let session = 0;
  for (const [key, spec] of Object.entries(SCHEMA[node.type])) {
    const field = document.createElement('label');
    field.className = `field${WIDE_KINDS.has(spec.kind) || spec.kind === 'enum' && key === 'align' ? ' wide' : ''}`;
    const title = document.createElement('span');
    title.textContent = labelFor(key);
    const error = document.createElement('span');
    error.className = 'error';

    /** @param {unknown} value */
    const apply = (value) => {
      const problem = validateProp(node.type, key, value);
      field.classList.toggle('invalid', Boolean(problem));
      error.textContent = problem ?? '';
      if (problem || state.doc.get(node.id)?.props[key] === value) return;
      edit([{ type: 'set', id: node.id, props: { [key]: value } }], { label: `Change ${labelFor(key)}`, coalesce: `prop:${node.id}:${key}:${session}` });
    };
    const endSession = () => { session++; state.history.seal(); };

    /** @type {HTMLElement} */
    let control;
    if (spec.kind === 'boolean') {
      field.className = 'field check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.key = key;
      input.addEventListener('change', () => { apply(input.checked); endSession(); });
      field.append(input, title);
      grid.append(field);
      continue;
    } else if (spec.kind === 'number') {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = key === 'opacity' || key === 'lineHeight' ? '0.05' : '1';
      input.dataset.key = key;
      input.addEventListener('input', () => { if (input.value !== '') apply(Number(input.value)); });
      input.addEventListener('change', endSession);
      control = input;
    } else if (spec.kind === 'enum') {
      const select = document.createElement('select');
      select.dataset.key = key;
      for (const v of spec.values) {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = v;
        select.append(opt);
      }
      select.addEventListener('change', () => { apply(select.value); endSession(); });
      control = select;
    } else if (spec.kind === 'color') {
      const row = document.createElement('div');
      row.className = 'color-row';
      const swatch = document.createElement('input');
      swatch.type = 'color';
      swatch.dataset.key = key;
      const text = document.createElement('input');
      text.type = 'text';
      text.dataset.key = key;
      text.spellcheck = false;
      swatch.addEventListener('input', () => { apply(swatch.value); text.value = swatch.value; });
      swatch.addEventListener('change', endSession);
      text.addEventListener('change', () => { apply(text.value.trim()); endSession(); });
      row.append(swatch, text);
      control = row;
    } else if (spec.kind === 'string' && spec.multiline) {
      const area = document.createElement('textarea');
      area.dataset.key = key;
      area.addEventListener('input', () => apply(area.value));
      area.addEventListener('change', endSession);
      control = area;
    } else {
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.key = key;
      input.addEventListener('input', () => apply(input.value));
      input.addEventListener('change', endSession);
      control = input;
    }
    if (spec.kind === 'string' && spec.multiline) field.classList.add('wide');
    field.append(title, control, error);
    grid.append(field);
  }
}

/** @param {HTMLSelectElement} select @param {string} nodeId */
function fillParentSelect(select, nodeId) {
  const doc = state.doc;
  const current = doc.require(nodeId).parent;
  /** @type {HTMLOptionElement[]} */
  const options = [];
  for (const node of doc.walk()) {
    if (node.type !== 'page' && node.type !== 'frame') continue;
    if (doc.isAncestor(nodeId, node.id)) continue;
    const opt = document.createElement('option');
    opt.value = node.id;
    const depth = doc.ancestors(node.id).length;
    opt.textContent = `${'  '.repeat(depth)}${node.type === 'page' ? 'Page' : node.props.name || node.id}`;
    options.push(opt);
  }
  select.replaceChildren(...options);
  if (current) select.value = current;
}

/** Focus the text field of the selected node, used right after creating text. */
function focusTextField() {
  const area = /** @type {HTMLTextAreaElement | null} */ (els.props.querySelector('textarea[data-key="text"]'));
  if (area) {
    area.focus();
    area.select();
  }
}

// ---------------------------------------------------------------------------
// Canvas gestures

els.canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 1) return;
  els.canvas.setPointerCapture(e.pointerId);
  const point = toWorld(e);
  state.gesture = null;
  state.gestureCounter++;
  const key = `gesture:${state.gestureCounter}`;

  const handle = /** @type {SVGElement} */ (e.target).dataset?.handle;
  if (e.button === 1 || state.spaceDown) {
    state.gesture = { kind: 'pan', startX: e.clientX, startY: e.clientY, view: { ...state.view } };
    els.canvas.classList.add('panning');
    return;
  }
  if (handle && state.selected) {
    const p = state.doc.require(state.selected).props;
    state.gesture = { kind: 'resize', id: state.selected, handle, start: point, box: { x: p.x, y: p.y, width: p.width, height: p.height }, key };
    return;
  }
  if (state.tool !== 'select') {
    state.gesture = { kind: 'create', type: state.tool, start: point, current: null, parent: frameAt(state.doc, state.layout, point) };
    return;
  }
  const hit = hitTest(state.doc, state.layout, point);
  select(hit);
  if (hit) {
    const p = state.doc.require(hit).props;
    state.gesture = { kind: 'move', id: hit, start: point, x: p.x, y: p.y, key, moved: false, dropTarget: null };
  } else {
    state.gesture = { kind: 'pan', startX: e.clientX, startY: e.clientY, view: { ...state.view } };
    els.canvas.classList.add('panning');
  }
});

els.canvas.addEventListener('pointermove', (e) => {
  const g = state.gesture;
  const point = toWorld(e);
  if (!g) {
    const hit = hitTest(state.doc, state.layout, point);
    if (hit !== state.hovered) {
      state.hovered = hit;
      drawOverlay();
    }
    return;
  }
  switch (g.kind) {
    case 'pan':
      state.view = { ...g.view, x: g.view.x + e.clientX - g.startX, y: g.view.y + e.clientY - g.startY };
      applyView();
      break;
    case 'move': {
      const dx = Math.round(point.x - g.start.x);
      const dy = Math.round(point.y - g.start.y);
      if (!g.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) break;
      g.moved = true;
      edit([{ type: 'set', id: g.id, props: { x: g.x + dx, y: g.y + dy } }], { label: 'Move', coalesce: g.key });
      g.dropTarget = dropTargetFor(g.id);
      drawOverlay();
      break;
    }
    case 'resize': {
      const dx = point.x - g.start.x;
      const dy = point.y - g.start.y;
      let { x, y, width, height } = g.box;
      if (g.handle.includes('e')) width = width + dx;
      if (g.handle.includes('s')) height = height + dy;
      if (g.handle.includes('w')) { x += dx; width -= dx; }
      if (g.handle.includes('n')) { y += dy; height -= dy; }
      if (width < 1) { if (g.handle.includes('w')) x -= 1 - width; width = 1; }
      if (height < 1) { if (g.handle.includes('n')) y -= 1 - height; height = 1; }
      edit([{ type: 'set', id: g.id, props: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) } }],
        { label: 'Resize', coalesce: g.key });
      break;
    }
    case 'create':
      g.current = point;
      drawOverlay();
      break;
  }
});

/** The frame a dragged node would land in if dropped now. @param {string} id */
function dropTargetFor(id) {
  const box = state.layout.boxes.get(id);
  if (!box) return null;
  const center = { x: box.world.x + box.world.width / 2, y: box.world.y + box.world.height / 2 };
  return frameAt(state.doc, state.layout, center, id);
}

/** @param {PointerEvent} e */
function endGesture(e) {
  const g = state.gesture;
  state.gesture = null;
  els.canvas.classList.remove('panning');
  if (!g) return;
  if (g.kind === 'move' && g.moved) {
    const target = dropTargetFor(g.id);
    if (target && target !== state.doc.require(g.id).parent) reparent(g.id, target, g.key);
    state.history.seal();
  } else if (g.kind === 'resize') {
    state.history.seal();
  } else if (g.kind === 'create') {
    finishCreate(g, toWorld(e));
  }
  drawOverlay();
}

/** @param {{ type: NodeType, start: Point, parent: string }} g @param {Point} end */
function finishCreate(g, end) {
  let r = normalizeRect(g.start, end);
  if (r.width < 4 && r.height < 4) {
    const defaults = SCHEMA[g.type];
    r = { x: g.start.x, y: g.start.y, width: /** @type {number} */ (defaults.width.default), height: /** @type {number} */ (defaults.height.default) };
  }
  const origin = originOf(state.layout, g.parent);
  const id = state.newId();
  const parent = state.doc.require(g.parent);
  const ok = edit([insertNode({
    id,
    type: g.type,
    parent: g.parent,
    index: parent.children.length,
    props: {
      name: nextName(g.type),
      x: Math.round(r.x - origin.x),
      y: Math.round(r.y - origin.y),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    },
  })], { label: `Add ${g.type}` });
  setTool('select');
  if (ok) {
    select(id);
    if (g.type === 'text') focusTextField();
  }
}

els.canvas.addEventListener('pointerup', endGesture);
els.canvas.addEventListener('pointercancel', endGesture);
els.canvas.addEventListener('pointerleave', () => {
  if (!state.gesture && state.hovered) {
    state.hovered = null;
    drawOverlay();
  }
});

els.canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const r = els.canvas.getBoundingClientRect();
    zoomTo(state.view.zoom * Math.exp(-e.deltaY * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top });
  } else {
    state.view = { ...state.view, x: state.view.x - e.deltaX, y: state.view.y - e.deltaY };
    applyView();
  }
}, { passive: false });

// ---------------------------------------------------------------------------
// Layers panel

els.layers.addEventListener('click', (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const row = /** @type {HTMLElement | null} */ (target.closest('.layer'));
  if (!row?.dataset.id) return;
  const id = row.dataset.id;
  const action = target.dataset.action;
  if (action === 'visible' || action === 'locked') {
    const current = state.doc.require(id).props[action];
    edit([{ type: 'set', id, props: { [action]: !current } }], { label: action === 'visible' ? 'Toggle visibility' : 'Toggle lock' });
    return;
  }
  select(id);
});

// ---------------------------------------------------------------------------
// Keyboard

/** @param {EventTarget | null} target */
function isTyping(target) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

window.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void save();
    return;
  }
  if (isTyping(e.target)) return;
  const key = e.key.toLowerCase();

  if (mod && key === 'z') {
    e.preventDefault();
    if (e.shiftKey) state.history.redo(); else state.history.undo();
    return;
  }
  if (mod && key === 'y') { e.preventDefault(); state.history.redo(); return; }
  if (mod && key === 'd') { e.preventDefault(); duplicateSelected(); return; }
  if (mod) return;

  switch (e.key) {
    case ' ':
      e.preventDefault();
      state.spaceDown = true;
      els.canvas.classList.add('space');
      return;
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      deleteSelected();
      return;
    case 'Escape':
      if (state.tool !== 'select') setTool('select'); else select(null);
      return;
    case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      nudge(dx, dy);
      return;
    }
    case ']': restack(1); return;
    case '[': restack(-1); return;
    case '0': fitToContent(); return;
    case '+': case '=': zoomTo(state.view.zoom * 1.25); return;
    case '-': zoomTo(state.view.zoom / 1.25); return;
  }
  const tool = TOOL_KEYS[/** @type {keyof typeof TOOL_KEYS} */ (key)];
  if (tool) setTool(tool);
});

window.addEventListener('keyup', (e) => {
  if (e.key === ' ') {
    state.spaceDown = false;
    els.canvas.classList.remove('space');
  }
  if (e.key.startsWith('Arrow')) {
    state.gestureCounter++; // the next nudge starts a new undo step
  }
});

window.addEventListener('beforeunload', (e) => {
  if (state.dirty) e.preventDefault();
});

window.addEventListener('resize', () => applyView());

// ---------------------------------------------------------------------------
// Toolbar wiring

for (const btn of document.querySelectorAll('[data-tool]')) {
  btn.addEventListener('click', () => setTool(/** @type {string} */ (/** @type {HTMLElement} */ (btn).dataset.tool)));
}
$('#undo').addEventListener('click', () => state.history.undo());
$('#redo').addEventListener('click', () => state.history.redo());
$('#zoom-in').addEventListener('click', () => zoomTo(state.view.zoom * 1.25));
$('#zoom-out').addEventListener('click', () => zoomTo(state.view.zoom / 1.25));
$('#fit').addEventListener('click', fitToContent);
$('#save').addEventListener('click', () => void save());
$('#export').addEventListener('click', exportSvg);
$('#new-doc').addEventListener('click', () => void newDocument().catch((err) => showError(err.message)));
$('#forward').addEventListener('click', () => restack(1));
$('#backward').addEventListener('click', () => restack(-1));
$('#duplicate').addEventListener('click', duplicateSelected);
$('#delete').addEventListener('click', deleteSelected);
els.docSelect.addEventListener('change', () => void openDoc(els.docSelect.value).catch((err) => showError(err.message)));
els.title.addEventListener('input', () => {
  const title = els.title.value.slice(0, 200);
  if (title === state.doc.title) return;
  state.doc.title = title;
  updateDirty();
});

// ---------------------------------------------------------------------------
// Start

async function start() {
  setTool('select');
  try {
    const docs = await refreshDocList();
    if (docs.length) {
      await openDoc(docs[0].id);
    } else {
      const { id } = await api('/api/docs', { method: 'POST', body: JSON.stringify({ title: 'Untitled' }) });
      await refreshDocList();
      await openDoc(id);
    }
  } catch (err) {
    showError(`Could not load documents: ${/** @type {Error} */ (err).message}`);
    loadDocument('local', new DesignDocument({ title: 'Offline document' }));
  }
}

void start();

// Expose state for debugging and end-to-end tests.
Object.assign(window, { treeframe: { state, edit, select, save } });
