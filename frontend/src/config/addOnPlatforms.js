/**
 * Where an add-on runs, as members read it: the list of add-ons and its filter
 * (pages/AddOns), the page of one (components/AddOnPageView) and the builder's form
 * (pages/AddOnBuilder). The list is the twin of the backend's config/addOnPlatforms.
 */
import { formatDate } from '../utils/appLocale';
import { hostOf } from './addOnRights';

export const ADD_ON_PLATFORMS = ['android', 'iphone', 'web', 'smart_home', 'computer'];

export function platformLabel(t, platform) {
  switch (platform) {
    case 'android': return t('addOns.platforms.android', 'Android');
    case 'iphone': return t('addOns.platforms.iphone', 'iPhone');
    case 'web': return t('addOns.platforms.web', 'Web');
    case 'smart_home': return t('addOns.platforms.smart_home', 'Smart home');
    case 'computer': return t('addOns.platforms.computer', 'Computer');
    default: return platform;
  }
}

/** The words on the button that leads away. They name the place, so nobody is surprised where it goes. */
export function getItLabel(t, address) {
  const host = hostOf(address).replace(/^www\./, '');
  if (host === 'play.google.com') return t('addOns.page.googlePlay', 'Get it on Google Play');
  if (host === 'apps.apple.com') return t('addOns.page.appStore', 'Get it on the App Store');
  return t('addOns.page.getIt', 'Get it at {{host}}', { host });
}

/** "Works with Cellarion, checked December 2026" */
export const checkedLabel = (t, checkedAt) =>
  t('addOns.page.checked', 'Works with Cellarion, checked {{month}}', { month: formatDate(checkedAt, { month: 'long', year: 'numeric' }) });
