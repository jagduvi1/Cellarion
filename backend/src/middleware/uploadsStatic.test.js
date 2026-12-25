/**
 * Tests for the /api/uploads static-serving guard (middleware/uploadsStatic.js).
 *
 * WHY THIS TEST EXISTS:
 * /api/uploads is INTENTIONALLY unauthenticated — bottle images are rendered
 * with plain <img src> tags, which cannot send Authorization headers. The
 * security model is unguessable random-UUID filenames plus a strict image
 * extension allowlist so the mount can never serve non-image files (e.g. a
 * smuggled .html or .svg that could execute script, or server config files).
 * This suite pins the real exported guard used by app.js — the allowlist and
 * the caching contract: only a file that was actually SERVED may carry the
 * immutable long cache. A 404 carrying it got cached by Cloudflare for a year,
 * with no purge available.
 */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'label-photo-suite';
const { uploadsGuard, uploadsCacheHeaders, ALLOWED_EXTENSIONS, IMMUTABLE_CACHE, LABEL_PHOTO_CACHE } = require('../middleware/uploadsStatic');
const { labelPhotoAddress } = require('../utils/labelPhotoAddress');

function run(reqPath) {
  const req = { path: reqPath };
  const headers = {};
  let statusCode = null;
  let jsonBody = null;
  let nextCalled = false;
  const res = {
    setHeader: (k, v) => { headers[k] = v; },
    status(code) { statusCode = code; return this; },
    json(body) { jsonBody = body; return this; },
  };
  uploadsGuard(req, res, () => { nextCalled = true; });
  return { statusCode, jsonBody, headers, nextCalled };
}

describe('uploadsGuard private receipts', () => {
  // Receipts kept during the receipt-scan beta sit on the same volume but must
  // never be served — not even with an image extension and a known filename.
  test.each([
    '/receipts/0f3b2a1c-uuid.jpg',
    '/receipts/0f3b2a1c-uuid.pdf',
    '//receipts/x.png',
    '/RECEIPTS/x.webp',
    '/%72eceipts/x.jpg',
    '/receipts',
    '/originals/../receipts/x.jpg',
    '/originals/%2e%2e/receipts/x.jpg',
    '/./receipts/x.jpg',
  ])('refuses %s with a 404', (p) => {
    const { nextCalled, statusCode } = run(p);
    expect(nextCalled).toBe(false);
    expect(statusCode).toBe(404);
  });

  test('a malformed escape does not throw', () => {
    expect(() => run('/receipts/%E0%A4%A.jpg')).not.toThrow();
    expect(run('/receipts/%E0%A4%A.jpg').statusCode).toBe(404);
  });

  test('a file merely NAMED like the folder elsewhere is unaffected', () => {
    expect(run('/originals/receipts-photo.jpg').nextCalled).toBe(true);
  });
});

describe('uploadsGuard extension allowlist', () => {
  test.each(['.jpg', '.jpeg', '.png', '.webp'])(
    'allows %s files through to static serving',
    (ext) => {
      const { nextCalled, statusCode } = run(`/originals/0f3b2a1c-uuid${ext}`);
      expect(nextCalled).toBe(true);
      expect(statusCode).toBeNull();
    }
  );

  test('extension matching is case-insensitive (.JPG allowed)', () => {
    const { nextCalled } = run('/originals/photo.JPG');
    expect(nextCalled).toBe(true);
  });

  test.each(['.exe', '.html', '.svg', '.js', '.php', '.env'])(
    'rejects %s with 403 and does not fall through to static',
    (ext) => {
      const { statusCode, jsonBody, nextCalled } = run(`/originals/file${ext}`);
      expect(statusCode).toBe(403);
      expect(jsonBody).toEqual({ error: 'File type not allowed' });
      expect(nextCalled).toBe(false);
    }
  );

  test('rejects extensionless paths (directory probing) with 403', () => {
    const { statusCode, nextCalled } = run('/originals/');
    expect(statusCode).toBe(403);
    expect(nextCalled).toBe(false);
  });

  test('only the final extension counts — file.jpg.exe is rejected', () => {
    const { statusCode, nextCalled } = run('/originals/file.jpg.exe');
    expect(statusCode).toBe(403);
    expect(nextCalled).toBe(false);
  });
});

