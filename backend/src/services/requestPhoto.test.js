/**
 * services/requestPhoto — a label photo travelling with a wine request.
 *
 * WHY THIS TEST EXISTS:
 * A photo straight from a phone carries camera data, GPS included. An install
 * strips it before sending, and cellarion.app strips it again on arrival,
 * because an app on the Registry API may not have. What arrives must come out
 * as pixels only, and what cannot be read must be refused, never stored as sent.
 */
const sharp = require('sharp');
const { inboundRequestImage, outgoingRequestImage, INLINE_REQUEST_IMAGE_MAX } = require('./requestPhoto');

const decode = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
async function photo({ format = 'jpeg', width = 40, height = 30 } = {}) {
  const img = sharp({ create: { width, height, channels: 3, background: '#7a1f2b' } })[format]();
  const buf = await img.withExif({ IFD0: { Make: 'PhoneMaker', Copyright: 'camera-owner' } }).toBuffer();
  return `data:image/${format};base64,${buf.toString('base64')}`;
}

describe('inboundRequestImage', () => {
  test('an inline photo comes out as WebP without its camera data', async () => {
    const r = await inboundRequestImage(await photo());
    expect(r.ok).toBe(true);
    expect(r.image.startsWith('data:image/webp;base64,')).toBe(true);
    const meta = await sharp(decode(r.image)).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();
  });

  test('a large photo is brought down to 1200 px on its long side', async () => {
    const r = await inboundRequestImage(await photo({ format: 'png', width: 1600, height: 400 }));
    const meta = await sharp(decode(r.image)).metadata();
    expect(meta.width).toBe(1200);
  });

  test('what is not an inline image passes unchanged, for the intake to validate', async () => {
    for (const v of ['https://shop.example/label.jpg', '/api/uploads/x.webp', '', null, undefined]) {
      expect(await inboundRequestImage(v)).toEqual({ ok: true, image: v });
    }
  });

  test('an inline image that cannot be read, or is over the cap, is refused', async () => {
    expect(await inboundRequestImage('data:image/jpeg;base64,bm90LWFuLWltYWdl')).toEqual({ ok: false });
    expect(await inboundRequestImage(`data:image/png;base64,${'A'.repeat(INLINE_REQUEST_IMAGE_MAX)}`)).toEqual({ ok: false });
  });
});

describe('outgoingRequestImage (the install side, moved here unchanged)', () => {
  test('a link as it is, an inline photo re-encoded, anything else nothing', async () => {
    expect(await outgoingRequestImage('https://shop.example/label.jpg')).toBe('https://shop.example/label.jpg');
    expect((await outgoingRequestImage(await photo())).startsWith('data:image/webp;base64,')).toBe(true);
    expect(await outgoingRequestImage('not a photo')).toBeNull();
  });
});
