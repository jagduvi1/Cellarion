/**
 * A stored photo file is read by its first bytes BEFORE sharp is given its
 * path.
 *
 * Thumbnails and label crops are made from files in the uploads folder that
 * are named .jpg, .png or .webp. The name is not the format: a file whose
 * bytes are anything else is answered like a photo that cannot be rendered,
 * and sharp is never called on it. A JPEG, PNG or WebP still renders.
 *
 * sharp is real, behind a spy that counts its calls; the files of other
 * formats are real, decodable images (and an SVG text).
 */
jest.mock('sharp', () => {
  const actual = jest.requireActual('sharp');
  return Object.assign(jest.fn((...args) => actual(...args)), actual);
});
jest.mock('./audit', () => ({ logger: { warn: jest.fn(), info: jest.fn() } }));
jest.mock('../models/BottleImage', () => ({}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { createThumbnailService } = require('./thumbnails');
const { createLabelCrop } = require('./labelCrop');
const { findLabelInImage } = require('./labelFinder');

jest.setTimeout(30000);
// sharp keeps files open in its cache, which blocks the temp-dir cleanup on Windows.
sharp.cache(false);

const PHOTO = ['jpeg', 'png', 'webp'];
const NOT_A_PHOTO = ['heif', 'tiff', 'gif', 'svg'];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="100%" height="100%"/></svg>';
const BOX = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
const samples = {};
let root;

// Every file is stored under a photo's name, whatever its bytes are.
const nameOf = (format) => `stored-${format}.jpg`;
const urlOf = (format) => `/api/uploads/originals/${nameOf(format)}`;
const pathOf = (format) => path.join(root, 'originals', nameOf(format));

function get(handler, reqPath) {
  return new Promise((resolve) => {
    const res = {
      headersSent: false,
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); return this; },
      sendFile(file, opts, cb) { resolve({ status: 200, file }); if (cb) cb(); },
    };
    handler({ path: reqPath, method: 'GET' }, res);
  });
}

beforeAll(async () => {
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'format-first-files-'));
  await fs.promises.mkdir(path.join(root, 'originals'), { recursive: true });
  const canvas = () => sharp({ create: { width: 60, height: 90, channels: 3, background: '#7a1f2b' } });
  samples.jpeg = await canvas().jpeg().toBuffer();
  samples.png = await canvas().png().toBuffer();
  samples.webp = await canvas().webp().toBuffer();
  samples.gif = await canvas().gif().toBuffer();
  samples.tiff = await canvas().tiff().toBuffer();
  samples.heif = await canvas().avif().toBuffer();
  samples.svg = Buffer.from(SVG);
  for (const [format, bytes] of Object.entries(samples)) await fs.promises.writeFile(pathOf(format), bytes);
});

afterAll(async () => {
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe('the thumbnail of a stored photo', () => {
  test.each(NOT_A_PHOTO)('a file named .jpg whose bytes are a %s gets the failed-render answer, and sharp is not called', async (format) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { handler } = createThumbnailService({ uploadsRoot: root, sharp });
    sharp.mockClear();
    expect(await get(handler, `/originals/${nameOf(format)}.webp`)).toEqual({ status: 500, body: { error: 'Thumbnail failed' } });
    expect(sharp).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(root, 'thumbs', 'originals', `${nameOf(format)}.webp`))).toBe(false);
    warn.mockRestore();
  });

  test.each(PHOTO)('a %s is still rendered', async (format) => {
    const { handler } = createThumbnailService({ uploadsRoot: root, sharp });
    const res = await get(handler, `/originals/${nameOf(format)}.webp`);
    expect(res.status).toBe(200);
    expect((await sharp(res.file).metadata()).format).toBe('webp');
  });
});

describe('the label crop of a kept photo', () => {
  test.each(NOT_A_PHOTO)('a file named .jpg whose bytes are a %s is not a kept photo, and sharp is not called', async (format) => {
    const crop = createLabelCrop({ uploadsRoot: root, sharp });
    sharp.mockClear();
    await expect(crop.renderLabelFile(urlOf(format), BOX)).rejects.toThrow('not a kept photo');
    expect(sharp).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(root, 'labels'))).toBe(false);
  });

  test.each(PHOTO)('a %s is still cropped', async (format) => {
    const crop = createLabelCrop({ uploadsRoot: root, sharp });
    const url = await crop.renderLabelFile(urlOf(format), BOX);
    expect(url).toMatch(/^\/api\/uploads\/labels\/[0-9a-f-]+\.webp$/);
    await crop.unlinkLabelFile(url);
    await fs.promises.rm(path.join(root, 'labels'), { recursive: true, force: true });
  });
});

describe('the label finder', () => {
  test.each(NOT_A_PHOTO)('a file, or bytes, that are a %s are refused before sharp is called', async (format) => {
    sharp.mockClear();
    await expect(findLabelInImage(pathOf(format), sharp)).rejects.toThrow(/not a JPEG, PNG or WebP/);
    await expect(findLabelInImage(samples[format], sharp)).rejects.toThrow(/not a JPEG, PNG or WebP/);
    expect(sharp).not.toHaveBeenCalled();
  });

  test.each(PHOTO)('a %s is still analysed, as a file and as bytes', async (format) => {
    expect(await findLabelInImage(pathOf(format), sharp)).toHaveProperty('box');
    expect(await findLabelInImage(samples[format], sharp)).toHaveProperty('box');
  });
});
