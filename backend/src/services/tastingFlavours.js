/**
 * The flavours of a glass: the words a taster gives a wine, where the host
 * asks for them (config/tastings FLAVOUR_MODES).
 *
 * Until its reveal a taster's words are theirs alone: nobody is sent another
 * one's, how many there are, or that there are any, but for the host what they
 * typed in for a taster on paper. From then on everyone reads
 * everybody's beside their notes, and the group's: the words at least two of
 * them chose, so that one person's free text is never shown, or kept, as the
 * group's. That is also what a closing freezes, as a count with nobody by it.
 *
 * Beside them a member reads the wine's own tasting profile. It is read live and
 * never copied into the tasting, so one that is corrected or held back is so
 * here too; and it says what the wine is, so services/tastingView looks it up
 * for revealed wines alone.
 *
 * Pure. Read by services/tastingEntryOps (the words being saved), tastingOps
 * (what a closing freezes), tastingView (who reads what of them) and
 * tastingErasure (a member's export).
 */
const { cleanFlavour, flavourId, overlaps } = require('../utils/flavourText');
const { freshLocalized } = require('../utils/profileLanguage');
const { LIMITS, FLAVOUR_GROUP } = require('../config/tastings');

const fail = (message) => ({ error: message });
const wordOut = ({ name, key }) => ({ name, ...(key ? { key } : {}) });
const smaller = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** An entry's words as they are sent; an entry from before there were any reads as one without. */
const flavoursOf = (entry) => (entry?.flavours || []).map(wordOut);

/**
 * The words a taster sent for a glass, checked: text, or { name }, each once,
 * in their own spelling. null or an empty list clears them. A `key` is the
 * server's to set, so one that was sent along is dropped.
 * → { flavours: [{ name }] } | { error }
 */
function parseFlavours(raw) {
  if (raw === null) return { flavours: [] };
  if (!Array.isArray(raw)) return fail('flavours must be a list');
  if (raw.length > LIMITS.flavours) return fail(`flavours: at most ${LIMITS.flavours} for a glass`);
  const words = new Map();
  for (const item of raw) {
    const read = cleanFlavour(item && typeof item === 'object' ? item.name : item);
    if (read.error) return fail(`flavours: ${read.error}`);
    const id = flavourId(read);
    if (!words.has(id)) words.set(id, { name: read.name });
  }
  return { flavours: [...words.values()] };
}

// More words than anybody gives one glass and takes back before it is sent.
const SHOWN_READ = 100;

/**
 * The words a screen sent, when it says which it has had for the glass (`shown`,
 * names: what it was showing, and what was given on it since). A list is sent
 * whole, and a word another screen of the same taster or an assistant saved
 * meanwhile is not in it because nobody there knew of it, not because it was
 * taken away: such a word of `stored` stays, in front. Where that makes too many,
 * the last ones sent find no room: a ninth word takes nobody's place.
 * → the list to store
 */
function withUnseen(stored, sent, shown) {
  const names = (Array.isArray(shown) ? shown.slice(0, SHOWN_READ) : []).map((name) => cleanFlavour(name)).filter(({ name }) => name);
  const known = new Set([...names, ...sent].map(flavourId));
  const unseen = (stored || []).filter((word) => !known.has(flavourId(word)));
  return unseen.length ? [...unseen, ...sent].slice(0, LIMITS.flavours) : sent;
}

/** Are these the same words, spelled the same and in the same order? */
const sameFlavours = (a, b) => (a || []).length === (b || []).length && (a || []).every(({ name }, i) => name === b[i].name);

// ── The group's ─────────────────────────────────────────────────────────────

/**
 * How many tasters gave a wine each word. `entries` are all of that one wine;
 * one with a word in it is one taster, who counts once for each. A word goes by
 * the spelling most of them used.
 * → { tasters, words: [{ name, key?, count }] }, most first
 */
function tallyFlavours(entries) {
  const words = new Map();
  let tasters = 0;
  for (const { flavours } of entries) {
    if (!flavours || !flavours.length) continue;
    tasters++;
    for (const [id, word] of new Map(flavours.map((one) => [flavourId(one), one]))) {
      if (!words.has(id)) words.set(id, { key: word.key, count: 0, spelled: new Map() });
      const row = words.get(id);
      row.count++;
      row.spelled.set(word.name, (row.spelled.get(word.name) || 0) + 1);
    }
  }
  const spelling = (spelled) => [...spelled].sort(([a, n], [b, m]) => m - n || smaller(a, b))[0][0];
  return {
    tasters,
    words: [...words.values()]
      .map(({ key, count, spelled }) => ({ ...wordOut({ name: spelling(spelled), key }), count }))
      .sort((a, b) => b.count - a.count || smaller(a.name, b.name)),
  };
}

