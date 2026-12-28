import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import SaveState from './SaveState';
import { leaveOnEnter } from './leaveOnEnter';
import { useAuth } from '../../contexts/AuthContext';
import useSavedField from '../../hooks/useSavedField';
import useWhenGone from '../../hooks/useWhenGone';
import { updateTasting } from '../../api/tastings';
import { asksForPrice } from '../../config/tastings';

/**
 * The currency of a tasting's prices, by its three letters: saved when the host leaves the field with a whole one in it,
 * and kept in it until that has got through (hooks/useSavedField).
 */
export function CurrencyField({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const field = useSavedField({
    name: 'currency',
    stored: tasting.currency || '',
    save: (currency, again) => act(updateTasting(apiFetch, tasting.id, { currency }), again ? undefined : { currency }, { kept: true }),
  });
  const leave = () => {
    const next = field.text.trim().toUpperCase();
    field.leave(/^[A-Z]{3}$/.test(next) ? next : undefined);
  };
  useWhenGone(leave);
  return (
    <>
      <label className="tasting-field">
        <span>{t('tastings.guess.currency', 'Prices are in')}</span>
        <input
          className="input tasting-currency"
          type="text"
          maxLength={3}
          value={field.text}
          onFocus={() => field.type(field.text)}
          onChange={(e) => field.type(e.target.value)}
          onBlur={leave}
          onKeyDown={leaveOnEnter}
        />
      </label>
      {field.waiting && <SaveState state="waiting" />}
    </>
  );
}
CurrencyField.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };

/**
 * Whether the results tell the tasters what the wines cost, for the host to
 * say until the tasting is closed: in the setup, after what is guessed
 * (TastingSetup), and once it has started under the flight, beside the prices
 * it is about, for when the results are in and the question comes up
 * (HostPanel). Where the price is guessed the reveal tells it and there is
 * nothing to choose.
 *
 * Prices need a currency to be compared in: the host's own, which the server
 * gives a tasting that has none (services/tastingOps), until they choose
 * another.
 */
export default function PriceSetting({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  if (!tasting.can.edit || asksForPrice(tasting.guessFields)) return null;
  const save = (settings) => act(updateTasting(apiFetch, tasting.id, settings), settings);
  return (
    <div className="tasting-prices">
      <label className="tasting-switch">
        <input type="checkbox" checked={Boolean(tasting.showPrices)} onChange={(e) => save({ showPrices: e.target.checked })} />
        <span>{t('tastings.setup.showPrices', 'Show the wines\' prices with the results')}</span>
      </label>
      {tasting.showPrices && <CurrencyField tasting={tasting} act={act} />}
    </div>
  );
}
PriceSetting.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };
