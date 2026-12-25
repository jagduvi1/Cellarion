/**
 * The format of an image is read from its first bytes BEFORE sharp is called.
 *
 * Every path that hands sharp bytes the server did not write itself names the
 * formats it takes (utils/imageFormat). Bytes of any other format, whatever
 * type they are declared as, get that path's own refusal and sharp is never
 * called on them; every format a path takes still passes.
 *
 * sharp is real, behind a spy that counts its calls. The samples of the
 * formats a path does not take are real, decodable images (and an SVG text),
 * so a path without the check would open them. The files sharp is given by
 * path have their own suite (imageFormatBeforeDecode.storedFiles.test.js).
 */
jest.mock('sharp', () => {
  const actual = jest.requireActual('sharp');
  return Object.assign(jest.fn((...args) => actual(...args)), actual);
});
jest.mock('./aiProvider', () => ({ providerName: jest.fn(() => 'anthropic'), getChatClient: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: jest.fn(() => ({})) }));
jest.mock('./imageProcessor', () => ({
  safeUploadPath: jest.fn(),
  processImage: jest.fn(() => Promise.resolve()),
  hashImageBytes: jest.fn(() => 'hash'),
}));
jest.mock('../config/upload', () => ({ ORIGINALS_DIR: '/tmp/originals', SCANS_DIR: '/tmp/scans' }));
jest.mock('../utils/atomicWrite', () => ({ writeFileAtomic: jest.fn(async () => {}) }));
jest.mock('../models/BottleImage');

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const BottleImage = require('../models/BottleImage');
const { writeFileAtomic } = require('../utils/atomicWrite');
const { safeUploadPath } = require('./imageProcessor');
const { stripImageMetadata, sanitizeImageBuffer, hasStrippableMetadata, hasTransparency } = require('./imageSanitizer');
const { encodeKeptPhoto, prepareRembgInput } = require('./photoFormat');
const { encodeRequestImage, cleanInboundImage } = require('./requestPhoto');
const { ingestBottleImage } = require('./imageOps');
const { renderImage } = require('./photoBytes');
const { prepareReceiptContent } = require('./receiptScan');

jest.setTimeout(30000);
// sharp keeps files open in its cache, which blocks the temp-dir cleanup on Windows.
sharp.cache(false);

const PHOTO = ['jpeg', 'png', 'webp'];
const NOT_A_PHOTO = ['heif', 'tiff', 'gif', 'svg'];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="100%" height="100%"/></svg>';
const samples = {};
let dir;

const inline = (bytes, type = 'jpeg') => `data:image/${type};base64,${bytes.toString('base64')}`;
const fileOf = async (name, bytes) => {
  const file = path.join(dir, name);
  await fs.promises.writeFile(file, bytes);
  return file;
};

beforeAll(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'format-first-'));
  const canvas = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#7a1f2b' } });
  samples.jpeg = await canvas().jpeg().toBuffer();
  samples.png = await canvas().png().toBuffer();
  samples.webp = await canvas().webp().toBuffer();
  samples.gif = await canvas().gif().toBuffer();
  samples.tiff = await canvas().tiff().toBuffer();
  samples.heif = await canvas().avif().toBuffer();
  samples.svg = Buffer.from(SVG);
});

afterAll(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  safeUploadPath.mockImplementation((relative) => path.join(dir, relative));
  BottleImage.mockImplementation(function (doc) {
    Object.assign(this, doc, { _id: 'img-new', save: jest.fn().mockResolvedValue(this) });
  });
});

