import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { updateTasting } from '../../api/tastings';
import { asksForPrice } from '../../config/tastings';

/** The currency of a tasting's prices, by its three letters: saved when the host leaves the field with a whole one in it. */
export function CurrencyField({ tasting, save }) {
  const { t } = useTranslation();
  return (
    <label className="tasting-field">
      <span>{t('tastings.guess.currency', 'Prices are in')}</span>
      <input
        className="input tasting-currency"
        type="text"
        maxLength={3}
        defaultValue={tasting.currency || ''}
        key={tasting.currency || ''}
        onBlur={(e) => { const next = e.target.value.trim().toUpperCase(); if (/^[A-Z]{3}$/.test(next) && next !== tasting.currency) save({ currency: next }); }}
      />
    </label>
  );
}
CurrencyField.propTypes = { tasting: PropTypes.object.isRequired, save: PropTypes.func.isRequired };

/**
 * Whether the results tell the tasters what the wines cost, for the host to
 * say until the tasting is closed: before the evening, or when the results
 * are in and the question comes up. The flight is where it is asked, beside
 * the prices it is about. Where the price is guessed the reveal tells it and
 * there is nothing to choose.
 *
 * Prices need a currency to be compared in: the host's own, until they
 * choose another.
 */
export default function PriceSetting({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  if (!tasting.can.edit || asksForPrice(tasting.guessFields)) return null;
  const save = (settings) => act(updateTasting(apiFetch, tasting.id, settings), settings);
  const choose = (showPrices) => {
    const currency = showPrices && !tasting.currency && user?.preferences?.currency;
    save({ showPrices, ...(currency ? { currency } : {}) });
  };
  return (
    <div className="tasting-prices">
      <label className="tasting-switch">
        <input type="checkbox" checked={Boolean(tasting.showPrices)} onChange={(e) => choose(e.target.checked)} />
        <span>{t('tastings.setup.showPrices', 'Show the wines\' prices with the results')}</span>
      </label>
      {tasting.showPrices && <CurrencyField tasting={tasting} save={save} />}
    </div>
  );
}
PriceSetting.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };
