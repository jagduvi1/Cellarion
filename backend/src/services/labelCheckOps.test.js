// The curator's look at label close-ups: which photos are on the list, and
// what keep / put back / fix do (services/labelCheckOps; MCP list_image_queue
// queue "label_crop" and check_photo_label).
jest.mock('../models/BottleImage', () => ({ findById: jest.fn(), find: jest.fn(), updateOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./labelCrop', () => ({
  ...jest.requireActual('./labelCrop'),
  setManualLabel: jest.fn(),
  restoreLabel: jest.fn(),
}));
jest.mock('./imageModerationOps', () => ({
  isPublished: jest.requireActual('./imageModerationOps').isPublished,
  dismissImageReport: jest.fn(async () => ({ ok: true })),
}));

const BottleImage = require('../models/BottleImage');
const { logAudit, logger } = require('./audit');
const { setManualLabel, restoreLabel } = require('./labelCrop');
const { dismissImageReport } = require('./imageModerationOps');
const { labelCheckFilter, checkPhotoLabel, reportedForLabelOnly, closeUpSeen } = require('./labelCheckOps');

const ME = 'a'.repeat(24);
const IMG = 'c'.repeat(24);
const CTX = { req: { headers: {} }, user: { id: ME, roles: ['somm'] }, via: 'mcp' };
const BEFORE = { box: { x: 0.2, y: 0.1, w: 0.6, h: 0.2 }, source: 'auto', finder: '1', confidence: 0.7 };
const NOW = { box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 }, url: '/api/uploads/labels/n.webp', source: 'manual' };
const AT = new Date('2026-12-20T10:00:00Z');
const report = (reason, at = AT) => ({ reason, createdAt: at });
const photo = (over = {}) => ({
  _id: IMG, kind: 'bottle', status: 'approved', visibility: 'public', processedUrl: '/api/uploads/processed/p.webp',
  label: NOW, labelChange: { at: AT, before: BEFORE }, reports: [], reportedAt: null, ...over,
});
const found = (doc) => BottleImage.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });

beforeEach(() => {
  jest.clearAllMocks();
  BottleImage.updateOne.mockResolvedValue({ matchedCount: 1 });
  restoreLabel.mockResolvedValue({ ...BEFORE, url: '/api/uploads/labels/b.webp' });
  setManualLabel.mockImplementation(async (_img, box) => ({ box, url: box ? '/api/uploads/labels/f.webp' : null, source: 'manual' }));
});

describe('reportedForLabelOnly', () => {
  test('the reports still waiting are all about the close-up; answered ones do not count', () => {
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('label-crop')] })).toBe(true);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('not-this-wine', new Date(0)), report('label-crop')] })).toBe(true);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('label-crop'), report('offensive')] })).toBe(false);
    expect(reportedForLabelOnly({ reportedAt: null, reports: [report('label-crop')] })).toBe(false);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [] })).toBe(false);
  });

  test('a report stamped a millisecond before reportedAt is open; one far older is answered', () => {
    const msBefore = (ms) => new Date(AT.getTime() - ms);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('label-crop', msBefore(1))] })).toBe(true);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('offensive', msBefore(1)), report('label-crop')] })).toBe(false);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('label-crop', msBefore(60 * 1000))] })).toBe(false);
    expect(reportedForLabelOnly({ reportedAt: AT, reports: [report('offensive', msBefore(60 * 1000)), report('label-crop')] })).toBe(true);
  });
});

test('the list holds published photos only: changed ones, and those reported only for the close-up', async () => {
  const rows = [
    { _id: '1', reportedAt: AT, reports: [report('label-crop')] },
    { _id: '2', reportedAt: AT, reports: [report('label-crop'), report('private-info')] },
  ];
  BottleImage.find.mockReturnValue({ select: () => ({ limit: () => ({ lean: async () => rows }) }) });
  const published = { kind: { $ne: 'label-scan' }, status: 'approved', visibility: 'public', processedUrl: { $type: 'string' } };
  expect(await labelCheckFilter()).toEqual({ ...published, $or: [{ 'labelChange.at': { $type: 'date' } }, { _id: { $in: ['1'] } }] });
  expect(BottleImage.find).toHaveBeenCalledWith({ ...published, reportedAt: { $ne: null }, 'reports.reason': 'label-crop' });
});

describe('closeUpSeen: a photo published with its close-up in view', () => {
  const waiting = (doc) => BottleImage.findOneAndUpdate.mockReturnValue({ lean: async () => doc });

  test('the waiting change is accepted, with one activity row like "keep"', async () => {
    waiting({ _id: IMG, label: NOW });
    await closeUpSeen(CTX, IMG);
    expect(BottleImage.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: IMG, 'labelChange.at': { $type: 'date' } },
      { $set: { labelChange: null } },
      { returnDocument: 'before', projection: { label: 1 } }
    );
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(CTX.req, 'image.labelCheck', { type: 'image', id: IMG },
      { via: 'mcp', decision: 'keep', changed: true, reported: false, whole: false, atPhotoReview: true });
  });

  test('a close-up that shows the whole photo is recorded as whole', async () => {
    waiting({ _id: IMG, label: { box: null, url: null, source: 'manual' } });
    await closeUpSeen(CTX, IMG);
    expect(logAudit.mock.calls[0][3]).toMatchObject({ whole: true });
  });

  test('with nothing waiting no row is written', async () => {
    waiting(null);
    await closeUpSeen(CTX, IMG);
    expect(logAudit).not.toHaveBeenCalled();
  });
});

