const { isReservedEmail } = require('./reservedEmail');

afterEach(() => { delete process.env.SIGNUP_RESERVED_DOMAINS; });

test('nothing is reserved until somebody says so', () => {
  expect(isReservedEmail('admin@example.com')).toBe(false);
  process.env.SIGNUP_RESERVED_DOMAINS = '';
  expect(isReservedEmail('admin@example.com')).toBe(false);
  process.env.SIGNUP_RESERVED_DOMAINS = ' , ';
  expect(isReservedEmail('admin@example.com')).toBe(false);
});

test.each([
  ['admin@example.com', true],
  [' Admin@EXAMPLE.com ', true],
  ['admin@mail.example.com', true],
  ['admin@example.com.', true],
  ['admin@example.org', true],
  ['"a@b"@example.com', true],
  ['admin@notexample.com', false],
  ['admin@example.com.evil.net', false],
  ['example.com@gmail.com', false],
])('%s: %s', (email, reserved) => {
  process.env.SIGNUP_RESERVED_DOMAINS = 'example.com, @Example.org';
  expect(isReservedEmail(email)).toBe(reserved);
});
