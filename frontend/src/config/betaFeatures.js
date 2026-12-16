/**
 * The words users read for each flagged feature (backend config/featureFlags
 * holds the keys and states): its name, what it changes, and where to find
 * it. Literal keys with English fallbacks, as everywhere else, so Weblate
 * sees them. A key this build does not know (a flag newer than the frontend
 * that is reading it) falls back to the bare key.
 */
export function betaFeatureText(t, key) {
  switch (key) {
    case 'wallRack':
      return {
        name: t('earlyAccess.features.wallRack.name', 'A wall built from boxes'),
        description: t('earlyAccess.features.wallRack.description', 'Draw a whole wall of shelving as one rack. The wall is a grid of cells, and each box in it holds what yours does: an X of four triangles, a diagonal, a rack of single slots, shelves, an open bin, or a closed cupboard. A box can be several cells wide or high.'),
        where: t('earlyAccess.features.wallRack.where', 'On a cellar\'s Racks page, choose New rack and pick the type Wall.'),
      };
    case 'cellarLights':
      return {
        name: t('earlyAccess.features.cellarLights.name', 'Cellar lights'),
        description: t('earlyAccess.features.cellarLights.description', 'LED strips behind your bottles, driven by a small controller on your Wi-Fi. Set up which LEDs sit behind which place of a rack, then let the lights show where a bottle is, or colour your racks the way the Racks page does.'),
        where: t('earlyAccess.features.cellarLights.where', 'In Settings, under AI & connections: Light controllers. Then on a cellar\'s Racks page, in a rack\'s tools (⋮): Set up lights. A bottle\'s page has Show in cellar in its ⋮ menu, and the Racks page and a cellar\'s bottle list have a Show on lights switch.'),
      };
    case 'wineHeader':
      return {
        name: t('earlyAccess.features.wineHeader.name', 'One top for the vintage and bottle pages'),
        description: t('earlyAccess.features.wineHeader.description', 'The wine first: its name and vintage, who made it and where, and a small photo you can tap to see them all. The vintage page and a bottle\'s page show it the same way, so the tasting profile is closer to the top on a phone.'),
        where: t('earlyAccess.features.wineHeader.where', 'At the top of a vintage\'s page and a bottle\'s page. Add a photo is in the ⋮ menu.'),
      };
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
    default:
      return { name: key, description: '', where: '' };
  }
}
