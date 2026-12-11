// setPhotoLabel — who may change a photo's label crop, what it accepts, and
// the audit row (services/labelCropOps; REST PUT /api/images/:id/label and
// MCP set_photo_label both run it).
jest.mock('../models/BottleImage', () => ({ findById: jest.fn() }));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./labelCrop', () => ({
  ...jest.requireActual('./labelCrop'),
  detectLabel: jest.fn(),
  setManualLabel: jest.fn(),
}));

const BottleImage = require('../models/BottleImage');
const { logAudit, logger } = require('./audit');
const { detectLabel, setManualLabel } = require('./labelCrop');
const { setPhotoLabel } = require('./labelCropOps');

const ME = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const IMG = 'c'.repeat(24);
const req = (roles = ['user']) => ({ user: { id: ME, roles }, headers: {} });
const photo = (over = {}) => ({ _id: IMG, uploadedBy: ME, kind: 'bottle', status: 'processed', visibility: 'public', processedUrl: '/api/uploads/processed/p.webp', label: null, ...over });
const found = (doc) => BottleImage.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });
const BOX = { x: 0.1, y: 0.4, w: 0.8, h: 0.3 };

beforeEach(() => {
  jest.clearAllMocks();
  setManualLabel.mockImplementation(async (_img, box) => ({ box, url: box ? '/api/uploads/labels/n.webp' : null, source: 'manual', finder: null }));
  detectLabel.mockResolvedValue({ box: BOX, url: '/api/uploads/labels/a.webp', source: 'auto', finder: '1', confidence: 0.9 });
});

test('the uploader sets a box: stored as their crop, answered as box/url/source, audited', async () => {
  found(photo());
  const r = await setPhotoLabel({ req: req() }, IMG, { box: BOX });
  expect(setManualLabel).toHaveBeenCalledWith(expect.objectContaining({ _id: IMG }), BOX);
  expect(r).toEqual({ label: { box: BOX, url: '/api/uploads/labels/n.webp', source: 'manual' } });
  expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'image.label', { type: 'image', id: IMG },
    { via: 'web', source: 'manual', whole: false, byOwner: true });
});

test('box null shows the whole photo; auto lets the finder look again over a person\'s crop', async () => {
  found(photo());
  expect((await setPhotoLabel({ req: req() }, IMG, { box: null })).label).toEqual({ box: null, url: null, source: 'manual' });
  found(photo());
  expect((await setPhotoLabel({ req: req() }, IMG, { auto: true })).label.source).toBe('auto');
  expect(detectLabel).toHaveBeenCalledWith(IMG, { overManual: true });
});

test('a bad box, an empty body or both a box and auto is a 400 with its code, and nothing is written', async () => {
  found(photo());
  const bad = await setPhotoLabel({ req: req() }, IMG, { box: { x: 0.1, y: 0.1, w: 0.01, h: 0.5 } });
  expect(bad.error).toMatchObject({ status: 400, body: { code: 'label_crop_box_invalid' } });
  found(photo());
  expect((await setPhotoLabel({ req: req() }, IMG, {})).error.body.code).toBe('label_crop_body_invalid');
  found(photo());
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX, auto: true })).error.body.code).toBe('label_crop_body_invalid');
  expect(detectLabel).not.toHaveBeenCalled();
  expect(setManualLabel).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('someone else\'s published photo: seen but not theirs to change (403, report it); unpublished: not found', async () => {
  found(photo({ uploadedBy: OTHER, status: 'approved', visibility: 'public' }));
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX })).error.status).toBe(403);
  found(photo({ uploadedBy: OTHER, status: 'processed', visibility: 'public' }));
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX })).error.status).toBe(404);
  expect(setManualLabel).not.toHaveBeenCalled();
});

test('a curator (sommelier or admin) fixes the crop of anyone\'s published photo', async () => {
  for (const roles of [['user', 'somm'], ['admin']]) {
    found(photo({ uploadedBy: OTHER, status: 'approved' }));
    const r = await setPhotoLabel({ req: req(roles), via: 'mcp' }, IMG, { box: BOX });
    expect(r.label.source).toBe('manual');
  }
  expect(logAudit).toHaveBeenLastCalledWith(expect.anything(), 'image.label', expect.anything(), expect.objectContaining({ via: 'mcp', byOwner: false }));
});

test('a curator also fixes a photo in the photo queue: waiting for review, or reported', async () => {
  found(photo({ uploadedBy: OTHER, status: 'processed', visibility: 'private', bottle: 'd'.repeat(24) }));
  expect((await setPhotoLabel({ req: req(['somm']) }, IMG, { box: BOX })).label).toBeTruthy();
  found(photo({ uploadedBy: OTHER, status: 'approved', visibility: 'private', bottle: 'd'.repeat(24), reportedAt: new Date() }));
  expect((await setPhotoLabel({ req: req(['admin']) }, IMG, { box: BOX })).label).toBeTruthy();
});

test('a curator never reaches a member\'s private photo outside the queue: its crop would be public', async () => {
  found(photo({ uploadedBy: OTHER, status: 'approved', visibility: 'private', bottle: 'd'.repeat(24) }));
  const r = await setPhotoLabel({ req: req(['somm']) }, IMG, { box: { x: 0, y: 0, w: 1, h: 1 } });
  expect(r.error).toMatchObject({ status: 404, body: { code: 'image_not_found' } });
  expect(setManualLabel).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('the wine\'s registry picture: its uploader is told to report it, a curator may fix it', async () => {
  found(photo({ status: 'approved', assignedToWine: true }));
  const r = await setPhotoLabel({ req: req() }, IMG, { box: BOX });
  expect(r.error).toMatchObject({ status: 409, body: { code: 'label_crop_registry_photo' } });
  expect(setManualLabel).not.toHaveBeenCalled();
  found(photo({ uploadedBy: OTHER, status: 'approved', assignedToWine: true }));
  expect((await setPhotoLabel({ req: req(['somm']) }, IMG, { box: BOX })).label).toBeTruthy();
});

test('a crop that cannot be cut (the kept photo is gone) is a 409, logged, never a thrown path', async () => {
  found(photo());
  setManualLabel.mockRejectedValueOnce(new Error('ENOENT: /app/uploads/processed/p.webp'));
  const r = await setPhotoLabel({ req: req() }, IMG, { box: BOX });
  expect(r.error).toMatchObject({ status: 409, body: { code: 'label_crop_failed' } });
  expect(r.error.body.error).not.toMatch(/uploads/);
  expect(logger.warn).toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('the MCP caller\'s roles decide, not a req without a user', async () => {
  found(photo({ uploadedBy: OTHER, status: 'approved' }));
  const r = await setPhotoLabel({ req: { headers: {} }, user: { id: ME, roles: ['somm'] }, via: 'mcp' }, IMG, { box: BOX });
  expect(r.label).toBeTruthy();
});

test('a label scan is never cropped; a photo not processed yet, or changed meanwhile, is a 409', async () => {
  found(photo({ kind: 'label-scan' }));
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX })).error.status).toBe(404);
  found(photo({ processedUrl: null, status: 'uploaded' }));
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX })).error.status).toBe(409);
  found(photo());
  setManualLabel.mockResolvedValueOnce(null);
  expect((await setPhotoLabel({ req: req() }, IMG, { box: BOX })).error.status).toBe(409);
});
