/**
 * Single source of truth for the current privacy-policy version.
 *
 * Bump this whenever the policy materially changes (e.g. a new sub-processor or a
 * new category of data processing). Both registration (routes/auth.js) and the
 * `requiresPolicyReconsent` flag on User.toJSON() read it, so every already-
 * registered user who accepted an older version is prompted to review and
 * acknowledge the update on their next session (frontend ReconsentModal → POST
 * /api/users/me/accept-policy). This is a client-side prompt, not a hard server
 * gate — it surfaces the updated terms and records re-acknowledgement; it does
 * not grant consent to any optional feature (AI chat, label scan), which stays
 * governed by per-feature use. Keep it in sync with the version shown on the
 * Privacy Policy page (frontend/src/pages/PrivacyPolicy.js), and say what has changed in
 * frontend/src/config/policyChanges.js: the prompt shows it, and policyChanges.test.js
 * holds the three together.
 */
const CURRENT_PRIVACY_POLICY_VERSION = '2026-12-28';

// The Registry Data Terms (frontend/src/pages/RegistryTerms.js, "/terms"):
// the licence a person accepts before a Registry Bridge key or a Registry API
// app key is issued to them. Bump together with the version line on that page.
// A bump does not revoke existing keys; it means new keys are issued under the
// new version and the Settings page asks for re-acceptance before the next one.
const CURRENT_REGISTRY_TERMS_VERSION = '2026-12';

// The add-on rules (frontend/src/components/AddOnRules.js), which a builder
// accepts when they register an add-on. That text shows the version it is given
// by GET /api/add-ons, so this is the only place it is written: bump it when
// the text changes. Each add-on keeps the version its builder accepted.
const CURRENT_ADDON_RULES_VERSION = '2026-12';

module.exports = { CURRENT_PRIVACY_POLICY_VERSION, CURRENT_REGISTRY_TERMS_VERSION, CURRENT_ADDON_RULES_VERSION };
