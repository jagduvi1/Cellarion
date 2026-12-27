/**
 * The languages a builder can name on the page of an add-on, and write its texts in
 * (models/addOnPageSchema, services/addOnPage): those the app itself is read in. A code is
 * stored, so none is taken out without a migration. Twin of the list in
 * frontend/src/config/addOnLanguages.
 */
const LANGUAGES = Object.freeze(['en', 'de', 'es', 'et', 'fr', 'nb', 'nl', 'pt', 'sv']);

module.exports = { LANGUAGES };
