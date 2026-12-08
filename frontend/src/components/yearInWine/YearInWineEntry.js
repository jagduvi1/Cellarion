import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useFeature } from '../../utils/featureFlags';
import { bannerYear } from '../../utils/yearInWine';
import './YearInWineEntry.css';

/**
 * The way in to Your year in wine from the Statistics page: a banner in
 * December and January, while the year is fresh, and a quiet link the rest of
 * the year. Nothing while the feature is off for this member.
 */
export default function YearInWineEntry({ now }) {
  const { t } = useTranslation();
  const on = useFeature('yearInWine');
  if (!on) return null;
  const today = now || new Date();
  const year = bannerYear(today);
  if (year == null) {
    return <p className="stats-hint"><Link to="/year-in-wine">{t('yearInWine.entry')}</Link></p>;
  }
  const soFar = year === today.getFullYear();
  return (
    <div className="yiw-banner">
      <p className="yiw-banner-text">
        {soFar ? t('yearInWine.banner.soFar', { year }) : t('yearInWine.banner.ready', { year })}
      </p>
      <Link to={`/year-in-wine/${year}`} className="btn btn-small">{t('yearInWine.banner.cta')}</Link>
    </div>
  );
}