test('keep: only the note goes, the crop is not cut again', async () => {
  found(photo());
  const r = await checkPhotoLabel(CTX, IMG, { decision: 'keep' });
  expect(r).toEqual({ ok: true, label: { box: NOW.box, url: NOW.url, source: 'manual' }, reportAnswered: false });
  expect(BottleImage.updateOne).toHaveBeenCalledWith({ _id: IMG, 'labelChange.at': AT }, { $set: { labelChange: null } });
  expect(setManualLabel).not.toHaveBeenCalled();
  expect(restoreLabel).not.toHaveBeenCalled();
  expect(logAudit).toHaveBeenCalledWith(CTX.req, 'image.labelCheck', { type: 'image', id: IMG },
    { via: 'mcp', decision: 'keep', changed: true, reported: false, whole: false });
});

test('keep does not accept a change made after the curator read the photo', async () => {
  found(photo());
  BottleImage.updateOne.mockResolvedValue({ matchedCount: 0 });
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'keep' })).toMatchObject({ ok: false, code: 'conflict' });
  expect(logAudit).not.toHaveBeenCalled();
});

test('put back: the frame before the change, with its own origin', async () => {
  found(photo());
  const r = await checkPhotoLabel(CTX, IMG, { decision: 'put_back' });
  expect(restoreLabel).toHaveBeenCalledWith(expect.objectContaining({ _id: IMG }), BEFORE);
  expect(r).toMatchObject({ ok: true, label: { box: BEFORE.box, source: 'auto' } });
});

test('fix: the curator\'s box, or the whole photo, and it needs no further check', async () => {
  found(photo());
  const box = { x: 0, y: 0.5, w: 1, h: 0.25 };
  expect((await checkPhotoLabel(CTX, IMG, { decision: 'fix', box })).label.box).toEqual(box);
  expect(setManualLabel).toHaveBeenCalledWith(expect.anything(), box, { change: null });
  found(photo());
  expect((await checkPhotoLabel(CTX, IMG, { decision: 'fix', box: null })).label.box).toBeNull();
  found(photo());
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'fix' })).toMatchObject({ ok: false, code: 'invalid_input' });
  found(photo());
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'fix', box: { x: 0, y: 0, w: 0.01, h: 1 } })).toMatchObject({ ok: false, code: 'invalid_input' });
});

test('a photo only reported: keep or fix answers the report, and there is nothing to put back', async () => {
  const reported = { labelChange: null, reportedAt: AT, reports: [report('label-crop')] };
  found(photo(reported));
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'put_back' })).toMatchObject({ ok: false, code: 'invalid_input' });
  expect(dismissImageReport).not.toHaveBeenCalled();
  found(photo(reported));
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'keep' })).toMatchObject({ ok: true, reportAnswered: true });
  expect(dismissImageReport).toHaveBeenCalledWith({ imageId: IMG, actorId: ME, req: CTX.req, via: 'mcp' });
  expect(BottleImage.updateOne).not.toHaveBeenCalled();
});

test('a changed photo also reported for something else keeps that report for the admin', async () => {
  found(photo({ reportedAt: AT, reports: [report('label-crop'), report('not-this-wine')] }));
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'keep' })).toMatchObject({ ok: true, reportAnswered: false });
  expect(dismissImageReport).not.toHaveBeenCalled();
});

test('a photo not published, or already checked, is refused before anything is written', async () => {
  for (const [doc, code] of [
    [null, 'not_found'],
    [photo({ visibility: 'private' }), 'not_found'],
    [photo({ status: 'processed' }), 'not_found'],
    [photo({ kind: 'label-scan' }), 'not_found'],
    [photo({ labelChange: null }), 'conflict'],
  ]) {
    found(doc);
    expect(await checkPhotoLabel(CTX, IMG, { decision: 'keep' })).toMatchObject({ ok: false, code });
  }
  expect(await checkPhotoLabel(CTX, 'nope', { decision: 'keep' })).toMatchObject({ ok: false, code: 'invalid_input' });
  expect(BottleImage.updateOne).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('a crop that cannot be cut, or a photo that changed meanwhile, stays on the list', async () => {
  found(photo({ reportedAt: AT, reports: [report('label-crop')] }));
  restoreLabel.mockRejectedValueOnce(new Error('ENOENT: /app/uploads/processed/p.webp'));
  const r = await checkPhotoLabel(CTX, IMG, { decision: 'put_back' });
  expect(r).toMatchObject({ ok: false, code: 'conflict' });
  expect(r.message).not.toMatch(/uploads/);
  expect(logger.warn).toHaveBeenCalled();
  restoreLabel.mockResolvedValueOnce(null);
  expect(await checkPhotoLabel(CTX, IMG, { decision: 'put_back' })).toMatchObject({ ok: false, code: 'conflict' });
  expect(dismissImageReport).not.toHaveBeenCalled();
});
