/**
 * What an add-on is described with: the rights it can ask for with the words
 * for each, and the labels of its fields. Read by the approve screen
 * (pages/ConnectAddOn), the list of connected add-ons and the builder's form.
 *
 * Of a right, `label` says what the add-on may do, `hint` what that right does
 * not give it. They are written for the member who connects one: "you" is the
 * member, also where a builder reads them (components/AddOnForm).
 *
 * The list is the twin of backend config/addOnRights (REGISTRABLE_SCOPES after
 * the one every add-on has). Literal keys with English fallbacks, as in
 * betaFeatures.js, so Weblate sees them; a right this build does not know shows
 * its bare name.
 */
export const BASE_RIGHT = 'identity';
export const ADD_ON_RIGHTS = [BASE_RIGHT, 'wishlist_add', 'bottles_add', 'wine_match', 'wine_similar', 'wine_tell', 'taste_read', 'wishlist_read', 'cellar_read', 'cellar_details', 'bottles_drink', 'bottles_change'];

export function addOnRightText(t, right) {
  switch (right) {
    case 'identity':
      return {
        label: t('addOns.rights.identity.label', 'See your user name, language, currency and rating scale'),
        hint: t('addOns.rights.identity.hint', 'This does not include your email address or anything in your cellars.'),
      };
    case 'wishlist_add':
      return {
        label: t('addOns.rights.wishlist_add.label', 'Add wines to your wishlist'),
        hint: t('addOns.rights.wishlist_add.hint', 'This does not let it see, change or remove what is already on the list.'),
      };
    case 'bottles_add':
      return {
        label: t('addOns.rights.bottles_add.label', 'See the names of your cellars, also shared ones you may change, and add bottles to the one you choose'),
        hint: t('addOns.rights.bottles_add.hint', 'This does not let it see, move, change or remove the bottles you have.'),
      };
    case 'wine_match':
      return {
        label: t('addOns.rights.wine_match.label', 'Ask about wines, one or a whole list: how many bottles you have of each, how they are rated, how well they fit your taste, and whether they are on your wishlist'),
        hint: t('addOns.rights.wine_match.hint', 'It has to name the wines itself, and gets no list of yours. Shared cellars you may change count too, so a rating can be somebody else’s.'),
      };
    case 'wine_similar':
      return {
        label: t('addOns.rights.wine_similar.label', 'Name up to three wines in your cellars that are most like the one it asks about, with how many you have and how they are rated'),
        hint: t('addOns.rights.wine_similar.hint', 'It needs the right to ask about wines too. An add-on that asks about many wines can get to know much of your cellar this way.'),
      };
    case 'wine_tell':
      return {
        label: t('addOns.rights.wine_tell.label', 'Tell Cellarion about a wine it does not know, with a photo of the label if you add one'),
        hint: t('addOns.rights.wine_tell.hint', 'Cellarion checks the wine and can add it for everybody. It uses the photo only for the check. Nothing is added to your cellars or your wishlist.'),
      };
    case 'taste_read':
      return {
        label: t('addOns.rights.taste_read.label', 'See a summary of your taste: the kinds of wine, countries, regions, grapes and producers you have most, and how you rate them'),
        hint: t('addOns.rights.taste_read.hint', 'It counts your wines and does not name them.'),
      };
    case 'wishlist_read':
      return {
        label: t('addOns.rights.wishlist_read.label', 'See your wishlist, with your notes and shop links'),
        hint: t('addOns.rights.wishlist_read.hint', 'This does not let it change or remove what is on the list.'),
      };
    case 'cellar_read':
      return {
        label: t('addOns.rights.cellar_read.label', 'See your cellars, racks and bottles: every wine you have, where it lies, and what you have drunk'),
        hint: t('addOns.rights.cellar_read.hint', 'Cellars that others share with you too. This does not show it your prices, ratings, notes or photos, and it cannot change anything.'),
      };
    case 'cellar_details':
      return {
        label: t('addOns.rights.cellar_details.label', 'See what you paid, when and where you bought it, your ratings, your notes and your own data fields'),
        hint: t('addOns.rights.cellar_details.hint', 'Only for the bottles it can already see: it needs the right to see your cellars too. In a cellar that others share with you, it also sees what they paid and wrote.'),
      };
    case 'bottles_drink':
      return {
        label: t('addOns.rights.bottles_drink.label', 'Mark a bottle in your cellar as drunk, with the rating and the note you give it'),
        hint: t('addOns.rights.bottles_drink.hint', 'You can bring the bottle back for two days. This does not let it change or remove anything else.'),
      };
    case 'bottles_change':
      return {
        label: t('addOns.rights.bottles_change.label', 'Change bottles in your cellar: move them, and change what stands on them, such as price, rating and notes'),
        hint: t('addOns.rights.bottles_change.hint', 'Every change stands in the log of the cellar. It cannot delete a bottle, change your racks or give a bottle to somebody else.'),
      };
    default:
      return { label: right, hint: '' };
  }
}

/**
 * The label of a field, by its name in the API. A refusal names the field that
 * way too (`addon_field_invalid`), so BuildAddOnSection words it from here.
 */
export function addOnFieldLabel(t, field) {
  switch (field) {
    case 'name': return t('common.name', 'Name');
    case 'purpose': return t('settings.addOns.purposeLabel', 'What it adds');
    case 'operator': return t('settings.addOns.operatorLabel', 'Who runs it');
    case 'website': return t('settings.addOns.websiteLabel', 'Website');
    case 'privacyUrl': return t('settings.addOns.privacyLabel', 'Privacy policy');
    case 'contactEmail': return t('settings.addOns.emailLabel', 'Contact email');
    case 'cost': return t('settings.addOns.costLabel', 'What it costs');
    case 'runsOn': return t('settings.addOns.runsOnLabel', 'Where it runs');
    case 'rights': return t('settings.addOns.rightsLabel', 'What it may do');
    case 'redirectUris': return t('settings.addOns.redirectLabel', 'Return addresses');
    default: return field;
  }
}

/**
 * The host of an address a builder gave: what a member reads in place of the
 * link, so that no text of the builder's can say it leads somewhere else. The
 * address as it is when it cannot be read.
 */
export function hostOf(address) {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}
