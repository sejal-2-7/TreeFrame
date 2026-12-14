#!/usr/bin/env node
// @ts-check
/**
 * Command-line access to the engine, with no browser involved.
 *
 *   node src/cli/treeframe.js validate <doc.json>
 *   node src/cli/treeframe.js render <doc.json> [-o out.svg]
 *   node src/cli/treeframe.js stats <doc.json>
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesignDocument, DocumentError, computeLayout, contentBounds, renderSVG } from '../engine/index.js';

const USAGE = `Usage:
  treeframe validate <doc.json>          check a document and report the first problem
  treeframe render <doc.json> [-o file]  write the document as SVG (stdout by default)
  treeframe stats <doc.json>             count nodes by type and report the content size`;

/** @param {string} path */
async function load(path) {
  const raw = await readFile(path, 'utf8');
  let json;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new DocumentError(`not valid JSON (${/** @type {Error} */ (err).message})`);
  }
  return DesignDocument.fromJSON(json);
}

/** @param {string[]} argv @returns {Promise<number>} exit code */
export async function main(argv) {
  const [command, file, ...rest] = argv;
  if (!command || !file || command === '--help' || command === '-h') {
    console.log(USAGE);
    return command ? 0 : 1;
  }
  try {
    const doc = await load(file);
    switch (command) {
      case 'validate':
        console.log(`ok: "${doc.title}" with ${doc.size} nodes`);
        return 0;
      case 'render': {
        const svg = renderSVG(doc);
        const out = rest[0] === '-o' ? rest[1] : undefined;
        if (rest[0] === '-o' && !out) throw new Error('-o needs a file name');
        if (out) await writeFile(out, svg);
        else process.stdout.write(svg);
        return 0;
      }
      case 'stats': {
        /** @type {Record<string, number>} */
        const counts = {};
        for (const node of doc.walk()) counts[node.type] = (counts[node.type] ?? 0) + 1;
        const bounds = contentBounds(computeLayout(doc));
        console.log(JSON.stringify({ title: doc.title, nodes: doc.size, byType: counts, bounds }, null, 2));
        return 0;
      }
      default:
        console.error(`unknown command "${command}"\n\n${USAGE}`);
        return 1;
    }
  } catch (err) {
    console.error(`error: ${/** @type {Error} */ (err).message}`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
