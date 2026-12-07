/**
 * How mail leaves Cellarion: SMTP when SMTP_HOST and MAIL_FROM are set,
 * otherwise Mailgun's API, otherwise nothing. The settings are read when the
 * module loads, so each case loads it fresh under its own environment.
 */
const mockSendMail = jest.fn(async () => ({ messageId: 'm-1' }));
const mockVerify = jest.fn(async () => true);
const mockCreateTransport = jest.fn(() => ({ sendMail: (...args) => mockSendMail(...args), verify: (...args) => mockVerify(...args) }));
jest.mock('nodemailer', () => ({ createTransport: (...args) => mockCreateTransport(...args) }));

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const mockWarn = jest.fn();
jest.mock('./audit', () => ({ logger: { warn: (...args) => mockWarn(...args) } }));
jest.mock('../utils/unsubscribe', () => ({
  createUnsubscribeToken: (id) => `tok-${id}`,
  createScopedUnsubscribeToken: (id, scope) => `stok-${scope}-${id}`,
}));

const KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_REQUIRE_TLS', 'SMTP_TLS_VERIFY', 'SMTP_USER', 'SMTP_PASS', 'SMTP_PASS_EXPIRES', 'MAIL_FROM',
  'MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'MAILGUN_FROM', 'MAILGUN_API_URL', 'SUPPORT_REPLY_TO', 'FRONTEND_URL'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterAll(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

const SMTP = { SMTP_HOST: 'smtp.example.org', SMTP_USER: 'project-user', SMTP_PASS: 'smtp-secret', MAIL_FROM: 'Cellarion <no-reply@example.org>' };
const MAILGUN = { MAILGUN_API_KEY: 'key-test', MAILGUN_DOMAIN: 'mg.example.org' };
const LETTER = { to: ['anna@example.com'], subject: 'Hello', text: 'Hi Anna', html: '<p>Hi Anna</p>' };

/** Load `modulePath` with exactly `env` set among the mail settings. */
function load(env, modulePath = './mailTransport') {
  for (const k of KEYS) {
    if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  }
  jest.clearAllMocks();
  let mod;
  jest.isolateModules(() => { mod = require(modulePath); });
  return mod;
}

test('SMTP_HOST with a sender address sends over SMTP, port 587, STARTTLS required', async () => {
  const mail = load(SMTP);
  expect(mail.MAIL_PROVIDER).toBe('smtp');
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({
    host: 'smtp.example.org', port: 587, secure: false, requireTLS: true, auth: { user: 'project-user', pass: 'smtp-secret' },
  }));
  await mail.deliver({ ...LETTER, replyTo: 'help@example.org' });
  expect(mockSendMail).toHaveBeenCalledWith({ from: 'Cellarion <no-reply@example.org>', ...LETTER, replyTo: 'help@example.org' });
  expect(mockCreate).not.toHaveBeenCalled();
});

test('port 465 connects with TLS from the start', () => {
  load({ ...SMTP, SMTP_PORT: '465' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 465, secure: true, requireTLS: false }));
});

test('SMTP_REQUIRE_TLS=false allows a relay on the own network, without a login', () => {
  load({ SMTP_HOST: 'relay.lan', SMTP_PORT: '25', SMTP_REQUIRE_TLS: 'false', MAIL_FROM: 'cellar@lan' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'relay.lan', port: 25, secure: false, requireTLS: false, auth: undefined }));
});

test('SMTP_HOST without a sender address keeps Mailgun and warns, so verification never turns off', () => {
  const mail = load({ SMTP_HOST: 'smtp.example.org', ...MAILGUN });
  expect(mail.MAIL_PROVIDER).toBe('mailgun');
  expect(mail.MAIL_CONFIGURED).toBe(true);
  expect(mockCreateTransport).not.toHaveBeenCalled();
  expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ fallback: 'mailgun' }), expect.stringContaining('MAIL_FROM'));
});

test('SMTP wins over Mailgun when both are set up', () => {
  expect(load({ ...SMTP, ...MAILGUN }).MAIL_PROVIDER).toBe('smtp');
});

test('Mailgun keeps its payload: Reply-To as h:Reply-To, and only when given', async () => {
  const mail = load(MAILGUN);
  await mail.deliver(LETTER);
  expect(mockCreate).toHaveBeenLastCalledWith('mg.example.org', { from: 'Cellarion <no-reply@mg.example.org>', ...LETTER });
  expect(Object.keys(mockCreate.mock.calls[0][1])).not.toContain('h:Reply-To');
  await mail.deliver({ ...LETTER, replyTo: 'help@example.org' });
  expect(mockCreate).toHaveBeenLastCalledWith('mg.example.org', expect.objectContaining({ 'h:Reply-To': 'help@example.org' }));
});

