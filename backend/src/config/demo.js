/**
 * Whether this server offers the public demo: "Try the live demo" on the front
 * page starts a throwaway account with a sample cellar, without signing up
 * (POST /api/auth/demo-login, services/demoAccount).
 *
 * A private install turns it off with DEMO_ENABLED=false, so that nobody gets
 * in without an account of their own. It is a setting of the install, in the
 * environment beside the sign-in settings, and needs a restart to change. The
 * runtime ceiling demo.globalMax (config/rateLimits) is something else: how
 * many demo accounts may exist at once.
 */
const { envSwitchOn } = require('../utils/envSwitch');
const rateLimitsConfig = require('./rateLimits');

/**
 * False once DEMO_ENABLED says off; on by default (utils/envSwitch).
 * Caller: POST /api/auth/demo-login, which then refuses.
 */
function demoEnabled() {
  return envSwitchOn('DEMO_ENABLED');
}

/**
 * Whether the front page should show the demo button. Also false while the
 * ceiling is 0, where every attempt would be turned away.
 * Caller: GET /api/settings (`demoOffered`).
 */
function demoOffered() {
  return demoEnabled() && rateLimitsConfig.get().demo.globalMax > 0;
}

module.exports = { demoEnabled, demoOffered };
