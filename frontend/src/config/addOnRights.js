/**
 * The rights an add-on can ask for, and the words for each. `label` says what
 * the add-on may do, `hint` what that right does not give it. They are written
 * for the member who connects one: "you" is the member, also where a builder
 * reads them (components/AddOnForm).
 *
 * The list is the twin of backend config/addOnRights (REGISTRABLE_SCOPES after
 * the one every add-on has). Literal keys with English fallbacks, as in
 * betaFeatures.js, so Weblate sees them; a right this build does not know shows
 * its bare name.
 */
export const BASE_RIGHT = 'identity';
export const ADD_ON_RIGHTS = [BASE_RIGHT, 'wishlist_add', 'bottles_add', 'wine_match'];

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
        hint: t('addOns.rights.wishlist_add.hint', 'It cannot see, change or remove what is already on the list.'),
      };
    case 'bottles_add':
      return {
        label: t('addOns.rights.bottles_add.label', 'See the names of your cellars, and add bottles to the one you choose'),
        hint: t('addOns.rights.bottles_add.hint', 'This does not let it see, move, change or remove the bottles you have.'),
      };
    case 'wine_match':
      return {
        label: t('addOns.rights.wine_match.label', 'Ask about one wine at a time: whether you own it or have rated it, and how well it fits your taste'),
        hint: t('addOns.rights.wine_match.hint', 'This does not give it a list of your wines.'),
      };
    default:
      return { label: right, hint: '' };
  }
}
