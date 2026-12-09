/**
 * POST /api/wine-lists/:id/logo — the restaurant logo of a wine list.
 *
 * A logo file is only ever found through the list that points at it
 * (branding.logoUrl), so a stored file no list points at would stay on the
 * disk for good. Pinned: the caller's own list is resolved BEFORE the upload
 * is stored, every failure after that removes the file again, a replaced logo
 * goes, and the routes that write a logo file are capped per member.
 *
 * Real router, real requireAuth (HS256 test tokens), real multer writing into
 * a temp folder; the models, the image re-encode and the audit log are mocked.
 */
const express = require('express');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const mockLogoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wine-list-logo-test-'));
const mockBurst = { max: 1000, windowMs: 60 * 1000 };

const mockSaveCopy = jest.fn();
jest.mock('../models/WineList', () => {
  // `new WineList(doc)` is what the duplicate route saves.
  const WineList = jest.fn(function WineList(doc) { Object.assign(this, doc, { _id: 'copy-id', save: mockSaveCopy }); });
  WineList.findOne = jest.fn();
  WineList.find = jest.fn();
  return WineList;
});
jest.mock('../models/Cellar', () => ({ findOne: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/wineListPdf', () => ({ generateWineListPdf: jest.fn() }));
jest.mock('../services/imageSanitizer', () => ({ stripImageMetadata: jest.fn() }));
jest.mock('../services/wineListData', () => ({
  loadWineMap: jest.fn(), loadCellarWines: jest.fn(), entryKey: jest.fn(), allEntries: jest.fn(),
}));
jest.mock('../config/rateLimits', () => ({ get: () => ({ imageUploadBurst: mockBurst }) }));
// The folder is a temp one; deleting and copying act on it for real, so the
// tests can look at what is left on the disk.
jest.mock('../services/wineListLogos', () => {
  const nodeFs = require('fs');
  const nodePath = require('path');
  return {
    LOGO_DIR: mockLogoDir,
    ensureLogoDir: jest.fn(),
    deleteLogoFile: jest.fn((logoUrl) => {
      if (!logoUrl) return;
      try { nodeFs.unlinkSync(nodePath.join(mockLogoDir, nodePath.basename(logoUrl))); } catch { /* already gone */ }
    }),
    copyLogoFile: jest.fn((logoUrl) => {
      const copyName = `copy-of-${nodePath.basename(logoUrl)}`;
      nodeFs.copyFileSync(nodePath.join(mockLogoDir, nodePath.basename(logoUrl)), nodePath.join(mockLogoDir, copyName));
      return `wine-list-logos/${copyName}`;
    }),
  };
});

const WineList = require('../models/WineList');
const { logAudit } = require('../services/audit');
const { stripImageMetadata } = require('../services/imageSanitizer');
const { deleteLogoFile } = require('../services/wineListLogos');
const router = require('./wineLists');

jest.setTimeout(20000);

const USER = '64b000000000000000000001';
const LIST = '64b0000000000000000000a1';
const CELLAR = '64b0000000000000000000c1';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const storedFiles = () => fs.readdirSync(mockLogoDir);

function app() {
  const a = express();
  a.use('/api/wine-lists', router);
  // The app's central handler, reduced to what these tests read.
  // eslint-disable-next-line no-unused-vars
  a.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  return a;
}

function post(urlPath, { user = USER, file = PNG } = {}) {
  const token = jwt.sign({ id: user, roles: ['user'] }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const boundary = '----wine-list-logo-test';
  const payload = file
    ? Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    : Buffer.alloc(0);
  const headers = { authorization: `Bearer ${token}`, 'content-length': payload.length };
  if (file) headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
  return new Promise((resolve, reject) => {
    const server = http.createServer(app());
    server.listen(0, () => {
      const req = http.request({ port: server.address().port, path: urlPath, method: 'POST', headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end(payload);
    });
  });
}

const ownList = (over = {}) => ({
  _id: LIST, user: USER, cellar: CELLAR, branding: {},
  save: jest.fn(async function save() { return this; }),
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  for (const name of storedFiles()) fs.unlinkSync(path.join(mockLogoDir, name));
  stripImageMetadata.mockResolvedValue(undefined);
  mockBurst.max = 1000;
});

afterAll(() => fs.rmSync(mockLogoDir, { recursive: true, force: true }));

describe('POST /api/wine-lists/:id/logo', () => {
  test('an upload for a list that is not the caller\'s is refused and stores no file', async () => {
    WineList.findOne.mockResolvedValue(null);

    const { status } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(404);
    expect(WineList.findOne).toHaveBeenCalledWith({ _id: LIST, user: USER });
    expect(storedFiles()).toEqual([]);
  });

  test('an upload with an id that is not an id is refused and stores no file', async () => {
    const { status } = await post('/api/wine-lists/not-an-id/logo');

    expect(status).toBe(400);
    expect(WineList.findOne).not.toHaveBeenCalled();
    expect(storedFiles()).toEqual([]);
  });

  test('a logo that cannot be processed is removed again', async () => {
    const list = ownList();
    WineList.findOne.mockResolvedValue(list);
    stripImageMetadata.mockRejectedValue(new Error('unsupported image format'));

    const { status } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(400);
    expect(list.save).not.toHaveBeenCalled();
    expect(storedFiles()).toEqual([]);
  });

  test('a logo whose list could not be saved is removed again', async () => {
    const list = ownList({ save: jest.fn().mockRejectedValue(new Error('write failed')) });
    WineList.findOne.mockResolvedValue(list);

    const { status } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(500);
    expect(storedFiles()).toEqual([]);
  });

  test('a list the editor saved while the logo uploaded answers "changed meanwhile", and the file is removed again', async () => {
    const changed = Object.assign(new Error('No matching document found'), { name: 'VersionError' });
    WineList.findOne.mockResolvedValue(ownList({ save: jest.fn().mockRejectedValue(changed) }));

    const { status, body } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(409);
    expect(body.error).toMatch(/modified by another request/);
    expect(storedFiles()).toEqual([]);
  });

  test('a list that is no longer valid answers 400, and the file is removed again', async () => {
    const invalid = Object.assign(new Error('Validation failed'), { name: 'ValidationError' });
    WineList.findOne.mockResolvedValue(ownList({ save: jest.fn().mockRejectedValue(invalid) }));

    const { status, body } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(400);
    expect(body.error).toBe('Invalid wine list data');
    expect(storedFiles()).toEqual([]);
  });

  test('a request without a file changes nothing', async () => {
    const list = ownList({ branding: { logoUrl: 'wine-list-logos/old.png' } });
    WineList.findOne.mockResolvedValue(list);

    const { status } = await post(`/api/wine-lists/${LIST}/logo`, { file: null });

    expect(status).toBe(400);
    expect(list.save).not.toHaveBeenCalled();
    expect(deleteLogoFile).not.toHaveBeenCalled();
  });

  test('a stored logo is the list\'s only one: the one it replaces goes', async () => {
    fs.writeFileSync(path.join(mockLogoDir, 'old.png'), PNG);
    const list = ownList({ branding: { logoUrl: 'wine-list-logos/old.png' } });
    WineList.findOne.mockResolvedValue(list);

    const { status, body } = await post(`/api/wine-lists/${LIST}/logo`);

    expect(status).toBe(200);
    expect(body.logoUrl).toMatch(/^wine-list-logos\/[0-9a-f-]{36}\.png$/);
    expect(list.branding.logoUrl).toBe(body.logoUrl);
    expect(list.save).toHaveBeenCalledTimes(1);
    expect(storedFiles()).toEqual([path.basename(body.logoUrl)]);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'winelist.logo', { type: 'winelist', id: LIST, cellarId: CELLAR });
  });
});

describe('the routes that write a logo file', () => {
  test('are capped per member, one count for uploads and list copies together', async () => {
    mockBurst.max = 2;
    const member = '64b000000000000000000002';
    const other = '64b000000000000000000003';
    fs.writeFileSync(path.join(mockLogoDir, 'source.png'), PNG);
    WineList.findOne.mockImplementation(() => {
      const found = Promise.resolve(ownList());
      // The duplicate route reads the list with .lean(); the upload awaits the query.
      found.lean = async () => null;
      return found;
    });

    const first = await post(`/api/wine-lists/${LIST}/logo`, { user: member });
    const second = await post(`/api/wine-lists/${LIST}/duplicate`, { user: member, file: null });
    const third = await post(`/api/wine-lists/${LIST}/logo`, { user: member });
    const someoneElse = await post(`/api/wine-lists/${LIST}/logo`, { user: other });

    expect(first.status).toBe(200);
    expect(second.status).toBe(404); // counted, though there was nothing to copy
    expect(third.status).toBe(429);
    expect(someoneElse.status).toBe(200);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'system.rate_limit_exceeded', {}, { limiter: 'wine-list-logo', userId: member });
  });
});

describe('POST /api/wine-lists/:id/duplicate', () => {
  const source = { _id: LIST, user: USER, cellar: CELLAR, name: 'Spring', branding: { logoUrl: 'wine-list-logos/source.png' } };

  beforeEach(() => {
    fs.writeFileSync(path.join(mockLogoDir, 'source.png'), PNG);
    WineList.findOne.mockReturnValue({ lean: async () => source });
  });

  test('the copy gets a logo file of its own', async () => {
    mockSaveCopy.mockResolvedValue(undefined);

    const { status, body } = await post(`/api/wine-lists/${LIST}/duplicate`, { file: null });

    expect(status).toBe(201);
    expect(body.branding.logoUrl).toBe('wine-list-logos/copy-of-source.png');
    expect(storedFiles().sort()).toEqual(['copy-of-source.png', 'source.png']);
  });

  test('a copy that could not be saved leaves no copied logo behind', async () => {
    mockSaveCopy.mockRejectedValue(new Error('write failed'));

    const { status } = await post(`/api/wine-lists/${LIST}/duplicate`, { file: null });

    expect(status).toBe(500);
    expect(storedFiles()).toEqual(['source.png']);
  });

  test('a copy of a list that is no longer valid answers 400 and leaves no copied logo behind', async () => {
    mockSaveCopy.mockRejectedValue(Object.assign(new Error('Validation failed'), { name: 'ValidationError' }));

    const { status, body } = await post(`/api/wine-lists/${LIST}/duplicate`, { file: null });

    expect(status).toBe(400);
    expect(body.error).toBe('Invalid wine list data');
    expect(storedFiles()).toEqual(['source.png']);
  });
});