test('MAIL_FROM wins over MAILGUN_FROM', () => {
  expect(load({ ...MAILGUN, MAILGUN_FROM: 'Old <old@example.org>', MAIL_FROM: 'New <new@example.org>' }).DEFAULT_FROM).toBe('New <new@example.org>');
});

test('with nothing set up there is no provider, and delivering refuses', async () => {
  const mail = load({});
  expect(mail.MAIL_CONFIGURED).toBe(false);
  await expect(mail.deliver(LETTER)).rejects.toThrow('No mail provider is configured');
});

test('the services status names provider, server and sender, never a login or password', () => {
  const status = load(SMTP).describeMail();
  expect(status).toEqual({ configured: true, provider: 'smtp', server: 'smtp.example.org:587', from: 'Cellarion <no-reply@example.org>', passExpiry: null });
  expect(JSON.stringify(status)).not.toMatch(/smtp-secret|project-user/);
});

test('a line break in a subject cannot add a header such as Bcc', async () => {
  const realNodemailer = jest.requireActual('nodemailer');
  const mail = load(SMTP);
  mockCreateTransport.mockClear();
  // Same settings, but rendered to a buffer instead of a server.
  let rendering;
  jest.isolateModules(() => {
    mockCreateTransport.mockImplementationOnce(() => realNodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }));
    rendering = require('./mailTransport');
  });
  expect(mail.MAIL_PROVIDER).toBe('smtp');
  const info = await rendering.deliver({ to: ['anna@example.com'], subject: 'Hi\r\nBcc: someone@example.net', text: 'x' });
  const raw = info.message.toString();
  expect(raw).not.toMatch(/^bcc:/im);
  expect(raw).toMatch(/^Subject: .*Bcc: someone@example\.net/m);
});

test('a support answer sent over SMTP keeps its Reply-To and recipient', async () => {
  const mail = load({ ...SMTP, SUPPORT_REPLY_TO: 'help@example.org' }, './mailgun');
  expect(mail.EMAIL_VERIFICATION_ENABLED).toBe(true);
  await mail.sendSupportReplyEmail('anna@example.com', 'Anna', 'u1', 'Question', 'Answer');
  expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({
    from: 'Cellarion <no-reply@example.org>', to: ['anna@example.com'], replyTo: 'help@example.org',
  }));
});

test('MAILGUN_FROM never switches SMTP on: a Mailgun install that adds only SMTP_HOST keeps Mailgun', () => {
  const mail = load({ SMTP_HOST: 'smtp.example.org', ...MAILGUN, MAILGUN_FROM: 'Cellarion <no-reply@mg.example.org>' });
  expect(mail.MAIL_PROVIDER).toBe('mailgun');
  expect(mockCreateTransport).not.toHaveBeenCalled();
  expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ fallback: 'mailgun' }), expect.stringContaining('MAIL_FROM'));
});

test.each([['TRUE', true], ['1', true], ['yes', true], ['False', false], ['0', false]])(
  'SMTP_SECURE=%s is read as %s, whatever its case',
  (value, secure) => {
    load({ ...SMTP, SMTP_SECURE: value });
    expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ secure }));
  },
);

test('a comment kept as the value of SMTP_SECURE warns and keeps the default instead of turning TLS off', () => {
  load({ ...SMTP, SMTP_PORT: '465', SMTP_SECURE: '# true/false; unset = true on port 465 only' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 465, secure: true }));
  expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ setting: 'SMTP_SECURE' }), expect.any(String));
});

test('port 2465 connects with TLS from the start, like 465', () => {
  load({ ...SMTP, SMTP_PORT: '2465' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 2465, secure: true, requireTLS: false }));
});

test('SMTP_REQUIRE_TLS is read whatever its case', () => {
  load({ ...SMTP, SMTP_PORT: '25', SMTP_REQUIRE_TLS: 'FALSE' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ requireTLS: false }));
});

