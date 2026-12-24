import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../utils/appLocale';

// What the evening cost in words, for everybody who shares it here and for the
// host's card (TastingCost).
export const money = (amount, currency) => [formatPrice(amount), currency].filter(Boolean).join(' ');
/** "2 940 SEK between 8 people, 368 SEK each". */
export const splitText = (t, { total, heads, share }, currency) => t('tastings.cost.split', {
  count: heads, total: money(total, currency), share: money(share, currency), defaultValue: '{{total}} between {{count}} people, {{share}} each',
});
export const paidText = (t) => t('tastings.cost.paid', 'Paid');
export const directText = (t) => t('tastings.cost.direct', 'You pay each other directly. No money moves through Cellarion.');

/**
 * "Your share", with the results: for a member, a guest and the host alike who
 * shares what the evening cost, and of nobody else whether they paid.
 *
 * It stands here from the moment every wine is revealed. The server sends it to
 * the others no sooner; the host has the figures at every stage, on their own
 * side, and here they wait for the same moment: between two reveals the results
 * are the page a host shows around, above all to who has no phone of their own,
 * and a total beside the prices told so far gives the hidden wine's price away.
 */
export default function TastingCostShare({ tasting }) {
  const { t } = useTranslation();
  const { cost, currency, status, glasses } = tasting;
  const resultsOut = (status === 'revealed' || status === 'closed') && !(glasses || []).some((glass) => !glass.revealed);
  if (!resultsOut || !cost || cost.share === null || !cost.mine.inSplit) return null;
  return (
    <div className="tasting-ask tasting-ask--quiet">
      <p className="tasting-ask-title">
        {t('tastings.cost.mine', { amount: money(cost.share, currency), defaultValue: 'Your share: {{amount}}' })}
        {cost.mine.paid && <> <span className="tasting-tag">{paidText(t)}</span></>}
      </p>
      <p className="tasting-ask-text">{splitText(t, cost, currency)}</p>
      <p className="help-text">{directText(t)}</p>
    </div>
  );
}
TastingCostShare.propTypes = { tasting: PropTypes.object.isRequired };
