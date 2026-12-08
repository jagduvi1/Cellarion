import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useFeature } from '../../utils/featureFlags';
import { bannerYear, teaserYear } from '../../utils/yearInWine';
import './YearInWineEntry.css';

/**
 * The way in to Your year in wine from the Statistics page. A year opens when
 * it is over: in December a banner says the running year opens on 1 January,
 * with no way in before that for anyone; in January a banner leads to the
 * year that just ended, and the rest of the year there is a quiet link.
 * Nothing while the feature is off for this member.
 */
export default function YearInWineEntry({ now }) {
  const { t } = useTranslation();
  const on = useFeature('yearInWine');
  if (!on) return null;
  const today = now || new Date();
  const ready = bannerYear(today);
  if (ready != null) {
    return (
      <div className="yiw-banner">
        <p className="yiw-banner-text">{t('yearInWine.banner.ready', { year: ready })}</p>
        <Link to={`/year-in-wine/${ready}`} className="btn btn-small">{t('yearInWine.banner.cta')}</Link>
      </div>
    );
  }
  const opening = teaserYear(today);
  if (opening != null) {
    return (
      <div className="yiw-banner">
        <p className="yiw-banner-text">{t('yearInWine.banner.opens', { year: opening })}</p>
      </div>
    );
  }
  return <p className="stats-hint"><Link to="/year-in-wine">{t('yearInWine.entry')}</Link></p>;
}
