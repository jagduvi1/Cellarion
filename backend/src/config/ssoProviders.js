/**
 * Which sign-in providers this install offers, read from its settings.
 *
 * A provider is offered when every setting it needs is present; nothing else
 * turns one on. routes/oauth.js registers its strategies and answers
 * GET /api/auth/sso/providers from these, and utils/staffAccount.js asks
 * whether a sign-in stored on an account can still be used here.
 */

/** True when both Google credentials are set. */
const googleOffered = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/** True when all six OIDC settings are set (routes/oauth.js explains each). */
const oidcOffered = () => Boolean(
  process.env.OIDC_CLIENT_ID &&
  process.env.OIDC_CLIENT_SECRET &&
  process.env.OIDC_ISSUER &&
  process.env.OIDC_AUTHORIZATION_URL &&
  process.env.OIDC_TOKEN_URL &&
  process.env.OIDC_USERINFO_URL
);

/** The issuer an OIDC sign-in is stored with (OIDC_ISSUER), or null. */
const oidcIssuer = () => process.env.OIDC_ISSUER || null;

/**
 * True when a sign-in stored on an account (one entry of User.authProviders)
 * can be used on this install now: a Google entry while Google is offered, an
 * OIDC entry while OIDC is offered and the entry is of the configured issuer.
 * The issuer is part of the stored identity, so an entry of another issuer
 * signs nobody in.
 */
function offersSignIn(entry) {
  if (!entry) return false;
  if (entry.provider === 'google') return googleOffered();
  if (entry.provider === 'oidc') return oidcOffered() && !!entry.issuer && entry.issuer === oidcIssuer();
  return false;
}

module.exports = { googleOffered, oidcOffered, oidcIssuer, offersSignIn };
