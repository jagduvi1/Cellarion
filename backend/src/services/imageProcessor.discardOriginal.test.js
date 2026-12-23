/**
 * imageProcessor keeps ONLY the processed file once background removal has
 * succeeded.
 *
 * A kept original is served from /api/uploads/originals/, background and
 * all, for as long as it exists. Nothing needs the raw frame once
 * rembg has run, so processImage deletes it (discardOriginal).
 * Pinned here: the happy path drops the original file AND the pointer; a
 * failed rembg run keeps both (the retry needs its source); a keepBackground
 * row, whose "original" IS the kept file, is never touched; a file another
 * record still references stays on disk while this record drops its pointer.
 */
jest.mock('../config/upload', () => ({ PROCESSED_DIR: '/app/uploads/processed' }));
jest.mock('../models/BottleImage', () => ({
  findById: jest.fn(),
  countDocuments: jest.fn(),
  updateOne: jest.fn(),
}));
// The logger writes through fs, which is mocked below.
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('fs', () => ({
  readFileSync: jest.fn(() => Buffer.from('raw-upload-bytes')),
  writeFileSync: jest.fn(),
  existsSync: jest.fn(() => true),
  promises: {
    unlink: jest.fn().mockResolvedValue(undefined),
    readdir: jest.fn().mockResolvedValue([]),
    stat: jest.fn(),
    // The kept file is written to a temp name and renamed into place (utils/atomicWrite).
    writeFile: jest.fn().mockResolvedValue(undefined),
    rename: jest.fn().mockResolvedValue(undefined),
  },
}));
// The sizes and the WebP encode have their own suite (photoFormat.test.js).
jest.mock('./photoFormat', () => ({
  prepareRembgInput: jest.fn(async (buf) => ({ buffer: Buffer.concat([Buffer.from('small:'), buf]), type: 'image/jpeg', filename: 'input.jpg' })),
  encodeKeptPhoto: jest.fn(async () => Buffer.from('kept-webp-bytes')),
  KEPT_EXTENSION: 'webp',
}));
jest.mock('./thumbnails', () => ({
  ...jest.requireActual('./thumbnails'),
  warmThumbFor: jest.fn().mockResolvedValue(true),
}));
jest.mock('../models/WineDefinition', () => ({ findByIdAndUpdate: jest.fn().mockResolvedValue(null) }));
jest.mock('./search', () => ({ indexWine: jest.fn() }));
// A server that does not review photos publishes one where it settles.
jest.mock('./trustedContributions', () => ({ approvePhotoIfTrusted: jest.fn().mockResolvedValue(false) }));

const crypto = require('crypto');
const fs = require('fs');
const BottleImage = require('../models/BottleImage');
const { prepareRembgInput, encodeKeptPhoto } = require('./photoFormat');
const { warmThumbFor } = require('./thumbnails');
const { approvePhotoIfTrusted } = require('./trustedContributions');
const { processImage, discardOriginal, unlinkImageFiles, whenProcessingIdle } = require('./imageProcessor');

const ORIG = '/api/uploads/originals/abc.jpg';
const PROC = '/api/uploads/processed/abc.webp';

function makeDoc(over = {}) {
  return {
    _id: 'img1', status: 'uploaded', keepBackground: false, assignedToWine: false,
    originalUrl: ORIG, processedUrl: null, contentHash: null,
    save: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
}

// processImage loads the doc once (awaited directly), then re-reads a
// projection for the official-wine hook (.select()). First call → the doc;
// every later call → a non-official projection.
function loadDoc(doc) {
  BottleImage.findById.mockReset();
  BottleImage.findById
    .mockResolvedValueOnce(doc)
    .mockImplementation(() => ({ select: jest.fn().mockResolvedValue({ assignedToWine: false }) }));
}

function rembg({ ok = true, status = 200 } = {}) {
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status,
    arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer,
    text: async () => 'boom',
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  BottleImage.countDocuments.mockResolvedValue(0);
  BottleImage.updateOne.mockResolvedValue({ acknowledged: true });
});