describe('uploadsGuard caching', () => {
  // The guard cannot know whether a file exists — express.static decides that
  // — so it must NOT pre-authorise a long cache. An image-looking path with no
  // file behind it falls through to the 404 handler, and that 404 inherits
  // whatever the guard set.
  test('an allowed path is no-store until a file is actually found', () => {
    const { headers } = run('/originals/bottle.png');
    expect(headers['Cache-Control']).toBe('no-store');
  });

  test('rejected files get no cache header', () => {
    const { headers } = run('/originals/bottle.exe');
    expect(headers['Cache-Control']).toBeUndefined();
  });

  test('a file that IS served becomes immutable — express.static setHeaders', () => {
    const headers = {};
    uploadsCacheHeaders({ setHeader: (k, v) => { headers[k] = v; } }, '/app/uploads/processed/bottle.webp');
    expect(headers['Cache-Control']).toBe(IMMUTABLE_CACHE);
    expect(IMMUTABLE_CACHE).toBe('public, max-age=31536000, immutable');
  });

  test('a picture of an add-on is kept for an hour, so one that is taken down is soon gone', () => {
    const headers = {};
    uploadsCacheHeaders({ setHeader: (k, v) => { headers[k] = v; } }, '/app/uploads/add-ons/logo.webp');
    expect(headers['Cache-Control']).toBe('public, max-age=3600');
  });

  test('the hit header replaces the miss header, so a served file is never no-store', () => {
    const { headers } = run('/processed/bottle.webp');
    expect(headers['Cache-Control']).toBe('no-store');
    uploadsCacheHeaders({ setHeader: (k, v) => { headers[k] = v; } }, '/app/uploads/processed/bottle.webp');
    expect(headers['Cache-Control']).toBe(IMMUTABLE_CACHE);
  });
});

describe('the label photos open only to an address made for their viewer', () => {
  // A real express stack in app.js order. Asked over http.request, because fetch tidies a path before it sends it.
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const http = require('http');
  const express = require('express');
  const rateLimit = require('express-rate-limit');
  let root;
  let server;

  beforeAll(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'uploads-'));
    for (const folder of ['originals', 'scans', 'receipts']) {
      await fs.promises.mkdir(path.join(root, folder));
      await fs.promises.writeFile(path.join(root, folder, 'a.webp'), folder);
    }
    const app = express();
    app.use(rateLimit({ windowMs: 60 * 1000, max: 10000, standardHeaders: false, legacyHeaders: false }));
    app.use('/api/uploads', uploadsGuard, express.static(root, { setHeaders: uploadsCacheHeaders }));
    app.use((req, res) => res.status(404).json({ error: 'Not found' }));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  const ask = (address) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: address, agent: false }, (res) => {
      let body = '';
      res.on('data', (part) => { body += part; }).on('end', () => resolve([res.statusCode, res.headers['cache-control'], body]));
    }).on('error', reject);
  });
  const PHOTO = '/api/uploads/scans/a.webp';

  test('with it the photo is served, and only the viewer\'s own browser may keep it', async () => {
    expect(await ask(labelPhotoAddress(PHOTO))).toEqual([200, LABEL_PHOTO_CACHE, 'scans']);
    expect(LABEL_PHOTO_CACHE).toMatch(/^private/);
    expect(await ask('/api/uploads/originals/a.webp')).toEqual([200, IMMUTABLE_CACHE, 'originals']);
  });

  test('without it, with one that has ended or with that of another photo there is nothing there', async () => {
    const signed = (url) => labelPhotoAddress(url).split('?')[1];
    for (const address of [
      PHOTO,
      labelPhotoAddress(PHOTO, Date.now() - 3 * 24 * 60 * 60 * 1000),
      `${PHOTO}?${signed('/api/uploads/scans/b.webp')}`,
    ]) {
      const [status, cache, body] = await ask(address);
      expect([address, status, cache]).toEqual([address, 404, 'no-store']);
      expect(body).not.toContain('scans');
    }
  });

  test.each([
    '/api/uploads//scans/a.webp',
    '/api/uploads/./scans/a.webp',
    '/api/uploads/%73cans/a.webp',
    '/api/uploads/scans/./a.webp',
    '/api/uploads/scans//a.webp',
    '/api/uploads/originals/../scans/a.webp',
    '/api/uploads/originals/%2e%2e/scans/a.webp',
    '/api/uploads/originals%2f..%2fscans%2fa.webp',
    '/api/uploads/originals/../receipts/a.webp',
  ])('no other way of writing the path gets in: %s', async (address) => {
    expect((await ask(address))[0]).toBe(404);
  });
});

describe('allowlist contents', () => {
  test('is exactly the four raster image formats — adding a type here must be a conscious decision', () => {
    expect([...ALLOWED_EXTENSIONS].sort()).toEqual(['.jpeg', '.jpg', '.png', '.webp']);
  });
});

