/**
 * The whole life of one evening with everything switched on, through the
 * routers against a REAL MongoDB: a group's evening with seats and a line, to
 * which each taster brings a bottle, with a grid, flavours, guesses, prices, a
 * cost, a faulty bottle, somebody on paper, guests and a published write-up.
 * Once scored and once ranked. After each step it is read by everybody there is:
 * the host, the tasters, a guest, who waits, who never answered, whom the host
 * took out, a stranger, whoever has the link of the page, the group, and in the
 * members' own exports.
 *
 * WHY THIS TEST EXISTS:
 * Each part keeps something of its own on the one document a tasting is, and
 * five moments change all of it at once: the results come out, the tasting
 * closes, its guests are deleted, a member's account is erased, and its host's.
 * A part tested alone does not show what another forgets of it there.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its app
 * with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('./notifications', () => ({
  createNotification: jest.fn(async () => {}),
  createNotifications: jest.fn(async () => {}),
}));
jest.mock('./audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}) }));
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');
const { GUEST_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_wholelife');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingWholeLife.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const DAY = 24 * 60 * 60 * 1000;
const TOTAL = 4242;
const START_KEY = 'the-key-of-one-form-01';
// The host's Barolo, Anna's Syrah and the guest's Fiano, which is corked: by whom, and what they gave each.
const PEOPLE = ['host', 'anna', 'ben', 'carla', 'olga'];
const SCORES = { barolo: [95, 94, 93, 80, 81], syrah: [85, 84, 83, 90, 91], fiano: [99, 99, 99, 99, 99] };
// Three have the Barolo before the Syrah; the two who do not put the corked one between them.
const ORDERS = [['barolo', 'syrah', 'fiano'], ['barolo', 'syrah', 'fiano'], ['barolo', 'syrah', 'fiano'], ['syrah', 'fiano', 'barolo'], ['syrah', 'fiano', 'barolo']];
// [average, how many judged it, its place]: of the sound wines alone.
const FIGURES = {
  score: { barolo: [88.6, 5, 1], syrah: [86.6, 5, 2], fiano: [99, 5, null] },
  rank: { barolo: [1.4, 5, 1], syrah: [1.6, 5, 2], fiano: [null, 0, null] },
};

describeWithMongo('an evening with everything switched on (real MongoDB)', () => {
  const { api, call, guestApi, HOST, ANNA, BEN, CARL, OUTSIDER, BOTTLE, openLink, joinGuest, keyedRows, settle, clearTastings } = suite;
  const { page, newGroup, newEvening, crowd } = groupHelpers(suite);

  let Tasting; let TastingGroup; let DiscussionReport; let REGISTRY;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup } = suite.models);
    DiscussionReport = require('../models/DiscussionReport');
    ({ REGISTRY } = require('./userDataRegistry'));
    await TastingGroup.syncIndexes();
    await DiscussionReport.syncIndexes();
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => TastingGroup.deleteMany({}));

  const ok = (res) => { if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`); return res.body; };
  const stored = (id) => Tasting.findById(id).lean();
  const erase = async (user) => { for (const model of [Tasting, TastingGroup]) await REGISTRY.find((entry) => entry.model === model).purge({ userId: String(user) }); };
  const exportOf = async (user) => {
    const fragments = await Promise.all([Tasting, TastingGroup].map((model) => REGISTRY.find((entry) => entry.model === model).exportFragment({ userId: String(user), truncated: {} })));
    return JSON.parse(JSON.stringify(Object.assign({}, ...fragments)));
  };

  test.each(['score', 'rank'])('judged by %s: from the start to the day its host\'s account is gone, everybody reads what is theirs to read and nothing else', async (method) => {
    const ranked = method === 'rank';
    const [noShow] = await crowd(1);
    const group = await newGroup({ joined: [ANNA, BEN, CARL, noShow] });
    const settings = {
      requestKey: START_KEY, mode: 'semi_blind', bring: true, method, seats: 4, date: '2027-01-15T19:00:00.000Z', place: 'Storgatan 5', theme: 'Nebbiolo and friends',
      guessFields: ['country', 'price'], gridFields: ['nose', 'acidity'], drill: true, flavourMode: 'free', currency: 'SEK', showPrices: true, wines: [{ bottleId: String(BOTTLE) }],
    };
    const id = await newEvening(group, HOST, settings);
    // The same start sent again, from a form that never heard the answer.
    expect(ok(await api('POST', '', HOST, { group, ...settings }))).toMatchObject({ already: true, tasting: { id } });

    // ── who comes ──
    const at = (path = '') => `/${id}${path}`;
    const viewOf = async (as) => (await api('GET', at(), as)).body.tasting;
    const rowOf = async (user) => (await stored(id)).tasters.find((row) => String(row.user) === String(user)) || null;
    const respond = (user) => api('POST', at('/respond'), user, { accept: true });
    ok(await respond(ANNA));
    const code = await openLink(id);
    const carla = (await joinGuest(code, 'Carla')).guestKey;
    const olga = ok(await api('POST', at('/paper-tasters'), HOST, { names: ['Olga'] })).tasting.tasters.find((row) => row.paper).id;
    // The four seats are taken: Ben and the guest Dina wait, and the host takes Carl out before he has said anything.
    expect(ok(await respond(BEN)).waiting).toBe(true);
    const dina = (await joinGuest(code, 'Dina')).guestKey;
    ok(await api('DELETE', at(`/tasters/${(await rowOf(CARL))._id}`), HOST));

    // The host puts one step of their own bottle's profile right, which is theirs to have in their export.
    ok(await api('PATCH', at(`/wines/${(await viewOf(HOST)).flight.find((row) => row.hasBottle).id}`), HOST, { answer: { structure: { acidity: 2 } } }));
    const annas = ok(await api('POST', at('/my-wines'), ANNA, { wines: [{ name: 'Annas Syrah' }] })).tasting.myWines[0].id;
    ok(await api('PATCH', at(`/my-wines/${annas}`), ANNA, { answer: { price: 300, country: { name: 'France' } } }));
    ok(await guestApi('POST', at('/my-wines'), carla, { wines: [{ name: 'Carlas Fiano' }] }));
    ok(await api('PATCH', at('/cost'), HOST, { total: TOTAL, people: [{ id: String((await rowOf(ANNA))._id), paid: true }] }));

    /** Everybody who can ask for the evening, by the name they go by here; null for who gets a not-found. */
    const everybody = async () => {
      const asked = {
        host: api('GET', at(), HOST), anna: api('GET', at(), ANNA), ben: api('GET', at(), BEN), carl: api('GET', at(), CARL), noShow: api('GET', at(), noShow), stranger: api('GET', at(), OUTSIDER),
        carla: guestApi('GET', at(), carla), dina: guestApi('GET', at(), dina),
      };
      const answers = await Promise.all(Object.entries(asked).map(async ([name, answer]) => [name, await answer]));
      return Object.fromEntries(answers.map(([name, res]) => [name, res.status === 200 ? res.body.tasting : null]));
    };
    const present = (seen) => Object.keys(seen).filter((name) => seen[name]);
    const text = (value) => JSON.stringify(value);
    const theGroup = async () => ({ host: await page(group, HOST), anna: await page(group, ANNA), ben: await page(group, BEN), carl: await page(group, CARL) });
    const evening = (view) => view.history.rows.find((row) => row.id === id);

    // ── planned ──
    let seen = await everybody();
    expect(present(seen)).toEqual(['host', 'anna', 'ben', 'noShow', 'carla', 'dina']);
    expect(Object.fromEntries(present(seen).map((name) => [name, [seen[name].me.state, seen[name].me.place]]))).toEqual({
      host: ['joined', null], anna: ['joined', null], ben: ['waiting', 1], noShow: ['invited', null], carla: ['joined', null], dina: ['waiting', 2],
    });
    expect(seen.noShow.me.offer).toBe('waiting');
    for (const name of ['anna', 'ben', 'noShow', 'carla', 'dina']) {
      expect([name, seen[name].cost, seen[name].counts.waiting]).toEqual([name, null, undefined]);
      expect(text(seen[name])).not.toContain(String(TOTAL));
    }
    // Who brought which wine the line-up does not say, and the host is not even told what there is.
    expect(text(seen.host)).not.toMatch(/Syrah|Fiano/);
    expect(seen.anna.flight.map((row) => row.wine.name).sort()).toEqual(['Annas Syrah', 'Barolo Cannubi', 'Carlas Fiano']);
    let pages = await theGroup();
    expect(Object.fromEntries(Object.entries(pages).map(([name, view]) => [name, [evening(view).mine, evening(view).canJoin]]))).toEqual({
      host: ['joined', false], anna: ['joined', false], ben: ['waiting', false], carl: [null, false],
    });
    for (const view of Object.values(pages)) expect(text(view)).not.toMatch(/Storgatan|Nebbiolo and|4242|Barolo|Syrah|Fiano|Carla|Olga|Dina|grid|flavour/);
    expect((await exportOf(CARL)).tastings).toEqual([{ name: 'Tuesday Club 1', date: '2027-01-15T19:00:00.000Z', state: 'removed', invitedAt: null }]);
    expect((await exportOf(BEN)).tastings[0]).toMatchObject({ state: 'waiting', placeInLine: 1, seats: 4, group: 'Tuesday Club', cost: null, glasses: null });

    // ── running ──
    ok(await api('POST', at('/start'), HOST));
    const letters = {
      barolo: (await viewOf(HOST)).myWines[0].letter, syrah: (await viewOf(ANNA)).myWines[0].letter, fiano: (await guestApi('GET', at(), carla)).body.tasting.myWines[0].letter,
    };
    const wineIn = Object.fromEntries(Object.entries(letters).map(([wine, letter]) => [letter, wine]));
    // The host gives Ben the chair at the door, past the four there are, and he is at the table at once.
    ok(await api('PUT', at(`/tasters/${(await rowOf(BEN))._id}/seat`), HOST));
    const put = {
      host: (path, body) => api('PUT', at(path), HOST, body), anna: (path, body) => api('PUT', at(path), ANNA, body), ben: (path, body) => api('PUT', at(path), BEN, body),
      carla: (path, body) => guestApi('PUT', at(path), carla, body), olga: (path, body) => api('PUT', at(`${path}?for=${olga}`), HOST, body),
    };
    for (const [i, name] of PEOPLE.entries()) {
      if (ranked) ok(await put[name]('/ranking', { flight: 1, order: ORDERS[i].map((wine) => letters[wine]) }));
      for (const wine of Object.keys(letters)) {
        ok(await put[name](`/entries/${letters[wine]}`, {
          ...(ranked ? {} : { score: SCORES[wine][i] }), note: `${name} wrote of ${wine}`, grid: { nose: `${name} smelled ${wine}`, acidity: i < 3 ? 4 : 5 }, flavours: [`${name} word`, 'shared word'],
          ...(name === 'anna' ? { guess: { country: { name: 'Italy' }, price: 600 } } : {}),
          // What Anna's own bottle cost, which goes with her account later on.
          ...(name === 'ben' && wine === 'syrah' ? { guess: { price: 300 } } : {}),
        }));
      }
    }
    ok(await api('PATCH', at(`/glasses/${letters.fiano}`), HOST, { faulty: true }));
    expect((await stored(id)).scoringBegun).toBe(true);

    seen = await everybody();
    const others = (name) => PEOPLE.filter((one) => one !== name && !(name === 'host' && one === 'olga'));
    for (const name of ['host', 'anna', 'ben', 'carla']) {
      const view = seen[name];
      // Their own entries, whole; of anybody else nothing, but for the host what they typed in for Olga.
      expect([name, view.glasses.map((g) => g.my.note).sort()]).toEqual([name, Object.keys(letters).map((wine) => `${name} wrote of ${wine}`).sort()]);
      for (const one of others(name)) expect([name, one, text(view).includes(`${one} wrote`) || text(view).includes(`${one} smelled`) || text(view).includes(`${one} word`)]).toEqual([name, one, false]);
      // The mark is on its glass, and no letter stands beside a wine but beside their own.
      expect([name, view.glasses.filter((g) => g.faulty).map((g) => g.letter)]).toEqual([name, [letters.fiano]]);
      const own = { host: 'barolo', anna: 'syrah', carla: 'fiano' }[name];
      expect([name, [...new Set(keyedRows(view).map((row) => wineIn[row.letter]))]]).toEqual([name, own ? [own] : []]);
      if (ranked) expect([name, view.glasses.map((g) => [wineIn[g.letter], g.my.rank]).sort()]).toEqual([name, ORDERS[PEOPLE.indexOf(name)].map((wine, i) => [wine, i + 1]).sort()]);
    }
    expect(seen.host.glasses.every((g) => g.paper.length === 1 && g.paper[0].note.startsWith('olga wrote'))).toBe(true);
    // Who has no seat reads nothing of the table.
    for (const name of ['dina', 'noShow']) expect([name, seen[name].glasses, /wrote|smelled|word|"letter"|faulty/.test(text(seen[name]))]).toEqual([name, null, false]);
    expect(seen.dina.me.place).toBe(1);

    // ── the results are out ──
    ok(await api('POST', at('/reveal'), HOST, { all: true }));
    seen = await everybody();
    // Dina's place in the line is gone with the line. The invitation nobody answered opens no table.
    expect(present(seen)).toEqual(['host', 'anna', 'ben', 'noShow', 'carla']);
    expect(seen.noShow).toMatchObject({ glasses: null, stats: null, cost: null, can: { respond: false } });
    expect((await stored(id)).tasters.every((row) => row.waitingSince === null)).toBe(true);
    const figuresIn = (view) => Object.fromEntries(view.glasses.map((g) => [wineIn[g.letter], [g.result.average, g.result.count, g.result.rank]]));
    /** What the whole table made of the evening, as one person reads it: it has to read the same from here to the end. */
    const recordIn = (view) => ({
      figures: figuresIn(view),
      faulty: view.glasses.filter((g) => g.faulty).map((g) => wineIn[g.letter]),
      steps: view.glasses.map((g) => [wineIn[g.letter], g.levels.acidity.counts]).sort(),
      words: view.glasses.map((g) => [wineIn[g.letter], g.flavours.tasters, g.flavours.group.map((word) => [word.name, word.count])]).sort(),
      winner: view.stats.winner && [wineIn[view.stats.winner.first], wineIn[view.stats.winner.second], view.stats.winner.forFirst, view.stats.winner.forSecond, view.stats.winner.clear],
      wines: view.glasses.map((g) => [wineIn[g.letter], g.wine.name]).sort(),
    });
    /** The guessing of the members: their points and what there was to earn, whoever's price is known still. */
    const guessedIn = (view) => Object.fromEntries(view.leaderboard.map((row) => [(view.tasters.find((taster) => taster.id === row.taster) || {}).name, [row.points, row.of]]).filter(([name]) => name === 'Ben' || name === 'Hanna Host'));
    // Hanna brought the Barolo, which leaves her the Syrah to earn on. Ben brought nothing.
    const GUESSED = { 'Hanna Host': [0, 20], Ben: [10, 40] };
    const RECORD = {
      figures: FIGURES[method],
      faulty: ['fiano'],
      steps: ['barolo', 'fiano', 'syrah'].map((wine) => [wine, [0, 0, 0, 3, 2]]),
      words: ['barolo', 'fiano', 'syrah'].map((wine) => [wine, 5, [['shared word', 5]]]),
      winner: ['barolo', 'syrah', 3, 2, false],
      wines: [['barolo', 'Barolo Cannubi'], ['fiano', 'Carlas Fiano'], ['syrah', 'Annas Syrah']],
    };
    for (const name of ['host', 'anna', 'ben', 'carla']) {
      expect([name, recordIn(seen[name])]).toEqual([name, RECORD]);
      expect([name, seen[name].cost.share, seen[name].cost.heads, seen[name].cost.mine]).toEqual([name, 849, 5, { inSplit: true, paid: name === 'anna' }]);
      if (name !== 'host') expect([name, Object.keys(seen[name].cost).sort()]).toEqual([name, ['heads', 'mine', 'share', 'total']]);
      // Nothing to earn on the corked one: the country and the price of the Barolo, the country and the price of the Syrah. Anna, in
      // front, brought the Syrah.
      expect([name, seen[name].leaderboard.map((row) => [row.points, row.of]).sort((a, b) => b[0] - a[0])[0]]).toEqual([name, [20, 20]]);
      expect([name, guessedIn(seen[name])]).toEqual([name, GUESSED]);
    }
    if (ranked) expect(Object.fromEntries(seen.ben.glasses.map((g) => [wineIn[g.letter], g.my.rank]))).toEqual({ barolo: 1, syrah: 2, fiano: null });
    if (ranked) expect(Object.fromEntries(seen.carla.glasses.map((g) => [wineIn[g.letter], g.my.rank]))).toEqual({ barolo: 2, syrah: 1, fiano: null });

    // Anna takes her notes home: of the corked bottle what she wrote, and nothing it was given.
    const { journalEntries } = ok(await api('POST', at('/notes'), ANNA, { save: true }));
    const { pairings } = await suite.models.JournalEntry.findById(journalEntries[0]).lean();
    const lines = Object.fromEntries(pairings.map((line) => [line.wineName, [line.notes, line.grid && line.grid.acidity]]));
    expect(lines).toEqual({
      'Brovia — Barolo Cannubi': [`${ranked ? '#1/2' : '94/100'} — anna wrote of barolo — anna word, shared word`, 4],
      'Annas Syrah': [`${ranked ? '#2/2' : '84/100'} — anna wrote of syrah — anna word, shared word`, 4],
      'Carlas Fiano': ['anna wrote of fiano', null],
    });

    // ── closed, and written about ──
    ok(await api('POST', at('/close'), HOST));
    seen = await everybody();
    expect(present(seen)).toEqual(['host', 'anna', 'ben', 'carla']);
    for (const name of present(seen)) expect([name, recordIn(seen[name]), guessedIn(seen[name])]).toEqual([name, RECORD, GUESSED]);
    expect(await stored(id)).toMatchObject({ status: 'closed', joinOpen: false, keptOut: [], seats: 4, scoringBegun: true, requestKey: START_KEY });
    const { writeup } = ok(await api('PUT', at('/writeup'), HOST, { text: 'By score it was A<B, and nobody minded.', published: true })).tasting;
    const publicPage = async () => (await call('GET', `/api/tasting-writeups/${writeup.token}`)).body.page;
    const open = await publicPage();
    expect(open).toEqual(JSON.parse(JSON.stringify(writeup.page)));
    const [barolo, syrah] = [FIGURES[method].barolo, FIGURES[method].syrah];
    expect(open.wines.map(({ name, faulty, average, count, rank }) => [name, faulty, average, count, rank])).toEqual([
      ['Barolo Cannubi', undefined, ...barolo], ['Annas Syrah', undefined, ...syrah], ['Carlas Fiano', true, null, null, null],
    ]);
    expect(open.text).toBe('By score it was A < B, and nobody minded.');
    // Nobody's name but where a wine is called so, and nothing of the grid, the words, the cost, the prices, the group or the place.
    expect(text({ ...open, name: '', wines: open.wines.map((wine) => ({ ...wine, name: '' })) }))
      .not.toMatch(/Hanna|Anna|Ben|Carla|Olga|Dina|Tuesday|Storgatan|Nebbiolo|wrote|smelled|word|acidity|\b4242\b|\b849\b|\b600\b|\b300\b|SEK|seats|group/);
    ok(await call('POST', `/api/tasting-writeups/${writeup.token}/report`, { body: { reason: 'other', details: 'It says A<B<C, and I was there' } }));
    expect((await DiscussionReport.find({ tasting: id }).lean()).map((row) => row.details)).toEqual(['It says A < B < C, and I was there']);
    expect(seen.carla.writeup).toBeNull();
    expect((await everybody()).carla.writeup).toMatchObject({ token: writeup.token, text: open.text });

    // The group's page reads only a part of each evening, and makes of it what the whole of it says.
    const { closedRecords, closedRecordOf } = require('./tastingView');
    expect(text((await closedRecords(group, [id])).get(id))).toBe(text(closedRecordOf(await stored(id))));
    pages = await theGroup();
    for (const [name, view] of Object.entries(pages)) {
      expect([name, evening(view).winners.map((row) => row.wine.name), view.members.map((row) => [row.name.split(' ')[0], row.tastings]).slice(0, 4).sort()])
        .toEqual([name, ['Barolo Cannubi'], [['Anna', 1], ['Ben', 1], ['Carl', 0], ['Hanna', 1]]]);
      // Best wines are scored ones, and the corked one with its 99 is not among them.
      expect([name, view.best.map((row) => row.wine.name)]).toEqual([name, ranked ? [] : ['Barolo Cannubi', 'Annas Syrah']]);
      expect(view.guessers.find((row) => row.name === 'Anna')).toMatchObject({ points: 20, of: 20 });
      expect(text(view)).not.toMatch(/Storgatan|\b4242\b|\b849\b|wrote|smelled|word|acidity|flavour|grid|Fiano|Carla"|Olga|Dina|waiting/);
    }

    const [hosts, annasOwn] = [(await exportOf(HOST)).tastings[0], (await exportOf(ANNA)).tastings[0]];
    expect(hosts).toMatchObject({
      hostedByMe: true, hostInherited: false, group: 'Tuesday Club', seats: 4, gridFields: ['nose', 'acidity'], drill: true, flavourMode: 'free', method,
      cost: { total: TOTAL, people: 5, share: 849, inSplit: true, paid: false }, writeup: { published: true, text: open.text },
    });
    // The export says of the guessing what the screen and the group say.
    expect([hosts.myGuessing, annasOwn.myGuessing]).toEqual([{ points: 0, of: 20 }, { points: 20, of: 20 }]);
    expect(annasOwn).toMatchObject({ hostedByMe: false, group: 'Tuesday Club', cost: { share: 849, paid: true }, waitingSince: null, placeInLine: null });
    expect(hosts.flight.map((row) => [wineIn[row.letter], row.structure]).sort()).toEqual([['barolo', { acidity: 2 }], ['fiano', undefined], ['syrah', undefined]]);
    expect(annasOwn.flight.some((row) => row.structure)).toBe(false);
    for (const [name, row] of [['host', hosts], ['anna', annasOwn]]) {
      expect([name, row.glasses.filter((g) => g.faulty).map((g) => wineIn[g.letter])]).toEqual([name, ['fiano']]);
      expect([name, row.myEntries.map((entry) => [wineIn[entry.letter], entry.note, entry.grid.nose, entry.flavours[0]]).sort()])
        .toEqual([name, ['barolo', 'fiano', 'syrah'].map((wine) => [wine, `${name} wrote of ${wine}`, `${name} smelled ${wine}`, `${name} word`])]);
      for (const one of PEOPLE.filter((other) => other !== name)) expect([name, one, text(row).includes(`${one} `)]).toEqual([name, one, false]);
      expect(text(row)).not.toContain(writeup.token);
    }

    // ── the guests are deleted ──
    await require('./tastingRetentionJob').runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY });
    seen = await everybody();
    expect(present(seen)).toEqual(['host', 'anna', 'ben']);
    let left = await stored(id);
    expect([left.tasters.length, left.entries.length, left.cost]).toEqual([3, 9, { total: TOTAL, gone: 2 }]);
    expect(text(left).replace('Carlas Fiano', '')).not.toMatch(/Carla|Olga|carla|olga|Dina/);
    for (const name of present(seen)) {
      expect([name, recordIn(seen[name]), guessedIn(seen[name]), seen[name].cost.share]).toEqual([name, RECORD, GUESSED, 849]);
      expect(seen[name].glasses.every((g) => g.scores.length === 3)).toBe(true);
    }
    expect(await publicPage()).toEqual(open);

    // ── a member's account is erased ──
    await erase(ANNA);
    seen = await everybody();
    expect(present(seen)).toEqual(['host', 'ben']);
    left = await stored(id);
    expect([left.tasters.length, left.entries.length, left.cost]).toEqual([2, 6, { total: TOTAL, gone: 3 }]);
    expect(text(left)).not.toMatch(new RegExp(`${ANNA}|anna wrote|anna smelled|anna word`));
    // Her bottle was poured, so it stays; what it cost was hers to know.
    expect(left.wines.find((wine) => wine.label.name === 'Annas Syrah')).toMatchObject({ addedBy: null, broughtBy: null, answer: { price: null, currency: null } });
    for (const name of present(seen)) expect([name, recordIn(seen[name]), guessedIn(seen[name]), seen[name].cost.share]).toEqual([name, RECORD, GUESSED, 849]);
    expect(await publicPage()).toEqual(open);
    pages = await theGroup();
    expect(pages.anna).toBeUndefined();
    expect(pages.ben.guessers.map((row) => [row.name, row.points, row.of])).toEqual([['Ben', 10, 40], ['Hanna Host', 0, 20]]);
    expect(text(pages.ben)).not.toMatch(/"Anna"/);
    expect((await exportOf(ANNA))).toEqual({ tastings: [], tastingGroups: [] });

    // ── and its host's ──
    await erase(HOST);
    await settle();
    seen = await everybody();
    expect(present(seen)).toEqual(['ben']);
    left = await stored(id);
    expect(left).toMatchObject({ host: BEN, hostInherited: true, place: '', cost: { total: null, gone: 0 }, seats: 4, gridFields: ['nose', 'acidity'], flavourMode: 'free' });
    expect([left.writeup, left.requestKey, left.tasters.map((row) => [String(row.user), row.role, row.costPaid, row.costParts])]).toEqual([undefined, undefined, [[String(BEN), 'host', false, null]]]);
    expect(text(left)).not.toMatch(new RegExp(`${HOST}|host wrote|host smelled|host word|Storgatan|A < B`));
    expect([recordIn(seen.ben), guessedIn(seen.ben)]).toEqual([RECORD, { Ben: [10, 40] }]);
    expect(seen.ben).toMatchObject({ me: { role: 'host' }, cost: { total: null, heads: 1 }, writeup: { text: '', published: false } });
    // The page is gone and so is what was reported about it, before the next host writes one of their own.
    expect((await call('GET', `/api/tasting-writeups/${writeup.token}`)).status).toBe(404);
    expect(await DiscussionReport.countDocuments({ tasting: id })).toBe(0);

    // The group went to who has been in it longest, and nobody is credited with an evening they did not host.
    const benPage = await page(group, BEN);
    expect(benPage).toMatchObject({ owner: { name: 'Ben' }, counts: { members: 3, tastings: 1 } });
    expect(evening(benPage)).toMatchObject({ mine: 'joined', host: null, winners: [{ wine: { name: 'Barolo Cannubi' } }] });
    expect(benPage.members.find((row) => row.me)).toMatchObject({ tastings: 1, hosted: 0 });
    expect(text(await TastingGroup.findById(group).lean())).not.toMatch(new RegExp(`${HOST}|${ANNA}`));
    expect((await exportOf(BEN)).tastings[0]).toMatchObject({ hostedByMe: true, hostInherited: true, place: '', cost: null, writeup: { text: '', published: false } });
    expect(await exportOf(HOST)).toEqual({ tastings: [], tastingGroups: [] });
  });
});
