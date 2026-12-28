/**
 * The life of an email verification token on the account: it verifies once,
 * and after that it is only recognised as used.
 */
const User = require('./User');

const newMember = () => new User({ username: 'anna', email: 'anna@example.com', password: 'Correct-horse-9' });

test('a fresh token verifies, and is not reported as used', () => {
  const user = newMember();
  const token = user.setEmailVerificationToken();
  expect(user.validateEmailVerificationToken(token)).toBe(true);
  expect(user.emailVerificationTokenUsed()).toBe(false);
});

test('once used, the token is recognised by its hash but never verifies again', () => {
  const user = newMember();
  const token = user.setEmailVerificationToken();
  const hash = user.emailVerificationTokenHash;
  user.markEmailVerified();

  expect(user.emailVerified).toBe(true);
  expect(user.emailVerificationTokenHash).toBe(hash);
  expect(user.emailVerificationTokenUsed()).toBe(true);
  expect(user.validateEmailVerificationToken(token)).toBe(false);

  // Not even if the account were ever set back to unverified.
  user.emailVerified = false;
  expect(user.validateEmailVerificationToken(token)).toBe(false);
  expect(user.emailVerificationTokenUsed()).toBe(false);
});

test('an expired token that never verified is not reported as used', () => {
  const user = newMember();
  const token = user.setEmailVerificationToken();
  user.emailVerificationExpiresAt = new Date(Date.now() - 1000);
  expect(user.validateEmailVerificationToken(token)).toBe(false);
  expect(user.emailVerificationTokenUsed()).toBe(false);
});

test('the kept hash is not part of what the app is sent', () => {
  const user = newMember();
  user.setEmailVerificationToken();
  user.markEmailVerified();
  const json = user.toJSON();
  expect(json).not.toHaveProperty('emailVerificationTokenHash');
  expect(json).not.toHaveProperty('emailVerificationExpiresAt');
});
