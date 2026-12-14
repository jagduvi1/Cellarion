// setPhotoSide — who may mark a photo as the front or the back label, the
// owner's mark standing, and the audit row (services/photoSideOps; REST
// PUT /api/images/:id/side and MCP set_photo_side both run it).
jest.mock('../models/BottleImage', () => ({ findById: jest.fn(), updateOne: jest.fn() }));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));

const BottleImage = require('../models/BottleImage');
const { logAudit } = require('./audit');
const { setPhotoSide } = require('./photoSideOps');

const ME = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const IMG = 'c'.repeat(24);
const req = () => ({ user: { id: ME, roles: ['user'] }, headers: {} });
const photo = (over = {}) => ({ _id: IMG, uploadedBy: ME, kind: 'bottle', status: 'approved', visibility: 'public', side: 'front', ...over });
const found = (doc) => BottleImage.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });

beforeEach(() => {
  jest.clearAllMocks();
  BottleImage.updateOne.mockResolvedValue({ matchedCount: 1 });
});

test('the uploader marks a photo as the back label: stored with the owner stamp, audited', async () => {
  found(photo());
  const r = await setPhotoSide({ req: req() }, IMG, 'back');
  expect(r).toEqual({ side: 'back', changed: true });
  expect(BottleImage.updateOne).toHaveBeenCalledWith({ _id: IMG }, { $set: { side: 'back', sideByOwner: true } });
  expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'image.side', { type: 'image', id: IMG }, { via: 'web', side: 'back', from: 'front' });
});

test('confirming the side a curator set still stamps it as the owner\'s, without an audit row', async () => {
  found(photo({ side: 'back' }));
  const r = await setPhotoSide({ req: req(), via: 'mcp' }, IMG, 'back');
  expect(r).toEqual({ side: 'back', changed: false });
  expect(BottleImage.updateOne).toHaveBeenCalledWith({ _id: IMG }, { $set: { side: 'back', sideByOwner: true } });
  expect(logAudit).not.toHaveBeenCalled();
});

test('the owner may change a photo that is the wine\'s registry picture: the mark only steers their own cards', async () => {
  found(photo({ assignedToWine: true }));
  expect(await setPhotoSide({ req: req() }, IMG, 'back')).toEqual({ side: 'back', changed: true });
});

test('someone else\'s published photo is a 403; their private photo, a label scan or a rejected photo a 404', async () => {
  found(photo({ uploadedBy: OTHER }));
  expect((await setPhotoSide({ req: req() }, IMG, 'back')).error).toMatchObject({ status: 403, body: { code: 'photo_side_not_yours' } });
  for (const over of [{ uploadedBy: OTHER, visibility: 'private' }, { kind: 'label-scan' }, { status: 'rejected' }]) {
    found(photo(over));
    expect((await setPhotoSide({ req: req() }, IMG, 'back')).error).toMatchObject({ status: 404, body: { code: 'image_not_found' } });
  }
  found(null);
  expect((await setPhotoSide({ req: req() }, IMG, 'back')).error.status).toBe(404);
  expect(BottleImage.updateOne).not.toHaveBeenCalled();
});

test('a side other than front or back is a 400 before any lookup', async () => {
  for (const side of [undefined, 'side', 'BACK', 1]) {
    expect((await setPhotoSide({ req: req() }, IMG, side)).error).toMatchObject({ status: 400, body: { code: 'photo_side_invalid' } });
  }
  expect(BottleImage.findById).not.toHaveBeenCalled();
});
