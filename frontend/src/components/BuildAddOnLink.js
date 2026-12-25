import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useFeature } from '../utils/featureFlags';

/** The way from Settings to where add-ons are built (pages/AddOnsBuild), while the feature is on. */
export default function BuildAddOnLink() {
  const { t } = useTranslation();
  if (!useFeature('addOns')) return null;
  return (
    <div className="card settings-card">
      <h2 className="settings-section-title">{t('settings.addOns.title', 'Build an add-on')}</h2>
      <p className="settings-hint">{t('settings.addOns.moved', 'You build your own add-ons, with their keys and their page, where all add-ons are.')}</p>
      <div className="settings-actions">
        <Link className="btn btn-secondary" to="/add-ons/build">{t('addOns.tabs.build', 'Build your own')}</Link>
      </div>
    </div>
  );
}
