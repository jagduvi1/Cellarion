/**
 * The page a builder makes for their add-on, and asking Cellarion to check it. REST:
 * PUT /api/add-ons/:id/page, POST /api/add-ons/:id/pictures, POST and DELETE
 * /api/add-ons/:id/check (routes/addOns.js); there is no MCP twin.
 *
 * Nothing here is public: an admin reads the page first, and what everybody sees is a
 * copy of what they said yes to (services/addOnCheck). So a change asks no password,
 * unlike the fields that decide what the add-on may do (services/addOnOps).
 *
 * Returns { addOn } as its builder sees it, or { error: { status, message, … } }.
 */
const AddOn = require('../models/AddOn');
const { PAGE_LIMITS } = require('../models/addOnPageSchema');
const { LANGUAGES } = require('../config/addOnLanguages');
const { PLATFORMS } = require('../config/addOnPlatforms');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { errorBody } = require('../config/errorCodes');
const { hasHiddenCharacters } = require('../utils/addOnName');
const { placesTaken } = require('./addOnConnections');
const { addOnView, coded, findClient, findOwn, listAddOns, notFound, readHttpsAddress } = require('./addOnOps');
const { savePicture, deletePicture, deleteUnused } = require('./addOnPictures');
const { tellAdminsOfCheck } = require('./addOnCheck');
const { logAudit } = require('./audit');

const fieldInvalid = (field) => coded(400, errorBody('addon_field_invalid', { field }));

// More than one paragraph, unlike every other text about an add-on.
function readAbout(raw) {
  const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  const isFine = text.length <= PAGE_LIMITS.about.max && !text.split('\n').some(hasHiddenCharacters);
  return isFine ? { value: text } : fieldInvalid('about');
}

function readPurpose(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length <= PAGE_LIMITS.purpose.max && !hasHiddenCharacters(text) ? { value: text } : fieldInvalid('purpose');
}

// Some names of a list, in the order of that list.
const readSome = (field, list) => (raw) => (
  Array.isArray(raw) && raw.every((name) => list.includes(name)) ? { value: list.filter((name) => raw.includes(name)) } : fieldInvalid(field)
);

const readYesOrNo = (field) => (raw) => (typeof raw === 'boolean' ? { value: raw } : fieldInvalid(field));

// The texts in more languages, each once.
function readTexts(raw) {
  const languages = Array.isArray(raw) ? raw.map((text) => text?.language) : [null];
  if (new Set(languages).size !== languages.length || languages.some((language) => !LANGUAGES.includes(language))) return fieldInvalid('texts');
  const texts = [];
  for (const language of LANGUAGES.filter((code) => languages.includes(code))) {
    const text = raw[languages.indexOf(language)];
    const purpose = readPurpose(text.purpose);
    const about = readAbout(text.about);
    if (purpose.error || about.error) return purpose.error ? purpose : about;
    texts.push({ language, purpose: purpose.value, about: about.value });
  }
  return { value: texts };
}

// Only pictures that are there already, in the order the builder wants: a name from
// anywhere else would put somebody else's file on this page.
function readPictures(raw, has) {
  const isFine = Array.isArray(raw) && new Set(raw).size === raw.length && raw.every((name) => has.includes(name));
  return isFine ? { value: raw } : fieldInvalid('pictures');
}

const READERS = {
  about: readAbout,
  texts: readTexts,
  languages: readSome('languages', LANGUAGES),
  platforms: readSome('platforms', PLATFORMS),
  isFree: readYesOrNo('isFree'),
  comingSoon: readYesOrNo('comingSoon'),
  // Empty while the add-on is not out yet.
  getUrl: (raw) => (raw === '' ? { value: '' } : readHttpsAddress('getUrl', raw)),
  pictures: (raw, page) => readPictures(raw, page?.pictures || []),
};

const viewOf = async (addOn) => ({ addOn: addOnView(addOn, await findClient(addOn)) });

/**
 * Save what the body holds of the page. The texts may be unfinished: they have to be
 * complete when the builder asks for the check.
 */
async function savePage({ req }, userId, id, body = {}) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const set = {};
  for (const [field, read] of Object.entries(READERS)) {
    if (body[field] === undefined) continue;
    const { value, error } = read(body[field], addOn.page);
    if (error) return { error };
    set[`page.${field}`] = value;
  }
  if (!Object.keys(set).length) return viewOf(addOn);
  // The pictures are judged against the row that was read: one added meanwhile must not fall out.
  const same = set['page.pictures'] && addOn.page ? { 'page.pictures': addOn.page.pictures } : {};
  const saved = await AddOn.findOneAndUpdate({ _id: addOn._id, owner: userId, ...same }, { $set: set }, { returnDocument: 'after' }).lean();
  if (!saved) return coded(409, errorBody('addon_changed'));
  await deleteUnused(addOn, saved);
  logAudit(req, 'addon.page_saved', { type: 'addOn', id: addOn._id }, { fields: Object.keys(set).map((path) => path.slice('page.'.length)) });
  return viewOf(saved);
}

