// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DesignDocument } from '../src/engine/index.js';

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'src', 'cli', 'treeframe.js');

test('every example document is valid', async () => {
  const dir = join(ROOT, 'examples');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const doc = DesignDocument.fromJSON(JSON.parse(await readFile(join(dir, file), 'utf8')));
    assert.ok(doc.size > 1, file);
  }
});

test('validate, render and stats work from the command line', async () => {
  const example = join(ROOT, 'examples', 'welcome.json');
  const { stdout: v } = await run('node', [CLI, 'validate', example]);
  assert.match(v, /^ok: "Welcome to Treeframe" with \d+ nodes/);

  const tmp = await mkdtemp(join(tmpdir(), 'treeframe-cli-'));
  try {
    const out = join(tmp, 'welcome.svg');
    await run('node', [CLI, 'render', example, '-o', out]);
    assert.match(await readFile(out, 'utf8'), /^<svg /);

    const { stdout: s } = await run('node', [CLI, 'stats', example]);
    assert.equal(JSON.parse(s).byType.page, 1);

    const bad = join(tmp, 'bad.json');
    await writeFile(bad, '{"format":"treeframe","version":1,"title":"x","root":"p","nodes":[]}');
    await assert.rejects(run('node', [CLI, 'validate', bad]), (err) => {
      const e = /** @type {{ code: number, stderr: string }} */ (err);
      return e.code === 2 && /root "p" is not in nodes/.test(e.stderr);
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
