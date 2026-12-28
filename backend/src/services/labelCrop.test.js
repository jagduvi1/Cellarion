// services/labelCrop against real files (sharp, a temp uploads folder) and an
// in-memory stand-in for the BottleImage mockRows.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

// libvips keeps recently read files open; Windows then refuses to delete the
// temp folder.
sharp.cache(false);

jest.mock('./thumbnails', () => ({ unlinkThumbFor: jest.fn(async () => {}), warmThumbFor: jest.fn(async () => true) }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn(), info: jest.fn() } }));

const mockRows = new Map();
const mockMatches = (row, filter) => {
  if (filter._id !== undefined && String(row._id) !== String(filter._id)) return false;
  if (filter.processedUrl !== undefined && row.processedUrl !== filter.processedUrl) return false;
  if (filter.$or && !(row.label == null || row.label.source === 'auto')) return false;
  return true;
};
const mockChain = (value) => ({ select() { return this; }, limit() { return this; }, lean: async () => value });
jest.mock('../models/BottleImage', () => ({
  findById: jest.fn((id) => mockChain(mockRows.has(String(id)) ? JSON.parse(JSON.stringify(mockRows.get(String(id)))) : null)),
  findOneAndUpdate: jest.fn((filter, update) => {
    const row = [...mockRows.values()].find((r) => mockMatches(r, filter));
    if (!row) return mockChain(null);
    const before = JSON.parse(JSON.stringify(row));
    Object.assign(row, update.$set);
    return mockChain(before);
  }),
  find: jest.fn((filter) => {
    if (filter['label.url']) return mockChain([...mockRows.values()].filter((r) => r.label && r.label.url).map((r) => ({ label: { url: r.label.url } })));
    return mockChain([...mockRows.values()].filter((r) => r.processedUrl && (r.label == null || (r.label.source === 'auto' && r.label.finder !== '1'))).map((r) => ({ _id: r._id })));
  }),
}));

const { createLabelCrop, cleanBox, labelView } = require('./labelCrop');

let root;
let crop;

// A cut-out bottle with a printed paper label between mockRows 330 and 470.
async function writeBottle(name) {
  const W = 200, H = 600;
  const data = Buffer.alloc(W * H * 4);
  for (let y = 20; y < 580; y++) {
    const half = y < 150 ? 15 : y < 200 ? 15 + ((y - 150) / 50) * 45 : 60;
    for (let x = Math.round(100 - half); x < Math.round(100 + half); x++) {
      const i = (y * W + x) * 4;
      const onLabel = y >= 330 && y < 470;
      const ink = onLabel && y % 10 < 2 && x > 55 && x < 145;
      const c = onLabel ? (ink ? [20, 20, 20] : [235, 230, 220]) : [30, 60, 30];
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  await fs.promises.mkdir(path.join(root, 'processed'), { recursive: true });
  await sharp(data, { raw: { width: W, height: H, channels: 4 } }).webp({ lossless: true }).toFile(path.join(root, 'processed', name));
  return `/api/uploads/processed/${name}`;
}
const labelFiles = () => {
  try { return fs.readdirSync(path.join(root, 'labels')).filter((n) => n.endsWith('.webp')); } catch { return []; }
};

beforeEach(async () => {
  mockRows.clear();
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'labelcrop-'));
  crop = createLabelCrop({ uploadsRoot: root, sharp });
});
afterEach(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('cleanBox', () => {
  test('keeps a box inside the photo, rounded', () => {
    expect(cleanBox({ x: 0.1, y: 0.2, w: 0.5, h: 0.333333 })).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.3333 });
  });
  test('clamps a box that runs past the edge', () => {
    expect(cleanBox({ x: 0.8, y: -0.1, w: 0.5, h: 0.5 })).toEqual({ x: 0.8, y: 0, w: 0.2, h: 0.5 });
  });
  test('refuses a box too small, not numeric, or missing', () => {
    expect(cleanBox({ x: 0.1, y: 0.1, w: 0.01, h: 0.5 })).toBeNull();
    expect(cleanBox({ x: '0.1', y: 0.1, w: 0.5, h: 0.5 })).toBeNull();
    expect(cleanBox({ x: 0.1, y: 0.1, w: 0.5 })).toBeNull();
    expect(cleanBox(null)).toBeNull();
  });
});