/** Put an uploaded picture on the page: as the `logo`, in place of the one before, or as one more `picture`. Not for a stopped add-on: nobody is going to see its page. */
async function addPicture({ req }, userId, id, kind, buffer) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  if ((await findClient(addOn))?.stopped) return coded(409, errorBody('addon_stopped'));
  const isFull = () => coded(400, errorBody('addon_pictures_full', { max: PAGE_LIMITS.pictures }));
  if (kind !== 'logo' && (addOn.page?.pictures || []).length >= PAGE_LIMITS.pictures) return isFull();
  const name = buffer ? await savePicture(kind, buffer) : null;
  if (!name) return coded(400, errorBody('addon_picture_invalid', { max: PAGE_LIMITS.pictureMb }));

  // Two uploads at once: the row itself says whether there is still room.
  const [room, update] = kind === 'logo'
    ? [{}, { $set: { 'page.logo': name } }]
    : [{ [`page.pictures.${PAGE_LIMITS.pictures - 1}`]: { $exists: false } }, { $push: { 'page.pictures': name } }];
  let before;
  try {
    before = await AddOn.findOneAndUpdate({ _id: addOn._id, owner: userId, ...room }, update).lean();
  } catch (error) {
    await deletePicture(name);
    throw error;
  }
  if (!before) {
    await deletePicture(name);
    return await AddOn.exists({ _id: addOn._id }) ? isFull() : notFound();
  }
  const saved = await AddOn.findOne({ _id: addOn._id }).lean();
  await deleteUnused(before, saved);
  if (!saved) await deletePicture(name);
  logAudit(req, 'addon.picture_added', { type: 'addOn', id: addOn._id }, { kind });
  return saved ? viewOf(saved) : notFound();
}

const isShort = (text, { min }) => (text || '').length < min;

/** What a page still needs before somebody can judge it, by the names of its fields. */
const missingOf = (page = {}) => [
  !page.logo && 'logo',
  isShort(page.about, PAGE_LIMITS.about) && 'about',
  page.texts?.some(({ purpose, about }) => isShort(purpose, PAGE_LIMITS.purpose) || isShort(about, PAGE_LIMITS.about)) && 'texts',
  !page.languages?.length && 'languages',
  !page.platforms?.length && 'platforms',
  !page.comingSoon && !page.getUrl && 'getUrl',
].filter(Boolean);

const TELL_AGAIN_MS = 12 * 60 * 60 * 1000;

/** Ask Cellarion to check the add-on and its page, or its changed page. The admins are told. */
async function askForCheck({ req }, userId, id) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const client = await findClient(addOn);
  if (!client) return coded(409, errorBody('addon_incomplete'));
  if (client.stopped) return coded(409, errorBody('addon_stopped'));
  const missing = missingOf(addOn.page);
  if (missing.length) return coded(400, errorBody('addon_page_incomplete', { fields: missing }));
  const saved = await AddOn.findOneAndUpdate(
    { _id: addOn._id, owner: userId, 'check.askedAt': null },
    { $set: { 'check.askedAt': new Date() }, $unset: { 'check.refused': 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!saved) return coded(409, errorBody('addon_check_waiting'));
  logAudit(req, 'addon.check_asked', { type: 'addOn', id: addOn._id }, { name: addOn.name });
  // Asked, taken back and asked again is one question to the admins.
  if (Date.now() - (addOn.check?.toldAt?.getTime() || 0) > TELL_AGAIN_MS) {
    await AddOn.updateOne({ _id: addOn._id }, { $set: { 'check.toldAt': new Date() } }, { timestamps: false });
    tellAdminsOfCheck(saved);
  }
  return { addOn: addOnView(saved, client) };
}

/** Take the question back. A mark the add-on has already stays. */
async function takeBackQuestion({ req }, userId, id) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const saved = await AddOn.findOneAndUpdate(
    { _id: addOn._id, owner: userId, 'check.askedAt': { $ne: null } }, { $unset: { 'check.askedAt': 1 } }, { returnDocument: 'after' },
  ).lean();
  if (saved) logAudit(req, 'addon.check_taken_back', { type: 'addOn', id: addOn._id }, { name: addOn.name });
  return viewOf(saved || addOn);
}

/**
 * The builder's list (services/addOnOps listAddOns) with how many of its places each
 * add-on has used: `members: { taken, max }`, `max` null while it has Cellarion's mark.
 * REST: GET /api/add-ons.
 */
async function listForBuilder(userId) {
  const list = await listAddOns(userId);
  const taken = await placesTaken(list.addOns.map((addOn) => addOn.clientId));
  return {
    ...list,
    addOns: list.addOns.map((addOn) => ({
      ...addOn,
      members: { taken: taken.get(addOn.clientId) || 0, max: addOn.check.isChecked ? null : ADDON_LIMITS.membersUnchecked },
    })),
  };
}

module.exports = { savePage, addPicture, askForCheck, takeBackQuestion, listForBuilder, missingOf };
