/**
 * utils/imageFormat — the format of an image is read from its first bytes,
 * and the name is the decoder sharp itself would start for those bytes.
 * Real sharp, generated images.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { imageFormatOf, acceptedImageFormat, acceptedFileFormat, PHOTO_FORMATS } = require('./imageFormat');

jest.setTimeout(30000);

const canvas = () => sharp({ create: { width: 8, height: 6, channels: 3, background: '#7a1f2b' } });
const SAMPLES = {
  jpeg: () => canvas().jpeg().toBuffer(),
  png: () => canvas().png().toBuffer(),
  webp: () => canvas().webp().toBuffer(),
  gif: () => canvas().gif().toBuffer(),
  tiff: () => canvas().tiff().toBuffer(),
  heif: () => canvas().avif().toBuffer(),
};
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="100%" height="100%"/></svg>';
// The first bytes of an ISO media file: the box length, 'ftyp', the brand.
const isoStart = (brand, boxLength = 24) => {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(boxLength, 0);
  head.write(`ftyp${brand}`, 4, 'latin1');
  return head;
};

describe('imageFormatOf', () => {
  test.each(Object.keys(SAMPLES))('names a %s by its first bytes, as sharp reads it', async (format) => {
    const bytes = await SAMPLES[format]();
    expect(imageFormatOf(bytes)).toBe(format);
    expect((await sharp(bytes).metadata()).format).toBe(format);
  });

  test('names nothing for text, another container, short input or what is not a Buffer', () => {
    expect(imageFormatOf(Buffer.from(SVG))).toBeNull();
    expect(imageFormatOf(Buffer.from('not an image at all'))).toBeNull();
    expect(imageFormatOf(Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj'))).toBeNull();
    expect(imageFormatOf(Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt ', 'latin1'))).toBeNull();
    expect(imageFormatOf(Buffer.alloc(4))).toBeNull();
    expect(imageFormatOf(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
    expect(imageFormatOf(null)).toBeNull();
    expect(imageFormatOf('\xff\xd8\xff a string is not bytes')).toBeNull();
  });

  test('a PNG is its whole eight-byte signature, a JPEG its three-byte start', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
    expect(imageFormatOf(png)).toBe('png');
    const halfSignature = Buffer.from(png);
    halfSignature.write('ftyp', 4, 'latin1');
    expect(imageFormatOf(halfSignature)).toBeNull();
    expect(imageFormatOf(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]))).toBe('jpeg');
    expect(imageFormatOf(Buffer.concat([Buffer.from([0xff, 0xd8, 0x00, 0x00]), Buffer.alloc(12)]))).toBeNull();
  });

  test('a HEIF picture is a short file-type box with a picture brand', () => {
    for (const brand of ['heic', 'heix', 'mif1', 'msf1', 'avif']) expect(imageFormatOf(isoStart(brand))).toBe('heif');
    // A video or audio file opens the same way with another brand.
    for (const brand of ['isom', 'mp42', 'qt  ', 'M4A ']) expect(imageFormatOf(isoStart(brand))).toBeNull();
    // The box sizes sharp's own HEIF loader does not answer to.
    expect(imageFormatOf(isoStart('heic', 4096))).toBeNull();
    expect(imageFormatOf(isoStart('heic', 22))).toBeNull();
  });

  test('bytes that open as one format are never named as another', () => {
    const gifWithBrand = isoStart('heic');
    gifWithBrand.write('GIF8', 0, 'latin1');
    expect(imageFormatOf(gifWithBrand)).toBe('gif');
    const jpegWithBrand = isoStart('avif');
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(jpegWithBrand);
    expect(imageFormatOf(jpegWithBrand)).toBe('jpeg');
    const tiffWithBrand = isoStart('heic');
    Buffer.from([0x49, 0x49, 0x2a, 0x00]).copy(tiffWithBrand);
    expect(imageFormatOf(tiffWithBrand)).toBe('tiff');
  });
});

describe('acceptedImageFormat', () => {
  test('by default a photo is a JPEG, PNG or WebP and nothing else', async () => {
    expect(PHOTO_FORMATS).toEqual(['jpeg', 'png', 'webp']);
    for (const format of PHOTO_FORMATS) expect(acceptedImageFormat(await SAMPLES[format]())).toBe(format);
    for (const format of ['gif', 'tiff', 'heif']) expect(acceptedImageFormat(await SAMPLES[format]())).toBeNull();
    expect(acceptedImageFormat(Buffer.from(SVG))).toBeNull();
    expect(acceptedImageFormat(null)).toBeNull();
  });

  test('a path that takes more names it', async () => {
    const heif = await SAMPLES.heif();
    expect(acceptedImageFormat(heif, ['jpeg', 'heif'])).toBe('heif');
    expect(acceptedImageFormat(await SAMPLES.gif(), ['jpeg', 'heif'])).toBeNull();
  });
});

describe('acceptedFileFormat', () => {
  let dir;
  const stored = async (name, bytes) => {
    const file = path.join(dir, name);
    await fs.promises.writeFile(file, bytes);
    return file;
  };

  beforeAll(async () => {
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'image-format-'));
  });
  afterAll(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true });
  });

  test('reads the format of a stored file from its first bytes, whatever its name says', async () => {
    expect(await acceptedFileFormat(await stored('a.png', await SAMPLES.jpeg()))).toBe('jpeg');
    expect(await acceptedFileFormat(await stored('b.jpg', await SAMPLES.webp()))).toBe('webp');
    const tiffNamedJpg = await stored('c.jpg', await SAMPLES.tiff());
    expect(await acceptedFileFormat(tiffNamedJpg)).toBeNull();
    expect(await acceptedFileFormat(tiffNamedJpg, ['tiff'])).toBe('tiff');
    expect(await acceptedFileFormat(await stored('d.jpg', Buffer.from(SVG)))).toBeNull();
    expect(await acceptedFileFormat(await stored('e.jpg', Buffer.from([0xff, 0xd8, 0xff])))).toBeNull();
    expect(await acceptedFileFormat(await stored('f.jpg', Buffer.alloc(0)))).toBeNull();
  });

  test('a file that cannot be opened rejects', async () => {
    await expect(acceptedFileFormat(path.join(dir, 'gone.jpg'))).rejects.toThrow(/ENOENT/);
  });
});