// The paths that take a JPEG, PNG or WebP: for each, what a refusal looks
// like and what passing looks like. `bytes` are declared as a JPEG wherever
// the path has a declared type or a file name.
const PHOTO_PATHS = {
  'sanitizeImageBuffer (uploads, MCP, imports, label scans, previews)': {
    refuses: (bytes) => expect(sanitizeImageBuffer(bytes)).rejects.toThrow(/unsupported image format/i),
    passes: async (bytes) => expect(Buffer.isBuffer(await sanitizeImageBuffer(bytes))).toBe(true),
  },
  'stripImageMetadata (a stored file named .jpg)': {
    refuses: async (bytes) => {
      const file = await fileOf('logo-refused.jpg', bytes);
      await expect(stripImageMetadata(file)).rejects.toThrow(/unsupported image format/i);
      expect((await fs.promises.readFile(file)).equals(bytes)).toBe(true);
    },
    passes: async (bytes) => expect(stripImageMetadata(await fileOf('logo.jpg', bytes))).resolves.toBeUndefined(),
  },
  'hasStrippableMetadata (a stored file named .jpg)': {
    refuses: async (bytes) => expect(hasStrippableMetadata(await fileOf('probe-refused.jpg', bytes))).rejects.toThrow(/unsupported image format/i),
    passes: async (bytes) => expect(await hasStrippableMetadata(await fileOf('probe.jpg', bytes))).toBe(false),
  },
  'hasTransparency (a request photo)': {
    refuses: async (bytes) => expect(await hasTransparency(bytes)).toBe(false),
    passes: async (bytes) => {
      expect(await hasTransparency(bytes)).toBe(false);
      expect(sharp).toHaveBeenCalled();
    },
  },
  'encodeKeptPhoto (the kept photo)': {
    refuses: (bytes) => expect(encodeKeptPhoto(bytes)).rejects.toThrow(/JPEG, PNG or WebP/),
    passes: async (bytes) => expect((await sharp(await encodeKeptPhoto(bytes)).metadata()).format).toBe('webp'),
  },
  'prepareRembgInput (the frame for background removal)': {
    refuses: (bytes) => expect(prepareRembgInput(bytes)).rejects.toThrow(/JPEG, PNG or WebP/),
    passes: async (bytes) => expect((await prepareRembgInput(bytes)).buffer).toBe(bytes),
  },
  'encodeRequestImage (a photo travelling with a request)': {
    refuses: async (bytes) => expect(await encodeRequestImage(bytes)).toBeNull(),
    passes: async (bytes) => expect(await encodeRequestImage(bytes)).toMatch(/^data:image\/webp;base64,/),
  },
  'cleanInboundImage (an inline photo through a key)': {
    refuses: async (bytes) => expect(await cleanInboundImage(inline(bytes))).toBeNull(),
    passes: async (bytes) => expect(await cleanInboundImage(inline(bytes))).toMatch(/^data:image\/webp;base64,/),
  },
  'ingestBottleImage (the shared photo pipeline)': {
    refuses: async (bytes) => {
      const res = await ingestBottleImage({ buffer: bytes, userId: 'u1' }, { user: { id: 'u1' } });
      expect(res.error).toEqual({ status: 400, message: 'Image could not be processed — it must be a JPEG, PNG or WebP within normal dimensions' });
      expect(writeFileAtomic).not.toHaveBeenCalled();
    },
    passes: async (bytes) => {
      const res = await ingestBottleImage({ buffer: bytes, userId: 'u1' }, { user: { id: 'u1' } });
      expect(res.error).toBeUndefined();
      expect(writeFileAtomic).toHaveBeenCalledTimes(1);
    },
  },
};

describe.each(Object.keys(PHOTO_PATHS))('%s', (name) => {
  test.each(NOT_A_PHOTO)('bytes that are a %s are refused before sharp is called', async (format) => {
    sharp.mockClear();
    await PHOTO_PATHS[name].refuses(samples[format]);
    expect(sharp).not.toHaveBeenCalled();
  });

  test.each(PHOTO)('a %s still passes', async (format) => {
    await PHOTO_PATHS[name].passes(samples[format]);
  });
});

describe('renderImage (a stored reference shown to an MCP client)', () => {
  test.each(['heif', 'tiff', 'svg'])('an inline image declared as a JPEG whose bytes are a %s is refused before sharp is called', async (format) => {
    sharp.mockClear();
    await expect(renderImage(inline(samples[format]))).rejects.toThrow(/not an image this server shows/i);
    expect(sharp).not.toHaveBeenCalled();
  });

  test.each(['heif', 'tiff', 'svg'])('an upload file named .jpg whose bytes are a %s is refused before sharp is called', async (format) => {
    await fileOf(`stored-${format}.jpg`, samples[format]);
    sharp.mockClear();
    await expect(renderImage(`/api/uploads/stored-${format}.jpg`)).rejects.toThrow(/not an image this server shows/i);
    expect(sharp).not.toHaveBeenCalled();
  });

  test.each([...PHOTO, 'gif'])('an inline %s and an upload file of one are still rendered', async (format) => {
    expect((await renderImage(inline(samples[format], format))).mimeType).toBe('image/jpeg');
    await fileOf(`stored.${format}`, samples[format]);
    expect((await renderImage(`/api/uploads/stored.${format}`)).mimeType).toBe('image/jpeg');
  });
});

describe('prepareReceiptContent (a receipt photo)', () => {
  const upload = (bytes) => [{ buffer: bytes, mimetype: 'image/jpeg', originalname: 'receipt.jpg' }];

  test.each([['tiff', 'unsupported_type'], ['gif', 'unsupported_type'], ['svg', 'unreadable_image']])(
    'a photo declared as a JPEG whose bytes are a %s is refused (%s) before sharp is called', async (format, code) => {
      sharp.mockClear();
      await expect(prepareReceiptContent(upload(samples[format]))).rejects.toMatchObject({ status: 400, code });
      expect(sharp).not.toHaveBeenCalled();
    });

  test.each([...PHOTO, 'heif'])('a %s is still read', async (format) => {
    const { blocks, stats } = await prepareReceiptContent(upload(samples[format]));
    expect(stats).toEqual({ pdf: false, files: 1, images: 1 });
    expect(blocks[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } });
  });
});