test('the certificate is checked unless SMTP_TLS_VERIFY=false, which warns', () => {
  load(SMTP);
  expect(mockCreateTransport.mock.calls[0][0].tls).toBeUndefined();
  load({ ...SMTP, SMTP_TLS_VERIFY: 'false' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ tls: { rejectUnauthorized: false } }));
  expect(mockWarn).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.example.org' }), expect.stringContaining('SMTP_TLS_VERIFY'));
});

test('the SMTP greeting names the site host, not the container address', () => {
  load({ ...SMTP, FRONTEND_URL: 'https://wine.example.org/' });
  expect(mockCreateTransport).toHaveBeenCalledWith(expect.objectContaining({ name: 'wine.example.org' }));
});

test('SMTP gives up before the callers\' 10 second limit', () => {
  load(SMTP);
  const o = mockCreateTransport.mock.calls[0][0];
  expect(o.connectionTimeout + o.greetingTimeout).toBeLessThanOrEqual(10000);
  expect(o.socketTimeout).toBeLessThan(10000);
});

describe('verifyMail: the SuperAdmin login check', () => {
  test('reports a working login', async () => {
    await expect(load(SMTP).verifyMail()).resolves.toEqual({ ok: true });
  });

  test('reports a refused login without the password', async () => {
    const mail = load(SMTP);
    mockVerify.mockRejectedValueOnce(new Error('Invalid login: 535 Authentication failed for smtp-secret'));
    const r = await mail.verifyMail();
    expect(r.ok).toBe(false);
    expect(r.error).toContain('535');
    expect(r.error).not.toContain('smtp-secret');
  });

  test('gives up after 5 seconds', async () => {
    jest.useFakeTimers();
    try {
      const mail = load(SMTP);
      mockVerify.mockImplementationOnce(() => new Promise(() => {}));
      const pending = mail.verifyMail();
      jest.advanceTimersByTime(5000);
      await expect(pending).resolves.toEqual({ ok: false, error: 'timed out' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('has nothing to check for Mailgun or no mail', async () => {
    await expect(load(MAILGUN).verifyMail()).resolves.toBeNull();
    await expect(load({}).verifyMail()).resolves.toBeNull();
  });
});

describe('smtpPassExpiry: the day the SMTP password stops working', () => {
  const NOON = new Date('2027-10-02T12:00:00Z');

  test('counts whole days from today (UTC), 0 on the day and below 0 after it', () => {
    const mail = load({ ...SMTP, SMTP_PASS_EXPIRES: '2027-11-01' });
    expect(mail.smtpPassExpiry(NOON)).toEqual({ date: '2027-11-01', daysLeft: 30 });
    expect(mail.smtpPassExpiry(new Date('2027-10-31T23:59:00Z'))).toEqual({ date: '2027-11-01', daysLeft: 1 });
    expect(mail.smtpPassExpiry(new Date('2027-11-01T00:00:00Z'))).toEqual({ date: '2027-11-01', daysLeft: 0 });
    expect(mail.smtpPassExpiry(new Date('2027-11-03T08:00:00Z'))).toEqual({ date: '2027-11-01', daysLeft: -2 });
  });

  test('the services status carries it, never the password', () => {
    const status = load({ ...SMTP, SMTP_PASS_EXPIRES: ' 2027-11-01 ' }).describeMail();
    expect(status.passExpiry).toEqual({ date: '2027-11-01', daysLeft: expect.any(Number) });
    expect(JSON.stringify(status)).not.toMatch(/smtp-secret|project-user/);
  });

  test.each(['2027-02-30', '01/11/2027', '2027-11-1', 'next year', '2027-11-01T00:00:00Z'])(
    'a value that is not a calendar day (%s) warns and shows as invalid, never as a date',
    (value) => {
      const mail = load({ ...SMTP, SMTP_PASS_EXPIRES: value });
      expect(mail.smtpPassExpiry(NOON)).toEqual({ invalid: true });
      expect(mockWarn).toHaveBeenCalledWith({ setting: 'SMTP_PASS_EXPIRES' }, expect.stringContaining('SMTP_PASS_EXPIRES'));
    },
  );

  test('nothing when it is not set, or when mail does not go over SMTP', () => {
    expect(load(SMTP).smtpPassExpiry(NOON)).toBeNull();
    expect(load({ ...MAILGUN, SMTP_PASS_EXPIRES: '2027-11-01' }).smtpPassExpiry(NOON)).toBeNull();
    expect(load({ SMTP_PASS_EXPIRES: '2027-11-01' }).smtpPassExpiry(NOON)).toBeNull();
  });
});
