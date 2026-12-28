import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import './AddOnTabs.css';

/**
 * The head of the two add-on pages: the ones everybody can look through (pages/AddOns)
 * and the ones a member builds (pages/AddOnsBuild). Links and no tab widget, because each
 * is a page with an address of its own; the second asks a visitor to sign in.
 */
export default function AddOnTabs() {
  const { t } = useTranslation();
  return (
    <>
      <h1>{t('addOns.list.title', 'Add-ons')}</h1>
      <nav className="add-on-tabs" aria-label={t('addOns.list.title', 'Add-ons')}>
        <NavLink to="/add-ons" end>{t('addOns.tabs.browse', 'Browse')}</NavLink>
        <NavLink to="/add-ons/build">{t('addOns.tabs.build', 'Build your own')}</NavLink>
      </nav>
    </>
  );
}
