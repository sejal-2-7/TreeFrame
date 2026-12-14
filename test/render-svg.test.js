// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOp, computeLayout, escapeXml, insertNode, renderBody, renderSVG } from '../src/engine/index.js';
import { sampleDoc } from './helpers.js';

test('renders every visible node with page coordinates', () => {
  const svg = renderSVG(sampleDoc());
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /<g data-id="r1"><rect x="30" y="30" width="50" height="50" fill="#d9d9d9"\/><\/g>/);
  assert.match(svg, /<ellipse cx="200" cy="200" rx="50" ry="50"/);
  assert.match(svg, /<tspan x="300" y="[\d.]+">Hello<\/tspan>/);
});

test('clipping frames wrap their children in a clip path', () => {
  const body = renderBody(sampleDoc(), computeLayout(sampleDoc()));
  assert.match(body, /<clipPath id="tf-clip-inner"><rect x="110" y="110" width="80" height="80"\/><\/clipPath><g clip-path="url\(#tf-clip-inner\)"><g data-id="e1">/);
});

test('hidden nodes are left out and opacity is applied', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'set', id: 'inner', props: { visible: false } });
  applyOp(doc, { type: 'set', id: 'r1', props: { opacity: 0.5 } });
  const svg = renderSVG(doc);
  assert.doesNotMatch(svg, /data-id="e1"/);
  assert.match(svg, /<g data-id="r1" opacity="0.5">/);
});

test('stroke is drawn only when it has a colour and a width', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'set', id: 'r1', props: { stroke: '#000000' } });
  assert.doesNotMatch(renderSVG(doc), /stroke=/);
  applyOp(doc, { type: 'set', id: 'r1', props: { strokeWidth: 2 } });
  assert.match(renderSVG(doc), /stroke="#000000" stroke-width="2"/);
});

test('user text cannot break out of the markup', () => {
  const doc = sampleDoc();
  applyOp(doc, insertNode({ id: 'evil', type: 'text', parent: 'page', index: 0, props: { text: '</text><script>alert(1)</script>&', width: 1000 } }));
  applyOp(doc, { type: 'set', id: 'page', props: { name: 'x' } });
  doc.title = '<b>title</b>';
  const svg = renderSVG(doc);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /&lt;\/text&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&amp;/);
  assert.match(svg, /<title>&lt;b&gt;title&lt;\/b&gt;<\/title>/);
  assert.equal(escapeXml(`"'`), '&quot;&apos;');
});

test('text alignment sets the anchor and x position', () => {
  const doc = sampleDoc();
  applyOp(doc, { type: 'set', id: 't1', props: { align: 'center', width: 100 } });
  assert.match(renderSVG(doc), /text-anchor="middle".*<tspan x="350"/);
});

test('an empty page still renders a valid SVG', () => {
  const doc = sampleDoc();
  for (const id of ['outer', 't1']) applyOp(doc, { type: 'delete', id });
  assert.match(renderSVG(doc), /viewBox="-32 -32 64 64"/);
});