describe('processImage', () => {
  test('a successful rembg run deletes the original file and nulls originalUrl — the processed file is the only copy', async () => {
    const doc = makeDoc();
    loadDoc(doc);
    rembg();

    await processImage('img1');

    expect(doc.status).toBe('processed');
    expect(doc.processedUrl).toBe(PROC);
    // Ready: handed to the unreviewed-server publish (a no-op where review is on).
    expect(approvePhotoIfTrusted).toHaveBeenCalledWith('img1');
    // Never half-written into the public folder: temp name, then renamed.
    const [tmpPath, bytes] = fs.promises.writeFile.mock.calls[0];
    expect(tmpPath).toMatch(/^\/app\/uploads\/processed\/abc\.webp\..+\.tmp$/);
    expect(bytes).toEqual(expect.any(Buffer));
    expect(fs.promises.rename).toHaveBeenCalledWith(tmpPath, '/app/uploads/processed/abc.webp');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/originals/abc.jpg');
    expect(BottleImage.updateOne).toHaveBeenCalledWith(
      { _id: 'img1', originalUrl: ORIG },
      { $set: { originalUrl: null } },
    );
    expect(doc.originalUrl).toBeNull();
  });

  test('rembg gets the scaled-down frame; the WebP of its answer is what is written, hashed and thumbnailed', async () => {
    const doc = makeDoc();
    loadDoc(doc);
    rembg();

    await processImage('img1');

    expect(prepareRembgInput).toHaveBeenCalledWith(Buffer.from('raw-upload-bytes'));
    const sent = global.fetch.mock.calls[0][1].body.get('image');
    expect(sent.type).toBe('image/jpeg');
    expect(Buffer.from(await sent.arrayBuffer()).toString()).toBe('small:raw-upload-bytes');
    // The PNG rembg answered with is encoded, and only the encoded bytes are kept.
    expect(Buffer.from(encodeKeptPhoto.mock.calls[0][0])).toEqual(Buffer.from([137, 80, 78, 71]));
    expect(fs.promises.writeFile.mock.calls[0][1].toString()).toBe('kept-webp-bytes');
    expect(doc.contentHash).toBe(crypto.createHash('sha256').update('kept-webp-bytes').digest('hex'));
    expect(warmThumbFor).toHaveBeenCalledWith(PROC);
  });

  test('a photo that cannot be encoded fails like a rembg failure — original kept, retryable, nothing written', async () => {
    encodeKeptPhoto.mockRejectedValueOnce(new Error('corrupt PNG'));
    const doc = makeDoc();
    loadDoc(doc);
    rembg();
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    await processImage('img1');

    expect(doc.status).toBe('uploaded');
    expect(doc.processedUrl).toBeNull();
    expect(doc.originalUrl).toBe(ORIG);
    expect(fs.promises.writeFile).not.toHaveBeenCalled();
    expect(fs.promises.unlink).not.toHaveBeenCalled();
    error.mockRestore();
  });

  // Release audit 2026-09-27 (L): the settled status was computed when the job
  // started, so an admin approving the photo while rembg ran had the approval
  // overwritten with 'processed' a moment later.
  test("the wine's official picture moves to the processed file and the wine's updatedAt moves with it", async () => {
    const WineDefinition = require('../models/WineDefinition');
    const doc = makeDoc();
    BottleImage.findById.mockReset();
    BottleImage.findById
      .mockResolvedValueOnce(doc)
      .mockImplementation(() => ({ select: jest.fn().mockResolvedValue({ assignedToWine: true, wineDefinition: 'w1', status: 'approved' }) }));
    rembg();

    await processImage('img1');

    expect(WineDefinition.findByIdAndUpdate).toHaveBeenCalledWith('w1', { image: PROC, updatedAt: expect.any(Date) });
  });

  test('an approval that lands while rembg runs is kept, not overwritten with processed', async () => {
    const doc = makeDoc();
    BottleImage.findById.mockReset();
    BottleImage.findById
      .mockResolvedValueOnce(doc)
      .mockImplementation(() => ({ select: jest.fn().mockResolvedValue({ assignedToWine: false, status: 'approved' }) }));
    rembg();

    await processImage('img1');

    expect(doc.status).toBe('approved');
    expect(doc.processedUrl).toBe(PROC);
    expect(fs.promises.rename).toHaveBeenCalled();
  });

  test('a FAILED rembg run keeps the original — the retry needs its source', async () => {
    const doc = makeDoc();
    loadDoc(doc);
    rembg({ ok: false, status: 500 });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    await processImage('img1');

    expect(doc.status).toBe('uploaded');
    expect(doc.originalUrl).toBe(ORIG);
    expect(fs.promises.unlink).not.toHaveBeenCalled();
    expect(BottleImage.updateOne).not.toHaveBeenCalled();
    error.mockRestore();
    expect(approvePhotoIfTrusted).not.toHaveBeenCalled();
  });

  test('a keepBackground row is settled from its original and nothing is deleted', async () => {
    const doc = makeDoc({ keepBackground: true });
    loadDoc(doc);
    global.fetch = jest.fn(() => { throw new Error('rembg must not be called'); });

    await processImage('img1');

    expect(doc.processedUrl).toBe(ORIG);
    expect(doc.originalUrl).toBe(ORIG);
    expect(fs.promises.unlink).not.toHaveBeenCalled();
    expect(approvePhotoIfTrusted).toHaveBeenCalledWith('img1');
  });
});

