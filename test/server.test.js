// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server/server.js';
import { sampleDoc } from './helpers.js';

/** @type {import('node:http').Server} */
let server;
let base = '';
let dataDir = '';

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'treeframe-test-'));
  server = createServer({ dataDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dataDir, { recursive: true, force: true });
});

/** @param {string} path @param {RequestInit} [init] */
const call = (path, init) => fetch(base + path, init);
/** @param {unknown} body */
const json = (body) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('the example documents are copied into an empty data folder', async () => {
  const res = await call('/api/docs');
  assert.equal(res.status, 200);
  const docs = await res.json();
  assert.ok(docs.some((/** @type {any} */ d) => d.id === 'welcome'));
});

test('create, read, update and delete a document', async () => {
  let res = await call('/api/docs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Mine' }) });
  assert.equal(res.status, 201);
  const { id } = await res.json();
  assert.match(id, /^doc-/);

  const doc = sampleDoc();
  doc.title = 'Mine';
  res = await call(`/api/docs/${id}`, json(doc.toJSON()));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id, nodes: 6 });

  res = await call(`/api/docs/${id}`);
  assert.deepEqual(await res.json(), doc.toJSON());

  res = await call(`/api/docs/${id}`, { method: 'DELETE' });
  assert.equal(res.status, 204);
  res = await call(`/api/docs/${id}`);
  assert.equal(res.status, 404);
});

test('invalid documents are refused and nothing is written', async () => {
  const filesBefore = await readdir(dataDir);
  const bad = sampleDoc().toJSON();
  bad.nodes[1].props.width = -5;
  const res = await call('/api/docs/broken', json(bad));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /width/);
  assert.deepEqual(await readdir(dataDir), filesBefore);
});

test('requests are checked before they reach the disk', async () => {
  assert.equal((await call('/api/docs/..%2f..%2fetc', json({}))).status, 400);
  assert.equal((await call('/api/docs/UPPER')).status, 400);
  assert.equal((await call('/api/docs/x', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await call('/api/docs/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{nope' })).status, 400);
  assert.equal((await call('/api/docs', { method: 'PATCH' })).status, 405);
  const huge = 'x'.repeat(6 * 1024 * 1024);
  assert.equal((await call('/api/docs/x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: huge })).status, 413);
});

test('static files are served, with no way out of their folders', async () => {
  let res = await call('/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  res = await call('/engine/index.js');
  assert.equal(res.status, 200);
  for (const path of ['/engine/..%2f..%2fpackage.json', '/%2e%2e/src/server/server.js', '/..%2f..%2fREADME.md', '/missing.js', '/engine/../server/server.js']) {
    assert.equal((await call(path)).status, 404, path);
  }
});