/** Of a tally the words that are the group's, the first `max` of them. */
const groupWords = ({ words }, max = FLAVOUR_GROUP.kept) => words.filter(({ count }) => count >= FLAVOUR_GROUP.minTasters).slice(0, max);

/** What a closing keeps of a wine's words, in its `result` (tastingOps resultWrites). */
function flavourRecord(entriesOfWine) {
  const tally = tallyFlavours(entriesOfWine);
  return { flavours: groupWords(tally), flavourTasters: tally.tasters };
}

// ── The wine's own profile ──────────────────────────────────────────────────

/**
 * The flavours of a registry wine's tasting profile, where it has one that is
 * published. `name` is the word in the language the profile is shown in, while
 * that copy is fresh and has a word for each (utils/profileLanguage), and `en`
 * the English one, which is what assistants read.
 * → { source: 'ai' | 'curator', lang, words: [{ name, en }] } | null
 */
function profileFlavours(wine) {
  const profile = wine?.aiProfile;
  if (typeof profile?.description !== 'string' || !profile.description.trim() || profile.heldAt) return null;
  const words = (profile.flavors || []).filter((word) => typeof word === 'string' && word.trim());
  if (!words.length) return null;
  const copy = freshLocalized(profile);
  const translated = copy && Array.isArray(copy.flavors) && copy.flavors.length === words.length && copy.flavors.every((word) => typeof word === 'string' && word.trim())
    ? copy.flavors
    : null;
  return {
    source: profile.source === 'curator' ? 'curator' : 'ai',
    lang: translated ? copy.lang : 'en',
    words: words.map((en, i) => ({ name: translated ? translated[i] : en, en })),
  };
}

/**
 * What a revealed wine's glass says of its flavours, for one taster: `mine` is
 * their entry, `profile` what profileFlavours made of the wine, or null where
 * they are not to read it. In a closed tasting the group's words are the ones
 * that were frozen, which stay when a taster's own go.
 *
 * A profile's word has the count of the group's word nearest to it, so that
 * "dark cherry" says how many wrote "cherry". From the group's words only: a
 * count that went with one guest would change the row after the evening.
 * → { tasters, group: [{ name, key?, count, mine }], mine: [{ name, key?, count }],
 *     profile: null | { source, lang, words: [{ name, en?, count, mine }] } },
 * `en` where the word is shown in another language; null where nobody gave the
 * wine a word
 */
function flavoursOut(wine, entriesOfWine, mine, profile) {
  const now = tallyFlavours(entriesOfWine);
  const { flavours: frozen, flavourTasters } = wine.result || {};
  const tasters = Array.isArray(frozen) ? flavourTasters ?? now.tasters : now.tasters;
  if (!tasters) return null;
  const group = Array.isArray(frozen) ? frozen : groupWords(now);
  const own = flavoursOf(mine);
  const ownIds = new Set(own.map(flavourId));
  const countOf = new Map([...now.words, ...group].map((word) => [flavourId(word), word.count]));
  const near = (word, { name, en }) => overlaps(word.name, en) || overlaps(word.name, name);
  return {
    tasters,
    group: group.slice(0, FLAVOUR_GROUP.shown).map((word) => ({ ...wordOut(word), count: word.count, mine: ownIds.has(flavourId(word)) })),
    mine: own.map((word) => ({ ...word, count: countOf.get(flavourId(word)) })),
    profile: profile && {
      source: profile.source,
      lang: profile.lang,
      words: profile.words.map((word) => ({
        name: word.name,
        ...(word.en === word.name ? {} : { en: word.en }),
        count: Math.max(0, ...group.filter((one) => near(one, word)).map((one) => one.count)),
        mine: own.some((one) => near(one, word)),
      })),
    },
  };
}

/** As many of these words, in their order and whole, as `room` characters hold: "cherry, våt ull". Behind a note in a journal line. */
function fitWords(names, room) {
  let line = '';
  for (const name of names) {
    const longer = line ? `${line}, ${name}` : name;
    if (longer.length <= room) line = longer;
  }
  return line;
}

module.exports = { flavoursOf, parseFlavours, withUnseen, sameFlavours, tallyFlavours, groupWords, flavourRecord, profileFlavours, flavoursOut, fitWords };
