// @ts-check
/**
 * Local development server for the Treeframe editor.
 *
 * - Serves the editor (public/) and the engine (src/engine/) as static files.
 * - Stores documents as JSON files in a data folder, via a small JSON API.
 * - Listens on 127.0.0.1 only. There are no accounts; it is a single-user tool.
 *
 * Every document is validated with the engine before it is written, so the
 * data folder only ever holds documents the engine can load.
 */
import { createServer as createHttpServer } from 'node:http';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile, copyFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { DesignDocument, DocumentError } from '../engine/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BODY = 5 * 1024 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
};

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {{ dataDir?: string, examplesDir?: string }} [options]
 */
export function createServer({
  dataDir = process.env.TREEFRAME_DATA ? resolve(process.env.TREEFRAME_DATA) : join(ROOT, 'data'),
  examplesDir = join(ROOT, 'examples'),
} = {}) {
  /** URL prefix → folder on disk. */
  const staticRoots = [
    { prefix: '/engine/', dir: join(ROOT, 'src', 'engine') },
    { prefix: '/', dir: join(ROOT, 'public') },
  ];
  let seeded = false;

  async function ensureDataDir() {
    if (seeded) return;
    await mkdir(dataDir, { recursive: true });
    const existing = (await readdir(dataDir)).filter((f) => f.endsWith('.json'));
    if (existing.length === 0) {
      for (const file of await readdir(examplesDir).catch(() => [])) {
        if (file.endsWith('.json') && DOC_ID_RE.test(file.slice(0, -5))) {
          await copyFile(join(examplesDir, file), join(dataDir, file));
        }
      }
    }
    seeded = true;
  }

  /** @param {string} id */
  function docPath(id) {
    if (!DOC_ID_RE.test(id)) throw new HttpError(400, 'invalid document id');
    return join(dataDir, `${id}.json`);
  }

  /** @param {string} id */
  async function readDoc(id) {
    try {
      return JSON.parse(await readFile(docPath(id), 'utf8'));
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') throw new HttpError(404, 'document not found');
      throw err;
    }
  }

  /** Validate with the engine, then write atomically (temp file + rename). @param {string} id @param {unknown} data */
  async function writeDoc(id, data) {
    let doc;
    try {
      doc = DesignDocument.fromJSON(data);
    } catch (err) {
      if (err instanceof DocumentError) throw new HttpError(400, err.message);
      throw err;
    }
    const target = docPath(id);
    const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(doc.toJSON(), null, 2) + '\n');
    await rename(tmp, target);
    return doc;
  }

  async function listDocs() {
    await ensureDataDir();
    const files = (await readdir(dataDir)).filter((f) => f.endsWith('.json') && DOC_ID_RE.test(f.slice(0, -5)));
    const docs = await Promise.all(files.map(async (file) => {
      const id = file.slice(0, -5);
      const [info, raw] = await Promise.all([stat(join(dataDir, file)), readFile(join(dataDir, file), 'utf8')]);
      let title = id;
      try {
        title = String(JSON.parse(raw).title ?? id);
      } catch { /* listed under its id if unreadable */ }
      return { id, title, updatedAt: info.mtime.toISOString() };
    }));
    return docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** @param {import('node:http').IncomingMessage} req */
  async function readJsonBody(req) {
    const type = req.headers['content-type'] ?? '';
    if (!type.startsWith('application/json')) throw new HttpError(415, 'expected application/json');
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'document too large');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'body is not valid JSON');
    }
  }

  /** @param {import('node:http').IncomingMessage} req @param {string} pathname */
  async function handleApi(req, pathname) {
    await ensureDataDir();
    if (pathname === '/api/docs') {
      if (req.method === 'GET') return { status: 200, body: await listDocs() };
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const title = typeof body?.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : 'Untitled';
        const id = `doc-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
        const doc = await writeDoc(id, new DesignDocument({ title }).toJSON());
        return { status: 201, body: { id, document: doc.toJSON() } };
      }
      throw new HttpError(405, 'method not allowed');
    }
    const match = /^\/api\/docs\/([^/]+)$/.exec(pathname);
    if (!match) throw new HttpError(404, 'not found');
    const id = decodeURIComponent(match[1]);
    docPath(id); // validates the id before anything else
    switch (req.method) {
      case 'GET':
        return { status: 200, body: await readDoc(id) };
      case 'PUT': {
        const doc = await writeDoc(id, await readJsonBody(req));
        return { status: 200, body: { id, nodes: doc.size } };
      }
      case 'DELETE':
        await readDoc(id);
        await rm(docPath(id));
        return { status: 204, body: null };
      default:
        throw new HttpError(405, 'method not allowed');
    }
  }

  /** Resolve a URL path to a file under one of the static folders, or null. @param {string} pathname */
  function staticFile(pathname) {
    for (const { prefix, dir } of staticRoots) {
      if (!pathname.startsWith(prefix)) continue;
      let rel = pathname.slice(prefix.length);
      if (rel === '') rel = 'index.html';
      if (rel.includes('\0')) return null;
      const file = resolve(dir, rel);
      if (!file.startsWith(dir + sep)) return null; // path traversal
      if (!Object.prototype.hasOwnProperty.call(CONTENT_TYPES, extname(file))) return null;
      return file;
    }
    return null;
  }

  const server = createHttpServer(async (req, res) => {
    /** @param {number} status @param {string | Buffer | null} body @param {string} type */
    const send = (status, body, type) => {
      res.writeHead(status, {
        ...SECURITY_HEADERS,
        ...(body !== null ? { 'Content-Type': type } : {}),
        'Cache-Control': 'no-store',
        // The rest of an oversized upload is never read, so the connection cannot be reused.
        ...(status === 413 ? { Connection: 'close' } : {}),
      });
      res.end(body ?? undefined);
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'bad URL');
      }
      if (url.pathname.startsWith('/api/')) {
        const { status, body } = await handleApi(req, url.pathname);
        return send(status, body === null ? null : JSON.stringify(body), CONTENT_TYPES['.json']);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
      const file = staticFile(pathname);
      if (!file) throw new HttpError(404, 'not found');
      const data = await readFile(file).catch(() => null);
      if (!data) throw new HttpError(404, 'not found');
      return send(200, data, CONTENT_TYPES[/** @type {keyof typeof CONTENT_TYPES} */ (extname(file))]);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      const message = err instanceof HttpError ? err.message : 'internal error';
      return send(status, JSON.stringify({ error: message }), CONTENT_TYPES['.json']);
    }
  });
  return server;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 4173);
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Treeframe editor running at http://127.0.0.1:${port}/`);
  });
}