describe('labelView', () => {
  test('is where the label is, its file and who set it — not the finder\'s workings', () => {
    expect(labelView({ box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, url: '/api/uploads/labels/a.webp', source: 'auto', finder: '1', confidence: 0.8 }))
      .toEqual({ box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, url: '/api/uploads/labels/a.webp', source: 'auto' });
    expect(labelView(null)).toBeNull();
  });
});

describe('detectLabel', () => {
  test('finds the label of a processed photo, renders the crop and stores both', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });

    const label = await crop.detectLabel('1');

    expect(label).toMatchObject({ source: 'auto', finder: '1' });
    expect(label.box.y).toBeLessThanOrEqual(330 / 600);
    expect(label.url).toMatch(/^\/api\/uploads\/labels\/[0-9a-f-]+\.webp$/);
    expect(labelFiles()).toEqual([path.basename(label.url)]);
    const meta = await sharp(path.join(root, 'labels', path.basename(label.url))).metadata();
    expect(meta.height).toBeLessThan(200); // the band, not the 600-row bottle
    expect(mockRows.get('1').label.url).toBe(label.url);
  });

  test('a photo kept with its background is stored as shown whole, with no file', async () => {
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: '/api/uploads/originals/k.jpg', originalUrl: '/api/uploads/originals/k.jpg', keepBackground: true, label: null });
    const label = await crop.detectLabel('1');
    expect(label).toMatchObject({ box: null, url: null, source: 'auto' });
    expect(labelFiles()).toEqual([]);
  });

  test('a photo the finder cannot read is stored as whole, so the backfill does not return to it', async () => {
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: '/api/uploads/processed/missing.webp', originalUrl: null, label: null });
    const label = await crop.detectLabel('1');
    expect(label).toMatchObject({ box: null, url: null, source: 'auto', finder: '1' });
  });

  test('never touches a label scan or a photo without a kept file', async () => {
    mockRows.set('1', { _id: '1', kind: 'label-scan', processedUrl: null, originalUrl: '/api/uploads/originals/s.jpg', label: null });
    mockRows.set('2', { _id: '2', kind: 'bottle', processedUrl: null, originalUrl: '/api/uploads/originals/u.jpg', label: null });
    expect(await crop.detectLabel('1')).toBeNull();
    expect(await crop.detectLabel('2')).toBeNull();
    expect(mockRows.get('1').label).toBeNull();
  });

  test('keeps a person\'s crop; "find it again" replaces it and deletes the old crop file', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });
    const manual = await crop.setManualLabel(mockRows.get('1'), { x: 0, y: 0, w: 1, h: 0.5 });
    expect(manual.source).toBe('manual');

    expect(await crop.detectLabel('1')).toMatchObject({ source: 'manual' });
    expect(mockRows.get('1').label.url).toBe(manual.url);

    const again = await crop.detectLabel('1', { overManual: true });
    expect(again.source).toBe('auto');
    expect(labelFiles()).toEqual([path.basename(again.url)]);
  });

  test('a photo whose file changed meanwhile keeps its row, and the crop made for the old file is deleted', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });
    const BottleImage = require('../models/BottleImage');
    BottleImage.findOneAndUpdate.mockImplementationOnce(() => mockChain(null));
    expect(await crop.detectLabel('1')).toBeNull();
    expect(labelFiles()).toEqual([]);
  });
});

