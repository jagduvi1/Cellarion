/**
 * The words users read for each flagged feature (backend config/featureFlags
 * holds the keys and states): its name, what it changes, and where to find
 * it. Literal keys with English fallbacks, as everywhere else, so Weblate
 * sees them. A key this build does not know (a flag newer than the frontend
 * that is reading it) falls back to the bare key.
 */
export function betaFeatureText(t, key) {
  switch (key) {
    case 'tastings':
      return {
        name: t('earlyAccess.features.tastings.name', 'Tastings'),
        description: t('earlyAccess.features.tastings.description', 'Run a tasting alone or with a group, open or blind. Everyone scores from their own phone, guests join by link or QR code without an account, you decide when each wine is revealed, and the results are worked out for you. Afterwards your notes can go to your journal and your own bottles.'),
        where: t('earlyAccess.features.tastings.where', 'In the menu: Tastings, beside Journal.'),
      };
    case 'addOns':
      return {
        name: t('earlyAccess.features.addOns.name', 'Add-ons'),
        description: t('earlyAccess.features.addOns.description', 'Do you build an app or a service for people who like wine? Register it as an add-on, so that members can connect it to their account. It can add something to Cellarion, but never delete what a member has.'),
        where: t('earlyAccess.features.addOns.where', 'In the menu, under Add-ons: Build your own.'),
      };
    default:
      return { name: key, description: '', where: '' };
  }
}
