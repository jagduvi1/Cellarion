const WineList = require('../models/WineList');

// The symbols that stand for one currency only. Not $, kr or ¥: several
// countries print those. Mirrored in frontend/src/config/currencies.js.
const CURRENCY_OF_SYMBOL = Object.freeze({ '€': 'EUR', '£': 'GBP' });

/**
 * Puts every wine list into the currency of the symbol it prints, where the
 * symbol says which one that is, and returns how many it changed. `layout.currency`
 * is what purchase prices are converted into: a list in USD that prints £ would
 * show dollars as pounds. A list gets there when only its symbol is sent.
 *
 * Called at every start (server.js); a list that fits is left alone. It is not a
 * change of a member's, so neither the date nor the version of the list moves.
 */
async function matchCurrencyToSymbol() {
  let changed = 0;
  for (const [symbol, currency] of Object.entries(CURRENCY_OF_SYMBOL)) {
    const { modifiedCount } = await WineList.updateMany(
      { 'layout.currencySymbol': symbol, 'layout.currency': { $ne: currency } },
      { $set: { 'layout.currency': currency } });
    changed += modifiedCount;
  }
  return changed;
}

module.exports = { matchCurrencyToSymbol };
