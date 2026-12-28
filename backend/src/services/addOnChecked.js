/**
 * What "checked by Cellarion" means, in one place: the approve screen, the limit of
 * members (services/addOnConnections), the list of add-ons (services/addOnDirectory),
 * the builder's own view (services/addOnOps) and the admin's (services/addOnCheck)
 * all ask here.
 *
 * The mark is given to an add-on as it was at that moment: who runs it, where it is and
 * what it may do. An add-on that has become another one since has no mark, without
 * anybody taking it away. Rights, those it calls needed and return addresses may become fewer.
 *
 * An add-on that is not out yet can be shown to everybody as coming soon. An admin has
 * read its page then, but there was nothing to try: so it is shown, and has no mark.
 */
const crypto = require('crypto');
const { ADDON_BASE_SCOPE } = require('../config/addOnRights');

const SAME = Object.freeze(['name', 'operator', 'website', 'privacyUrl']);
const AT_MOST = Object.freeze(['rights', 'needs', 'redirectUris']);

/** What a check is about, from the two rows of an add-on. `rights` without the one every add-on has. */
const factsOf = (addOn, client) => ({
  ...Object.fromEntries(SAME.map((field) => [field, addOn[field]])),
  rights: (client?.scopes || []).filter((right) => right !== ADDON_BASE_SCOPE),
  needs: addOn.needs || [],
  redirectUris: client?.redirectUris || [],
});

const READ_BY_AN_ADMIN = Object.freeze(['name', 'purpose', 'operator', 'website', 'privacyUrl', 'contactEmail', 'cost', 'needs', 'page']);
/**
 * What an admin has read, in one word: another one as soon as anything of the add-on is
 * another. Made from the words themselves and both rows, because an edit writes them one
 * after the other and two edits can have one date.
 */
const versionOf = (addOn, client) => crypto.createHash('sha256')
  .update(JSON.stringify([addOn.updatedAt, READ_BY_AN_ADMIN.map((field) => addOn[field]), client?.scopes, client?.redirectUris])).digest('hex').slice(0, 32);

/** Whether the add-on is still what Cellarion said yes to, so that everybody sees its page. */
function isShown(addOn, client) {
  const checked = addOn?.check?.checkedAt ? addOn.check.facts : null;
  if (!checked || !client) return false;
  const now = factsOf(addOn, client);
  return SAME.every((field) => now[field] === checked[field])
    && AT_MOST.every((field) => now[field].every((value) => (checked[field] || []).includes(value)));
}

/** Whether it has the mark: it is shown, and not as one that is coming soon. */
const isChecked = (addOn, client) => isShown(addOn, client) && !addOn.shown?.comingSoon;

/**
 * The check as its builder and an admin see it: `state` is 'waiting' (asked, no answer
 * yet), 'checked', 'coming' (shown as coming soon), 'changed' (it was one of these two,
 * and is something else now), 'refused' or 'none'. `isShown` and `isChecked` hold while a
 * changed page waits as well.
 */
function checkView(addOn, client) {
  const { askedAt, checkedAt, refused } = addOn.check || {};
  const shown = isShown(addOn, client);
  const checked = isChecked(addOn, client);
  const state = (askedAt && 'waiting') || (checked && 'checked') || (shown && 'coming') || (checkedAt && 'changed') || (refused && 'refused') || 'none';
  return {
    state,
    isShown: shown,
    isChecked: checked,
    askedAt: askedAt || null,
    checkedAt: checkedAt || null,
    refused: refused ? { at: refused.at, reason: refused.reason } : null,
  };
}

module.exports = { factsOf, isShown, isChecked, checkView, versionOf };
