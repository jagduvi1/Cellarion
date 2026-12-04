/**
 * services/requestPhoto — a label photo travelling with a wine request.
 *
 * WHY THIS TEST EXISTS:
 * A photo straight from a phone carries camera data, GPS included. An install
 * strips it before sending, and cellarion.app strips it again on arrival,
 * because an app on the Registry API may not have. What arrives must come out
 * as pixels only, and what cannot be read must be refused, never stored as sent.
 * A photo from outside is also checked by its first bytes before any decoder
 * runs, so only the JPEG, PNG and WebP decoders ever see bytes from a key.
 */
const sharp = require('sharp');
const {
  checkInboundImage, cleanInboundImage, encodeRequestImage, outgoingRequestImage, sniffImageFormat,
  INLINE_REQUEST_IMAGE_MAX, INBOUND_MAX_PIXELS,
} = require('./requestPhoto');

const decode = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
async function photo({ format = 'jpeg', width = 40, height = 30 } = {}) {
  const img = sharp({ create: { width, height, channels: 3, background: '#7a1f2b' } })[format]();
  const buf = await img.withExif({ IFD0: { Make: 'PhoneMaker', Copyright: 'camera-owner' } }).toBuffer();
  return `data:image/${format};base64,${buf.toString('base64')}`;
}
const inline = (bytes, type = 'png') => `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="7900" height="7900"><rect width="100%" height="100%"/></svg>';

describe('checkInboundImage: the cheap check before the quota', () => {
  test('an inline JPEG, PNG or WebP passes, marked for the re-encode', async () => {
    for (const format of ['jpeg', 'png', 'webp']) {
      const p = await photo({ format });
      expect(checkInboundImage(p)).toEqual({ ok: true, image: p, inline: true });
    }
  });

  test('what is not an inline image passes trimmed, for the intake to validate', () => {
    expect(checkInboundImage('https://shop.example/label.jpg')).toEqual({ ok: true, image: 'https://shop.example/label.jpg', inline: false });
    expect(checkInboundImage('  /api/uploads/x.webp ')).toEqual({ ok: true, image: '/api/uploads/x.webp', inline: false });
    for (const v of ['', null, undefined]) expect(checkInboundImage(v)).toEqual({ ok: true, image: v, inline: false });
  });

  test('a space in front cannot carry an inline photo past the re-encode', async () => {
    const p = await photo();
    expect(checkInboundImage(`  ${p}\n`)).toEqual({ ok: true, image: p, inline: true });
  });

  test('a value that is not text is refused, so a list cannot be stored as its text', async () => {
    const p = await photo();
    for (const v of [[p], { url: p }, 42, true]) expect(checkInboundImage(v)).toEqual({ ok: false });
  });

  test('bytes that are not a JPEG, PNG or WebP are refused, whatever type is declared', () => {
    expect(checkInboundImage(inline(SVG, 'png'))).toEqual({ ok: false });
    expect(checkInboundImage(inline(SVG, 'svg+xml'))).toEqual({ ok: false });
    expect(checkInboundImage(inline('GIF89a\x01\x00\x01\x00\x00\x00\x00', 'gif'))).toEqual({ ok: false });
    expect(checkInboundImage('data:image/jpeg;base64,bm90LWFuLWltYWdl')).toEqual({ ok: false });
  });

  test('an inline image over the cap is refused', () => {
    expect(checkInboundImage(`data:image/png;base64,${'A'.repeat(INLINE_REQUEST_IMAGE_MAX)}`)).toEqual({ ok: false });
  });
});

describe('cleanInboundImage: the re-encode after the quota', () => {
  test('an inline photo comes out as WebP without its camera data', async () => {
    const out = await cleanInboundImage(await photo());
    expect(out.startsWith('data:image/webp;base64,')).toBe(true);
    const meta = await sharp(decode(out)).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();
  });

  test('a large photo is brought down to 1200 px on its long side', async () => {
    const out = await cleanInboundImage(await photo({ format: 'png', width: 1600, height: 400 }));
    expect((await sharp(decode(out)).metadata()).width).toBe(1200);
  });

  test('a small file that decodes to more pixels than a label photo needs is refused', async () => {
    const side = Math.ceil(Math.sqrt(INBOUND_MAX_PIXELS)) + 64;
    const flat = await photo({ format: 'png', width: side, height: side });
    expect(flat.length).toBeLessThan(INLINE_REQUEST_IMAGE_MAX);
    expect(await cleanInboundImage(flat)).toBeNull();
    // An install's own wine picture keeps the upload ceiling.
    expect(await encodeRequestImage(decode(flat))).toMatch(/^data:image\/webp;base64,/);
  });

  test('a JPEG start with nothing readable behind it is refused', async () => {
    expect(await cleanInboundImage(inline([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from('not really a jpeg')], 'jpeg'))).toBeNull();
  });
});

describe('sniffImageFormat', () => {
  test('names the three formats by their first bytes, and nothing else', async () => {
    for (const format of ['jpeg', 'png', 'webp']) expect(sniffImageFormat(decode(await photo({ format })))).toBe(format);
    expect(sniffImageFormat(Buffer.from(SVG))).toBeNull();
    expect(sniffImageFormat(Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt '))).toBeNull();
    expect(sniffImageFormat(Buffer.alloc(4))).toBeNull();
    expect(sniffImageFormat(null)).toBeNull();
  });
});

describe('outgoingRequestImage (the install side)', () => {
  test('a link as it is, an inline photo re-encoded, anything else nothing', async () => {
    expect(await outgoingRequestImage('https://shop.example/label.jpg')).toBe('https://shop.example/label.jpg');
    expect((await outgoingRequestImage(await photo())).startsWith('data:image/webp;base64,')).toBe(true);
    expect(await outgoingRequestImage('not a photo')).toBeNull();
  });
});