describe('convertedPhotoFallback — a converted photo keeps its old address', () => {
  // A real express stack in app.js order: guard → static → fallback → 404.
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const http = require('http');
  const express = require('express');
  const rateLimit = require('express-rate-limit');
  const { createConvertedPhotoFallback } = require('../middleware/uploadsStatic');

  const STEM = '0f3b2a1c-1111-4222-8333-944445555666';
  const WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 fake-bytes', 'latin1');
  let root;
  let server;
  let base;

  beforeAll(async () => {
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'uploads-'));
    await fs.promises.mkdir(path.join(root, 'processed'));
    await fs.promises.mkdir(path.join(root, 'originals'));
    await fs.promises.writeFile(path.join(root, 'processed', `${STEM}.webp`), WEBP);
    await fs.promises.writeFile(path.join(root, 'originals', `${STEM}.webp`), WEBP);
    await fs.promises.writeFile(path.join(root, 'processed', 'still-a.png'), 'PNG-BYTES');
    await fs.promises.writeFile(path.join(root, 'processed', 'still-a.webp'), WEBP);

    const app = express();
    // Like the real app (app.js mounts its API rate limiter ahead of
    // /api/uploads); generous enough never to trip in these tests.
    app.use(rateLimit({ windowMs: 60 * 1000, max: 10000, standardHeaders: false, legacyHeaders: false }));
    app.use('/api/uploads', uploadsGuard, express.static(root, { setHeaders: uploadsCacheHeaders }), createConvertedPhotoFallback({ uploadsRoot: root }));
    app.use((req, res) => res.status(404).json({ error: 'Not found' }));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}/api/uploads`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  test.each([
    `/processed/${STEM}.png`,
    `/processed/${STEM}.jpg`,
    `/processed/${STEM}.JPEG`,
    `/originals/${STEM}.png`,
  ])('%s is answered with the converted WebP, cached like any served file', async (p) => {
    const res = await fetch(`${base}${p}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe(IMMUTABLE_CACHE);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(WEBP);
  });

  test('HEAD works the same way', async () => {
    const res = await fetch(`${base}/processed/${STEM}.png`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
  });

  test('a file that still exists under its own name is served as itself', async () => {
    const res = await fetch(`${base}/processed/still-a.png`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('PNG-BYTES');
  });

  test('no converted file → the ordinary no-store 404 (never a cached miss)', async () => {
    const res = await fetch(`${base}/processed/aaaaaaaa-0000-4000-8000-000000000000.png`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test.each([
    `/thumbs/${STEM}.png`,               // only processed/ and originals/
    `/processed/${STEM}.gif`,            // not an allowed type at all
    '/processed/..%2Foriginals%2Fx.png', // never leaves its folder
  ])('%s is not rewritten', async (p) => {
    const res = await fetch(`${base}${p}`);
    expect(res.status).not.toBe(200);
  });
});

// A Home Assistant install fetches every label photo from ONE address that
// also carries its API calls; a big cellar must not 429 the integration.
describe('isPublicUploadRead (the global API limiter exemption)', () => {
  const { isPublicUploadRead } = require('../middleware/uploadsStatic');
  const req = (method, originalUrl) => ({ method, originalUrl });

  test.each([
    ['GET', '/api/uploads/thumbs/processed/a1b2.webp.webp'],
    ['GET', '/api/uploads/processed/a1b2.webp'],
    ['HEAD', '/api/uploads/processed/a1b2.webp'],
    ['GET', '/api/uploads/processed/a1b2.webp?v=2'],
  ])('%s %s is exempt', (method, url) => {
    expect(isPublicUploadRead(req(method, url))).toBe(true);
  });

  test.each([
    ['POST', '/api/uploads/processed/a1b2.webp'],  // never a write
    ['GET', '/api/uploadsX/a1b2.webp'],             // a look-alike prefix
    ['GET', '/api/images/a1b2'],                    // the authenticated image API
    ['GET', '/api/bottles'],
  ])('%s %s still counts', (method, url) => {
    expect(isPublicUploadRead(req(method, url))).toBe(false);
  });

  test('with a limiter of one, photo reads keep flowing while API calls are limited', async () => {
    const http = require('http');
    const express = require('express');
    const rateLimit = require('express-rate-limit');
    const app = express();
    app.use('/api/', rateLimit({ windowMs: 60_000, max: 1, skip: isPublicUploadRead }));
    app.get('/api/uploads/thumbs/processed/:f', (_req, res) => res.send('img'));
    app.get('/api/bottles', (_req, res) => res.json({}));
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      for (let i = 0; i < 5; i++) {
        expect((await fetch(`${base}/api/uploads/thumbs/processed/a${i}.webp.webp`)).status).toBe(200);
      }
      expect((await fetch(`${base}/api/bottles`)).status).toBe(200);
      expect((await fetch(`${base}/api/bottles`)).status).toBe(429);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('allowCrossOriginEmbedding (photos shown on other sites)', () => {
  // An install shows the photos of the wines it copied over the Bridge from
  // this address, and an app on the Registry API shows a wine's photo next to
  // it. helmet's same-origin resource policy would make every browser block
  // those <img> loads.
  test('a photo answers cross-origin behind helmet; the rest of the API stays same-origin', async () => {
    const http = require('http');
    const express = require('express');
    const helmet = require('helmet');
    const { allowCrossOriginEmbedding } = require('../middleware/uploadsStatic');
    const app = express();
    app.use(helmet());
    app.use('/api/uploads', allowCrossOriginEmbedding);
    app.use('/api/uploads/thumbs', (_req, res) => res.send('thumb'));
    app.use('/api/uploads', uploadsGuard, (_req, res) => res.send('img'));
    app.get('/api/bottles', (_req, res) => res.json({}));
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      for (const p of ['/api/uploads/processed/a1b2.webp', '/api/uploads/thumbs/processed/a1b2.webp.webp']) {
        expect((await fetch(`${base}${p}`)).headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      }
      expect((await fetch(`${base}/api/bottles`)).headers.get('cross-origin-resource-policy')).toBe('same-origin');
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});
