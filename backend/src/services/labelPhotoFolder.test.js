/**
 * services/labelPhotoFolder — the label photos that are still among the ordinary ones.
 *
 * WHY THIS TEST EXISTS:
 * The move touches the only copy of a member's photo. Whatever fails half-way, the row
 * must still name a file that is there, and one bad photo must not keep the others
 * where anybody with the address can open them. Real files in a folder of this run;
 * the rows are a stand-in.
 */
const mockRows = new Map();
jest.mock('../models/BottleImage', () => ({
  find: jest.fn((filter) => ({ select: () => ({ lean: async () => [...mockRows.values()].filter((r) => r.kind === filter.kind && filter.originalUrl.test(r.originalUrl)).map((r) => ({ ...r })) }) })),
  updateOne: jest.fn(async ({ _id, originalUrl }, { $set }) => {
    const row = mockRows.get(_id);
    if (!row || row.originalUrl !== originalUrl) return { modifiedCount: 0 };
    Object.assign(row, $set);
    return { modifiedCount: 1 };
  }),
  countDocuments: jest.fn(async () => 0),
}));
jest.mock('./audit', () => ({ logger: { warn: jest.fn(), info: jest.fn() } }));
let mockRoot;
jest.mock('./imageProcessor', () => {
  const path = require('path');
  const safeUploadPath = (part) => path.join(mockRoot, part);
  return {
    safeUploadPath,
    unlinkIfUnreferenced: jest.fn(async (id, url) => require('fs').promises.unlink(safeUploadPath(url.replace('/api/uploads/', ''))).catch(() => {})),
  };
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const BottleImage = require('../models/BottleImage');
const { logger } = require('./audit');
const { moveLabelPhotos } = require('./labelPhotoFolder');

const files = () => Object.fromEntries(['originals', 'scans'].map((folder) => [folder, fs.readdirSync(path.join(mockRoot, folder)).sort()]));
const put = (id, folder, { kind = 'label-scan', file = true } = {}) => {
  mockRows.set(id, { _id: id, kind, originalUrl: `/api/uploads/${folder}/${id}.jpg` });
  if (file) fs.writeFileSync(path.join(mockRoot, folder, `${id}.jpg`), `bytes of ${id}`);
};
const urlOf = (id) => mockRows.get(id).originalUrl;

beforeEach(() => {
  mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cellarion-scans-'));
  for (const folder of ['originals', 'scans']) fs.mkdirSync(path.join(mockRoot, folder));
  mockRows.clear();
  jest.clearAllMocks();
});
afterEach(() => fs.rmSync(mockRoot, { recursive: true, force: true }));

test('one among the ordinary photos is moved, file and row; the others stay as they are', async () => {
  put('old', 'originals');
  put('new', 'scans');
  put('bottle', 'originals', { kind: 'bottle' });
  expect(await moveLabelPhotos()).toBe(1);
  expect(files()).toEqual({ originals: ['bottle.jpg'], scans: ['new.jpg', 'old.jpg'] });
  expect(fs.readFileSync(path.join(mockRoot, 'scans', 'old.jpg'), 'utf8')).toBe('bytes of old');
  expect([urlOf('old'), urlOf('new'), urlOf('bottle')]).toEqual(['/api/uploads/scans/old.jpg', '/api/uploads/scans/new.jpg', '/api/uploads/originals/bottle.jpg']);
  expect(await moveLabelPhotos()).toBe(0);
});

test('one that cannot be moved keeps its file and its address, and does not stop the next', async () => {
  put('first', 'originals');
  put('second', 'originals');
  BottleImage.updateOne.mockRejectedValueOnce(new Error('the database is away'));
  expect(await moveLabelPhotos()).toBe(1);
  expect(urlOf('first')).toBe('/api/uploads/originals/first.jpg');
  expect(files().originals).toEqual(['first.jpg']);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  // The next night goes on where this one stopped.
  expect(await moveLabelPhotos()).toBe(1);
  expect(files()).toEqual({ originals: [], scans: ['first.jpg', 'second.jpg'] });
});

test('a row that went while its file was copied leaves the old file to whoever took it', async () => {
  put('gone', 'originals');
  BottleImage.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
  expect(await moveLabelPhotos()).toBe(0);
  expect(files().originals).toEqual(['gone.jpg']);
});

test('one whose file is missing is not tried again every night', async () => {
  put('lost', 'originals', { file: false });
  await moveLabelPhotos();
  expect(urlOf('lost')).toBe('/api/uploads/scans/lost.jpg');
  expect(logger.warn).not.toHaveBeenCalled();
});
