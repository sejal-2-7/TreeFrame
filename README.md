# Treeframe

Treeframe is a design-document engine with a browser editor. A design is a
tree: a page holds frames, and frames hold rectangles, ellipses, text and
further frames. The engine stores that tree, changes it only through
validated, invertible operations, lays it out, hit-tests it and renders it to
SVG. It runs unchanged in Node and in the browser.

It has no runtime dependencies and no build step: the source is plain
JavaScript ES modules with type annotations checked by TypeScript.

![Editor](docs/editor.png)

## What works today

- **Document model**: a page → frames → shapes/text tree, with every property
  declared in one schema and validated on load (ids, types, values, tree shape,
  cycles, orphans).
- **Operations**: `insert`, `delete`, `move` and `set`. Each one is checked
  fully before it touches the document and returns its exact inverse. Batches
  are all-or-nothing.
- **Undo/redo**: one step per transaction; a whole drag or a run of keystrokes
  in a field folds into a single step.
- **Layout**: positions relative to the parent frame, nested clipping, inherited
  visibility and locking, and word-wrapped text (real font metrics in the
  browser, an approximation in Node).
- **Hit testing**: topmost visible, unlocked node under a point, respecting clip
  regions and ellipse outlines; innermost frame under a point for dropping.
- **SVG rendering**: standalone files from the CLI or the editor, with all user
  text escaped.
- **Editor**: draw frames, rectangles, ellipses and text; select, move, resize,
  nudge, duplicate, delete; drag shapes into and out of frames; reorder layers;
  hide and lock layers; edit every property; pan and zoom; save, open and create
  documents; export SVG.
- **Server**: a local JSON API that validates every document with the engine
  before writing it, listening on 127.0.0.1 only.
- **CLI**: `validate`, `render` and `stats` for documents, with no browser.

## Quick start

Requires Node.js 20.11 or newer. Nothing needs installing.

```sh
npm start             # editor at http://127.0.0.1:4173/
npm test              # 78 tests, built-in node:test runner
```

Documents are saved in `data/` (created on first run and seeded from
`examples/`). Set `TREEFRAME_DATA` to keep them somewhere else and `PORT` to
change the port.

From the command line:

```sh
node src/cli/treeframe.js validate examples/welcome.json
node src/cli/treeframe.js render examples/welcome.json -o welcome.svg
node src/cli/treeframe.js stats examples/welcome.json
```

Type checking is optional and needs the dev dependencies: `npm install` then
`npm run typecheck`.

## Editor shortcuts

| Key | Action |
| --- | --- |
| V / F / R / O / T | Select, Frame, Rectangle, Ellipse, Text tool |
| Drag on empty canvas, Space + drag, middle drag, scroll | Pan |
| Ctrl/⌘ + scroll, + / − | Zoom |
| 0 | Fit to content |
| Arrows (Shift for 10 px) | Nudge |
| ] / [ | Bring forward / send backward |
| Ctrl/⌘ + D | Duplicate |
| Delete / Backspace | Delete |
| Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z or Ctrl/⌘ + Y | Undo, redo |
| Ctrl/⌘ + S | Save |
| Esc | Deselect or leave the current tool |

New shapes go into the innermost frame under where you start drawing. Dragging
a shape and dropping it with its centre over another frame moves it into that
frame without changing where it sits on the page.

## Layout of the code

```
src/engine/       the engine (runs in Node and the browser)
  schema.js       node types, properties and their rules
  document.js     the tree, its queries and JSON loading/validation
  ops.js          insert / delete / move / set, each returning its inverse
  history.js      undo/redo with coalescing of continuous gestures
  layout.js       page coordinates, clipping, text wrapping, hit testing
  render-svg.js   SVG output
  ids.js          id generation
src/server/       local HTTP server and document API
src/cli/          command-line tool
public/           the browser editor
examples/         sample documents
test/             node:test suites
```

## Document format

Documents are JSON. Each node lists its children; parents are implied, so a
document can never disagree with itself about who owns what.

```json
{
  "format": "treeframe",
  "version": 1,
  "title": "Welcome to Treeframe",
  "root": "page",
  "nodes": [
    { "id": "page", "type": "page", "props": { "name": "Page", "background": "#f5f5f5" }, "children": ["card"] },
    { "id": "card", "type": "frame", "props": { "x": 40, "y": 40, "width": 320, "height": 380, "clip": true }, "children": [] }
  ]
}
```

Properties left out take their defaults; unknown properties are rejected.

## Operations

```js
import { DesignDocument, History, insertNode } from './src/engine/index.js';

const doc = new DesignDocument({ title: 'Demo' });
const history = new History(doc);

history.transact([
  insertNode({ id: 'card', type: 'frame', parent: 'page', index: 0, props: { width: 300, height: 200 } }),
  insertNode({ id: 'dot', type: 'ellipse', parent: 'card', index: 0, props: { x: 20, y: 20, width: 40, height: 40 } }),
]);
history.transact([{ type: 'set', id: 'dot', props: { fill: '#ff6b6b' } }]);
history.transact([{ type: 'move', id: 'dot', parent: 'page', index: 1 }]);
history.undo(); // dot is back inside the card
```

## Where it is going

The operation log is the foundation for what comes next:

- concurrent editing of the same tree by several people (a tree CRDT, including
  safe handling of conflicting moves that would otherwise create cycles);
- branching a document and merging branches back together;
- a flexbox-style auto-layout engine for frames, alongside today's absolute
  positioning.

## Licence

MIT. See [LICENSE](LICENSE).
