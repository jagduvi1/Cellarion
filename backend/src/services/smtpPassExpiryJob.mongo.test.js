/**
 * services/smtpPassExpiryJob: the warning before the SMTP password expires,
 * with its step bookkeeping on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * When the password lapses every email stops, sign-up confirmation included.
 * The warning must arrive at each step (30, 14, 7, 3, 1 day before, and on the
 * day) exactly once: not again after a restart, not twice from two processes,
 * again from the start for a new key's date, and again the next day when the
 * send failed. That is one conditional update on SiteConfig, which mocked
 * models cannot show.
 *
 * The step choice (dueStep) runs without a database. The rest needs
 * CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_smtp_expiry`, dropped before and after. Skipped without it.
 */
const mongoose = require('mongoose');

const mockExpiry = jest.fn();
jest.mock('./mailTransport', () => ({
  smtpPassExpiry: (...args) => mockExpiry(...args),
  describeMail: () => ({ server: 'smtp.example.org:587' }),
}));
const mockSend = jest.fn(async () => ({}));
jest.mock('./mailgun', () => ({ sendSmtpPassExpiryEmail: (...args) => mockSend(...args) }));
const mockWarn = jest.fn();
jest.mock('./audit', () => ({ logger: { warn: (...args) => mockWarn(...args) } }));

const SiteConfig = require('../models/SiteConfig');
const { runSmtpPassExpiryCheck, dueStep } = require('./smtpPassExpiryJob');

describe('dueStep: which warning is due', () => {
  test.each([
    [45, null], [31, null], [30, 30], [29, 30], [15, 30], [14, 14], [8, 14],
    [7, 7], [4, 7], [3, 3], [2, 3], [1, 1], [0, 0], [-5, 0],
  ])('%i days left → step %p', (daysLeft, step) => {
    expect(dueStep(daysLeft)).toBe(step);
  });
});

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_smtp_expiry'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/smtpPassExpiryJob.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
// The database can take longer than Jest's five seconds on a busy machine.
jest.setTimeout(60000);

describeWithMongo('runSmtpPassExpiryCheck (real MongoDB)', () => {
  const at = (date, daysLeft) => mockExpiry.mockReturnValue({ date, daysLeft });
  const state = async () => (await SiteConfig.findOne({ key: 'smtpPassExpiryAlert' }).lean())?.value;

  beforeAll(async () => {
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    await SiteConfig.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await SiteConfig.deleteMany({});
    await SiteConfig.create({ key: 'contactEmail', value: 'ops@example.com' });
    mockExpiry.mockReset();
    mockSend.mockReset().mockResolvedValue({});
    mockWarn.mockReset();
  });

  test('nothing before 30 days, nothing without a date or with one that is not a date', async () => {
    at('2027-11-01', 31);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0 });
    mockExpiry.mockReturnValue(null);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0, reason: 'no_expiry' });
    mockExpiry.mockReturnValue({ invalid: true });
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0, reason: 'invalid_date' });
    expect(mockSend).not.toHaveBeenCalled();
    expect(await state()).toBeUndefined();
  });

  test('each step is sent once, to the contact address, and a restart sends nothing again', async () => {
    at('2027-11-01', 30);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 30, daysLeft: 30 });
    expect(mockSend).toHaveBeenCalledWith('ops@example.com', { expires: '2027-11-01', daysLeft: 30, server: 'smtp.example.org:587' });

    // The next days up to the 14-day step: nothing new (a restart reads the same row).
    for (const daysLeft of [30, 29, 15]) {
      at('2027-11-01', daysLeft);
      await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0 });
    }
    at('2027-11-01', 14);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 14, daysLeft: 14 });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(await state()).toEqual({ expires: '2027-11-01', step: 14 });
    // The log says it every day inside the window.
    expect(mockWarn).toHaveBeenCalledWith({ expires: '2027-11-01', daysLeft: 15 }, expect.stringContaining('SMTP_PASS'));
  });

  test('missed days give one email for the nearest step, not one per step skipped', async () => {
    at('2027-11-01', 30);
    await runSmtpPassExpiryCheck();
    at('2027-11-01', 5);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 7, daysLeft: 5 });
    at('2027-11-01', 4);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0 });
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  test('a new key with a new date starts the steps over', async () => {
    at('2027-11-01', 3);
    await runSmtpPassExpiryCheck();
    expect(await state()).toEqual({ expires: '2027-11-01', step: 3 });
    at('2028-10-30', 30);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 30, daysLeft: 30 });
    expect(await state()).toEqual({ expires: '2028-10-30', step: 30 });
  });

  test('two processes at once: one email', async () => {
    at('2027-11-01', 7);
    const results = await Promise.all([runSmtpPassExpiryCheck(), runSmtpPassExpiryCheck(), runSmtpPassExpiryCheck()]);
    expect(results.filter((r) => r.sent === 1)).toHaveLength(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  test('a failed send gives the step back, so the next run tries again', async () => {
    at('2027-11-01', 30);
    await runSmtpPassExpiryCheck();
    at('2027-11-01', 14);
    mockSend.mockRejectedValueOnce(new Error('535 Authentication failed'));
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0, reason: 'send_failed' });
    expect(await state()).toEqual({ expires: '2027-11-01', step: 30 });
    expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ err: '535 Authentication failed' }), expect.stringContaining('not sent'));

    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 14, daysLeft: 14 });
  });

  test('a first send that fails leaves no step claimed either', async () => {
    at('2027-11-01', 30);
    mockSend.mockRejectedValueOnce(new Error('timed out'));
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0, reason: 'send_failed' });
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 30, daysLeft: 30 });
  });

  test('without a contact address: logged, nothing sent and no step used up', async () => {
    await SiteConfig.deleteOne({ key: 'contactEmail' });
    at('2027-11-01', 7);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0, reason: 'no_contact_email' });
    expect(mockWarn).toHaveBeenCalledWith({ expires: '2027-11-01', daysLeft: 7 }, expect.any(String));
    expect(mockSend).not.toHaveBeenCalled();
    expect(await state()).toBeUndefined();
  });

  test('past the day it still says so once, then waits for a new date', async () => {
    at('2027-11-01', -1);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 1, step: 0, daysLeft: -1 });
    at('2027-11-01', -2);
    await expect(runSmtpPassExpiryCheck()).resolves.toEqual({ sent: 0 });
  });
});
