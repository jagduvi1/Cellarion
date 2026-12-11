/**
 * /api/admin/settings/ticket-emails — the admin switch for the email the
 * contact address gets when a support ticket needs an answer
 * (services/supportTicketNotice).
 *
 * WHY THIS TEST EXISTS:
 * The switch decides whether the admin hears of a ticket at all, so the panel
 * must be able to say why nothing is sent (no mail server, no contact
 * address). Only a real true/false may change it, only admins may reach it,
 * and every change is audited.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../models/User', () => ({
  findById: jest.fn(),
  exists: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../models/SiteConfig', () => ({ findOne: jest.fn() }));
jest.mock('../../services/supportTicketNotice', () => ({
  getSettings: jest.fn(),
  setEnabled: jest.fn(),
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const SiteConfig = require('../../models/SiteConfig');
const { logAudit } = require('../../services/audit');
const { getSettings, setEnabled } = require('../../services/supportTicketNotice');
const router = require('./settings');

const ADMIN_ID = '64b000000000000000000001';
const token = (roles) => jwt.sign({ id: ADMIN_ID, roles }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/settings', router);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
beforeEach(() => { jest.clearAllMocks(); User.exists.mockResolvedValue(true); });

const contactEmailIs = (value) => SiteConfig.findOne.mockImplementation(() => ({
  lean: async () => (value ? { value } : null),
}));

const call = (method, body, roles = ['admin']) => fetch(`${baseUrl}/api/admin/settings/ticket-emails`, {
  method,
  headers: { Authorization: `Bearer ${token(roles)}`, 'Content-Type': 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

test('GET shows the switch, whether mail is set up and whether there is a contact address', async () => {
  getSettings.mockResolvedValue({ enabled: true });
  contactEmailIs('admin@example.com');

  const res = await call('GET');

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ enabled: true, mailConfigured: false, contactEmailSet: true });
  expect(SiteConfig.findOne).toHaveBeenCalledWith({ key: 'contactEmail' });
});

test('GET says so when no contact address is set, without showing an address', async () => {
  getSettings.mockResolvedValue({ enabled: true });
  contactEmailIs(null);

  expect(await (await call('GET')).json()).toEqual({ enabled: true, mailConfigured: false, contactEmailSet: false });
});

test('PATCH turns it off and audits the change', async () => {
  setEnabled.mockResolvedValue({ enabled: false });

  const res = await call('PATCH', { enabled: false });

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ enabled: false });
  expect(setEnabled).toHaveBeenCalledWith(false, ADMIN_ID);
  expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'admin.settings.ticket_emails.update', {}, { enabled: false });
});

test.each([[{}], [{ enabled: 'no' }], [{ enabled: 0 }]])('PATCH %j is refused and changes nothing', async (body) => {
  const res = await call('PATCH', body);
  expect(res.status).toBe(400);
  expect(setEnabled).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('a non-admin cannot read or change it', async () => {
  expect((await call('GET', undefined, ['user'])).status).toBe(403);
  expect((await call('PATCH', { enabled: false }, ['user'])).status).toBe(403);
  expect(setEnabled).not.toHaveBeenCalled();
});
