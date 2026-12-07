/**
 * A yes/no setting from the environment that is ON until someone turns it off.
 *
 * docker-compose hands the backend every variable it lists, and one that was
 * never set arrives as an empty string. So "empty" has to mean "not set": only
 * a word that says off turns the switch off. Anything else, a typo included,
 * leaves it on.
 */
const OFF_WORDS = new Set(['false', '0', 'off', 'no']);

/**
 * True unless the variable says off (false, 0, off, no; any letter case).
 * Read per call, so a test can change the variable without reloading the
 * modules that ask. Callers: config/demo, routes/auth (register) and
 * routes/oauth (sso/providers).
 */
function envSwitchOn(name) {
  return !OFF_WORDS.has(String(process.env[name] ?? '').trim().toLowerCase());
}

module.exports = { envSwitchOn };
