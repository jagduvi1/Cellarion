import { useTranslation } from 'react-i18next';
import { maturityBadgeText, personalWindowBadgeText } from '../../utils/drinkStatus';

/**
 * Where the wine is in its drink window, as a pill for the top of the page:
 * the member's own window first, then the sommelier's. Nothing without either.
 * `own` and `sommelier` are utils/drinkStatus results.
 */
export default function MaturityPill({ own = null, sommelier = null }) {
  const { t } = useTranslation();
  const at = own || sommelier;
  if (!at?.status) return null;
  return (
    <span className={`badge maturity-badge maturity-badge--${at.status}`}>
      {own ? personalWindowBadgeText(own, t) : maturityBadgeText(sommelier, t)}
    </span>
  );
}