describe('a photo its uploader deletes while rembg runs', () => {
  const PROC_FILE = expect.stringMatching(/processed[\\/]abc\.webp$/);

  test('gone when the result is ready: the file just written is deleted and no row is saved', async () => {
    const doc = makeDoc();
    rembg();
    BottleImage.findById.mockReset();
    BottleImage.findById
      .mockResolvedValueOnce(doc)
      .mockImplementation(() => ({ select: jest.fn().mockResolvedValue(null) }));
    await processImage('img1');
    expect(fs.promises.unlink).toHaveBeenCalledWith(PROC_FILE);
    expect(doc.save).toHaveBeenCalledTimes(1); // only 'processing', before rembg
    expect(warmThumbFor).not.toHaveBeenCalled();
    expect(approvePhotoIfTrusted).not.toHaveBeenCalled();
  });

  test('gone between that check and the save: the failed save deletes the file too', async () => {
    const doc = makeDoc();
    doc.save.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('No document found for query'));
    rembg();
    const answers = [{ assignedToWine: false }, null];
    BottleImage.findById.mockReset();
    BottleImage.findById
      .mockResolvedValueOnce(doc)
      .mockImplementation(() => ({ select: jest.fn().mockResolvedValue(answers.shift()) }));
    await expect(processImage('img1')).resolves.toBeUndefined();
    expect(fs.promises.unlink).toHaveBeenCalledWith(PROC_FILE);
    expect(doc.save).toHaveBeenCalledTimes(2); // not put back to 'uploaded'
  });

  test('a check that fails is not taken for a deletion: the row is put back for a retry', async () => {
    const doc = makeDoc();
    rembg({ ok: false, status: 500 });
    BottleImage.findById.mockReset();
    BottleImage.findById
      .mockResolvedValueOnce(doc)
      .mockImplementation(() => ({ select: jest.fn().mockRejectedValue(new Error('database away')) }));
    await processImage('img1');
    expect(doc.status).toBe('uploaded');
    expect(doc.save).toHaveBeenCalledTimes(2);
    expect(fs.promises.unlink).not.toHaveBeenCalled();
  });
});

