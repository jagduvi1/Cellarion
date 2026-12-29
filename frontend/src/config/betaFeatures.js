/**
 * The words users read for each flagged feature (backend config/featureFlags
 * holds the keys and states): its name, what it changes, and where to find
 * it. Literal keys with English fallbacks, as everywhere else, so Weblate
 * sees them. A key this build does not know (a flag newer than the frontend
 * that is reading it) falls back to the bare key.
 */
export function betaFeatureText(t, key) {
  switch (key) {
    case 'yearInWine':
      return {
        name: t('earlyAccess.features.yearInWine.name', 'Your year in wine'),
        description: t('earlyAccess.features.yearInWine.description', 'Your year from your own bottles: what you opened and added, the grape, region and country you drank most, your best bottle and the one you waited longest for. A short run-through you can skip, and a picture to share, with or without what it cost.'),
        where: t('earlyAccess.features.yearInWine.where', 'At the top of the Statistics page.'),
      };
    case 'tableEdit':
      return {
        name: t('earlyAccess.features.tableEdit.name', 'Edit prices and vintages in the table'),
        description: t('earlyAccess.features.tableEdit.description', 'Fill in prices and fix vintages for many bottles at once, like in a spreadsheet: type, press Enter to go down the column or Tab to go along the row. Changes save on their own.'),
        where: t('earlyAccess.features.tableEdit.where', 'On the Dashboard, in the Table tab: the Edit button.'),
      };
    case 'bottlesFirst':
      return {
        name: t('earlyAccess.features.bottlesFirst.name', 'Your bottles first on the vintage page'),
        description: t('earlyAccess.features.bottlesFirst.description', 'A wine and vintage\'s page opens on your bottles, as a table: where each one sits, its price, the shop and when it was bought. Choose Select to set the purchase details of several bottles at once, or the pencil to edit one. The vintage and the wine follow below.'),
        where: t('earlyAccess.features.bottlesFirst.where', 'On a vintage\'s page: tap a wine in your cellar.'),
      };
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
    case 'regionMap':
      return {
        name: t('earlyAccess.features.regionMap.name', 'Your wines on the map'),
        description: t('earlyAccess.features.regionMap.description', 'A map with a dot on every region you have wine from, bigger the more bottles there are. Choose a part of the world or a country to come closer, and tap a dot to see the bottles.'),
        where: t('earlyAccess.features.regionMap.where', 'On the Statistics page.'),
      };
    case 'winePages':
      return {
        name: t('earlyAccess.features.winePages.name', 'New wine, vintage and bottle pages'),
        description: t('earlyAccess.features.winePages.description', 'Three pages with one job each and the same look. The vintage page is the main one: all your bottles of a wine and year, with a menu on each to open, drink, show in the rack or edit it. The bottle page is short, with only what belongs to that bottle. The wine page shows which vintages you have.'),
        where: t('earlyAccess.features.winePages.where', 'Tap a wine in your cellar.'),
      };
    default:
      return { name: key, description: '', where: '' };
  }
}
