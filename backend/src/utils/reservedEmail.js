/**
 * Email domains nobody can sign up with: the ones whoever runs this server
 * uses for themselves. An account needs no mailbox until it is verified, so
 * without this anybody could hold an account called admin@<the server's own
 * domain>, look like staff, and have the verification mails sent to it.
 *
 * SIGNUP_RESERVED_DOMAINS lists them, separated by commas. Empty by default and
 * never guessed from the server's address: at home, the family's own addresses
 * are often on the same domain as the server.
 *
 * Only password sign-up asks this. A sign-in with Google or another provider
 * has proved that the address is theirs, and accounts that exist are left alone.
 */
function reservedDomains() {
  return String(process.env.SIGNUP_RESERVED_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

/** Whether the address is on a reserved domain or a subdomain of one. Read per call. Caller: routes/auth (register). */
function isReservedEmail(email) {
  const domain = String(email).trim().toLowerCase().split('@').pop().replace(/\.$/, '');
  return reservedDomains().some((reserved) => domain === reserved || domain.endsWith(`.${reserved}`));
}

module.exports = { isReservedEmail };