describe('discardOriginal', () => {
  test("keeps a file another record still references, but drops this record's pointer", async () => {
    BottleImage.countDocuments.mockResolvedValue(1);
    const doc = makeDoc({ processedUrl: PROC });

    await discardOriginal(doc);

    // The shared file stays; only its thumbnail (this record's card view) goes.
    expect(fs.promises.unlink).not.toHaveBeenCalledWith('/app/uploads/originals/abc.jpg');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/thumbs/originals/abc.jpg.webp');
    expect(BottleImage.updateOne).toHaveBeenCalledWith({ _id: 'img1', originalUrl: ORIG }, { $set: { originalUrl: null } });
    expect(doc.originalUrl).toBeNull();
  });

  test('never touches a row whose original IS the kept file (keepBackground: processedUrl === originalUrl)', async () => {
    const doc = makeDoc({ keepBackground: true, processedUrl: ORIG });
    await discardOriginal(doc);
    expect(fs.promises.unlink).not.toHaveBeenCalled();
    expect(BottleImage.updateOne).not.toHaveBeenCalled();
    expect(doc.originalUrl).toBe(ORIG);
  });

  test('never touches a row with no processed file (failed run, or an imported never-cropped photo)', async () => {
    const doc = makeDoc({ processedUrl: null });
    await discardOriginal(doc);
    expect(fs.promises.unlink).not.toHaveBeenCalled();
    expect(BottleImage.updateOne).not.toHaveBeenCalled();
    expect(doc.originalUrl).toBe(ORIG);
  });

  test('an unlink failure is logged, not thrown — and the pointer is still dropped so nothing serves the file', async () => {
    fs.promises.unlink.mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const doc = makeDoc({ processedUrl: PROC });

    await expect(discardOriginal(doc)).resolves.toBeUndefined();

    expect(doc.originalUrl).toBeNull();
    expect(BottleImage.updateOne).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('unlinkImageFiles (same contract after the refactor)', () => {
  test('unlinks both files of an unreferenced record, and the processed file\'s thumbnail', async () => {
    await unlinkImageFiles(makeDoc({ processedUrl: PROC }));
    expect(fs.promises.unlink).toHaveBeenCalledTimes(4);
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/originals/abc.jpg');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/processed/abc.webp');
    // services/thumbnails — both folders have thumbnails since 2026-09-27.
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/thumbs/processed/abc.webp.webp');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/thumbs/originals/abc.jpg.webp');
  });

  test('a photo processed before WebP (a .png) is deleted the same way', async () => {
    await unlinkImageFiles(makeDoc({ originalUrl: null, processedUrl: '/api/uploads/processed/old.png' }));
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/processed/old.png');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/app/uploads/thumbs/processed/old.png.webp');
  });

  test('keeps a file another record shares', async () => {
    BottleImage.countDocuments.mockResolvedValue(2);
    await unlinkImageFiles(makeDoc({ processedUrl: PROC }));
    expect(fs.promises.unlink).not.toHaveBeenCalled();
  });
});

describe('processImage gates (post-ship audit 2026-09-03)', () => {
  test('a label scan is never sent to rembg, so its frame is never discarded', async () => {
    const doc = makeDoc({ kind: 'label-scan' });
    loadDoc(doc);
    global.fetch = jest.fn();
    await processImage('img1');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(doc.save).not.toHaveBeenCalled();
    expect(doc.originalUrl).toBe(ORIG);
  });

  test('an image approved before processing is processed and STAYS approved', async () => {
    const doc = makeDoc({ status: 'approved' });
    loadDoc(doc);
    rembg();
    await processImage('img1');
    expect(doc.status).toBe('approved');
    expect(doc.processedUrl).toBe(PROC);
    expect(doc.originalUrl).toBeNull();
  });

  test('a failed run on an approved image keeps it approved with its original', async () => {
    const doc = makeDoc({ status: 'approved' });
    loadDoc(doc);
    rembg({ ok: false, status: 500 });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await processImage('img1');
    expect(doc.status).toBe('approved');
    expect(doc.originalUrl).toBe(ORIG);
    error.mockRestore();
  });

  // attachOfficialWineImage (an admin's official picture, an approved wine
  // request's photo) marks the row official right after starting this job,
  // so the job's own snapshot still says uploaded / not official.
  test('a failed run on an image made official while it ran keeps it approved', async () => {
    const doc = makeDoc();
    loadDoc(doc);
    BottleImage.findById.mockImplementation(() => ({ select: jest.fn().mockResolvedValue({ assignedToWine: true, status: 'approved' }) }));
    rembg({ ok: false, status: 500 });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await processImage('img1');
    expect(doc.status).toBe('approved');
    expect(doc.originalUrl).toBe(ORIG);
    error.mockRestore();
  });

  test('an approved image that already has a processed file is left alone', async () => {
    const doc = makeDoc({ status: 'approved', processedUrl: PROC });
    loadDoc(doc);
    global.fetch = jest.fn();
    await processImage('img1');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(doc.save).not.toHaveBeenCalled();
  });
});

describe('whenProcessingIdle (graceful shutdown waits for it)', () => {
  test('resolves at once when nothing is running', async () => {
    await expect(whenProcessingIdle()).resolves.toBeUndefined();
  });

  test('resolves only once the background removal in progress has finished', async () => {
    let answer;
    global.fetch = jest.fn(() => new Promise((resolve) => {
      answer = () => resolve({ ok: true, status: 200, arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer, text: async () => '' });
    }));
    const doc = makeDoc();
    loadDoc(doc);

    const run = processImage('img1');
    let idle = false;
    const waiting = whenProcessingIdle().then(() => { idle = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(idle).toBe(false); // rembg has not answered yet

    answer();
    await run;
    await waiting;
    expect(idle).toBe(true);
    expect(doc.status).toBe('processed');
  });
});