describe('setManualLabel', () => {
  test('a new box renders a new file under a new name and deletes the one it replaces', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });
    const first = await crop.setManualLabel(mockRows.get('1'), { x: 0.1, y: 0.5, w: 0.8, h: 0.3 });
    const second = await crop.setManualLabel(mockRows.get('1'), { x: 0.1, y: 0.4, w: 0.8, h: 0.4 });
    expect(second.url).not.toBe(first.url);
    expect(labelFiles()).toEqual([path.basename(second.url)]);
    const meta = await sharp(path.join(root, 'labels', path.basename(second.url))).metadata();
    expect(meta).toMatchObject({ width: 160, height: 240 });
  });

  test('the note for the curator\'s list is stored with the crop, and left alone when none is given', async () => {
    mockRows.set('a', { _id: 'a', kind: 'bottle', processedUrl: await writeBottle('a.webp'), label: null, labelChange: null });
    const note = { at: new Date(0), before: { box: null, source: 'auto' } };
    await crop.setManualLabel(mockRows.get('a'), { x: 0, y: 0.5, w: 1, h: 0.3 }, { change: note });
    expect(mockRows.get('a').labelChange).toBe(note);
    await crop.setManualLabel(mockRows.get('a'), { x: 0, y: 0.4, w: 1, h: 0.3 });
    expect(mockRows.get('a').labelChange).toBe(note);
    // The finder is asked for the note once it knows the box.
    await crop.detectLabel('a', { overManual: true, changeFor: (box) => ({ foundAt: box }) });
    expect(mockRows.get('a').labelChange).toEqual({ foundAt: mockRows.get('a').label.box });
    expect(mockRows.get('a').label.box).not.toBeNull();
  });

  test('putting back restores the box and whose it was, cuts the crop anew and clears the note', async () => {
    mockRows.set('a', { _id: 'a', kind: 'bottle', processedUrl: await writeBottle('a.webp'), label: null, labelChange: { at: new Date(0) } });
    await crop.setManualLabel(mockRows.get('a'), { x: 0, y: 0, w: 1, h: 0.3 });
    const replaced = mockRows.get('a').label.url;
    const back = await crop.restoreLabel(mockRows.get('a'), { box: { x: 0, y: 0.5, w: 1, h: 0.3 }, source: 'auto', finder: '1', confidence: 0.7 });
    expect(back).toMatchObject({ box: { x: 0, y: 0.5, w: 1, h: 0.3 }, source: 'auto', finder: '1', confidence: 0.7 });
    expect(mockRows.get('a').labelChange).toBeNull();
    expect(labelFiles()).toEqual([path.basename(back.url)]);
    expect(back.url).not.toBe(replaced);
    const whole = await crop.restoreLabel(mockRows.get('a'), { box: null, source: 'auto' });
    expect(whole).toMatchObject({ box: null, url: null, source: 'auto', finder: null });
    expect(labelFiles()).toEqual([]);
  });

  test('the whole photo stores no box and no file', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });
    await crop.setManualLabel(mockRows.get('1'), { x: 0.1, y: 0.5, w: 0.8, h: 0.3 });
    const whole = await crop.setManualLabel(mockRows.get('1'), null);
    expect(whole).toMatchObject({ box: null, url: null, source: 'manual' });
    expect(labelFiles()).toEqual([]);
  });
});

describe('runLabelBackfill', () => {
  test('crops every photo without a label, once', async () => {
    const a = await writeBottle('a.webp');
    const b = await writeBottle('b.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: a, originalUrl: null, label: null });
    mockRows.set('2', { _id: '2', kind: 'bottle', processedUrl: b, originalUrl: null, label: null });
    expect(await crop.runLabelBackfill({ pauseMs: 0 })).toEqual({ done: 2, failed: 0 });
    expect(labelFiles()).toHaveLength(2);
    expect(await crop.runLabelBackfill({ pauseMs: 0 })).toEqual({ done: 0, failed: 0 });
  });
});

describe('sweepOrphanLabels', () => {
  test('deletes an old crop no photo points at, and keeps the rest', async () => {
    const url = await writeBottle('a.webp');
    mockRows.set('1', { _id: '1', kind: 'bottle', processedUrl: url, originalUrl: null, label: null });
    const kept = await crop.setManualLabel(mockRows.get('1'), { x: 0.1, y: 0.5, w: 0.8, h: 0.3 });
    const dir = path.join(root, 'labels');
    const old = path.join(dir, 'orphan.webp');
    const fresh = path.join(dir, 'fresh.webp');
    fs.writeFileSync(old, 'x');
    fs.writeFileSync(fresh, 'x');
    const hourAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(old, hourAgo, hourAgo);
    fs.utimesSync(path.join(dir, path.basename(kept.url)), hourAgo, hourAgo);

    expect(await crop.sweepOrphanLabels()).toBe(1);
    expect(labelFiles().sort()).toEqual([path.basename(kept.url), 'fresh.webp'].sort());
  });
});
