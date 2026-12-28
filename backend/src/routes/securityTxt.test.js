const mockFindOne = jest.fn();
jest.mock('../models/SiteConfig', () => ({ findOne: (...args) => ({ lean: () => mockFindOne(...args) }) }));

const fs = require('fs');
const path = require('path');
const express = require('express');

const app = express();
app.use('/.well-known/security.txt', require('./securityTxt'));
const { buildSecurityTxt } = require('../services/securityTxt');

let server;
beforeAll((done) => { server = app.listen(0, '127.0.0.1', done); });
afterAll((done) => { server.close(done); });
const ask = async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/.well-known/security.txt`);
  return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
};

const field = (text, name) => text.split('\n').filter((l) => l.startsWith(`${name}: `)).map((l) => l.slice(name.length + 2));

describe('GET /.well-known/security.txt', () => {
  const OLD_URL = process.env.FRONTEND_URL;
  beforeEach(() => { process.env.FRONTEND_URL = 'https://wine.example/'; mockFindOne.mockReset(); });
  afterAll(() => { if (OLD_URL === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = OLD_URL; });

  test('is plain text with the private report form first and the public contact address second', async () => {
    mockFindOne.mockResolvedValue({ value: 'post@wine.example' });
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.type).toMatch(/^text\/plain; charset=utf-8/);
    expect(mockFindOne).toHaveBeenCalledWith({ key: 'contactEmail' });
    expect(field(res.text, 'Contact')).toEqual([
      'https://github.com/jagduvi1/Cellarion/security/advisories/new', 'mailto:post@wine.example',
    ]);
    expect(field(res.text, 'Canonical')).toEqual(['https://wine.example/.well-known/security.txt']);
    expect(field(res.text, 'Expires')).toHaveLength(1);
  });

  test('still tells where to report when no address is set or the database does not answer', async () => {
    for (const answer of [() => Promise.resolve(null), () => Promise.reject(new Error('no database'))]) {
      mockFindOne.mockImplementation(answer);
      const res = await ask();
      expect(res.status).toBe(200);
      expect(field(res.text, 'Contact')).toEqual(['https://github.com/jagduvi1/Cellarion/security/advisories/new']);
    }
  });
});

describe('buildSecurityTxt', () => {
  test('expires in the future and in less than a year, whatever the day', () => {
    for (const day of ['2026-12-28T06:00:00Z', '2027-02-28T23:59:59Z', '2028-02-29T00:00:00Z']) {
      const now = new Date(day);
      const days = (new Date(field(buildSecurityTxt({ now }), 'Expires')[0]) - now) / 86400000;
      expect(days).toBeGreaterThan(178);
      expect(days).toBeLessThan(365);
    }
  });

  test('an address that would add a line of its own is left out', () => {
    for (const contactEmail of ['a@b.example\nContact: https://evil.example', 'not an address', '', {}, 7]) {
      expect(field(buildSecurityTxt({ contactEmail }), 'Contact')).toHaveLength(1);
    }
  });
});

test('nginx sends the path to the backend and app.js mounts it before the discovery router', () => {
  const root = path.join(__dirname, '../../..');
  const nginx = fs.readFileSync(path.join(root, 'frontend/nginx.conf'), 'utf8');
  const pattern = nginx.match(/location ~ "(\^\/\\\.well-known\/[^"]*)"/)[1];
  expect('/.well-known/security.txt').toMatch(new RegExp(pattern));
  expect('/.well-known/openid-configuration').toMatch(new RegExp(pattern));
  expect('/.well-known/assetlinks.json').not.toMatch(new RegExp(pattern));
  const appJs = fs.readFileSync(path.join(root, 'backend/src/app.js'), 'utf8');
  const mount = appJs.indexOf("app.use('/.well-known/security.txt'");
  expect(mount).toBeGreaterThan(0);
  expect(mount).toBeLessThan(appJs.indexOf("app.use('/.well-known', "));
});
