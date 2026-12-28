const mongoose = require('mongoose');

/**
 * OAuthSigningKey — a key the server signs ID tokens with, for "Sign in with
 * Cellarion" (services/idToken). The server makes them by itself, one after the
 * other. The newest signs; the ones before it stay until nothing they signed is
 * still good.
 *
 * `privateKey` is encrypted with a key made from JWT_SECRET, so a copy of the
 * database cannot sign. No member's data.
 */
const oauthSigningKeySchema = new mongoose.Schema({
  kid: { type: String, required: true, unique: true },
  // What everybody may read: { kty, n, e }.
  publicKey: { type: Object, required: true },
  privateKey: { type: String, required: true },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
});

// TTL — single index on expiresAt (a competing plain index silently disables it).
oauthSigningKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('OAuthSigningKey', oauthSigningKeySchema);
