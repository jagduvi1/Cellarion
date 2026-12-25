/**
 * Where an add-on can run, as its builder says it on its page and members filter the list
 * by it (models/addOnPageSchema, services/addOnPage). A name is stored, so it cannot be
 * renamed without a migration. The words for them are the frontend's
 * (frontend/src/config/addOnPlatforms).
 */
const PLATFORMS = Object.freeze(['android', 'iphone', 'web', 'smart_home', 'computer']);

module.exports = { PLATFORMS };
