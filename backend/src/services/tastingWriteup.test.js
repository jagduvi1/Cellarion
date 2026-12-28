/**
 * What the page of a write-up holds, and what each person in a tasting may see
 * of it (services/tastingWriteup, and services/tastingView.buildView which hands
 * it out).
 *
 * The promise under test: the page tells what the evening came to and never who
 * was there, and nobody has any of it before the tasting is closed. So the page
 * is read as text, for everything a tasting holds about a person, and made of
 * the very fields the public read selects.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { PAGE_FIELDS, pageOf } = require('./tastingWriteup');
const { buildView, calledIn } = require('./tastingView');
const { MODES } = require('../config/tastings');

const [HOST, ANNA, BEN] = ['aaaaaaaaaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaaaaaaaaaa3'];
const [T_HOST, T_ANNA, T_GUEST, T_BEN] = ['ddddddddddddddddddddddd1', 'ddddddddddddddddddddddd2', 'ddddddddddddddddddddddd3', 'ddddddddddddddddddddddd4'];
const LINK = 'LINKLINKLINKLINKLINKLI';
const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Rioja Gran Reserva'];
const REGISTRY = ['cccccccccccccccccccccc01', 'cccccccccccccccccccccc02', 'cccccccccccccccccccccc03'];

const figures = (average, rank, more = {}) => ({ average, count: 4, spread: 2, low: 61, high: 97, rank, ...more });
/** A closed blind tasting of three wines with frozen figures, everything about its people marked. */
function closed(over = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Barolo night', date: new Date('2026-11-20T19:00:00Z'), startedAt: new Date('2026-11-20T19:10:00Z'), closedAt: new Date('2026-11-21T00:30:00Z'),
    place: 'SECRET place', theme: 'SECRET theme', mode: 'blind', keyHolder: 'host', method: 'score', scale: '100', showPrices: true, currency: 'SEK',
    guessFields: [{ field: 'price', points: 10 }], status: 'closed', version: 9, joinCode: 'SECRETCODESECRETCODESE', joinOpen: false,
    wines: NAMES.map((name, i) => ({
      _id: `bbbbbbbbbbbbbbbbbbbbbbb${i + 1}`, pick: `SECRET pick ${i}`, flight: i === 2 ? 2 : 1, letter: 'CAB'[i], bag: i + 1, wineDefinition: REGISTRY[i], bottle: 'SECRET bottle', addedBy: ANNA, broughtBy: T_ANNA,
      label: { name: `${name} (label)`, producer: 'From the label', vintage: '2016', type: 'red' }, answer: { price: 4321, currency: 'SEK', producer: 'SECRET answer' },
      revealedAt: new Date(), result: [figures(88, 2), figures(91, 1, { spread: 5 }), figures(80, 3)][i],
    })),
    tasters: [
      { _id: T_HOST, user: HOST, role: 'host', state: 'joined' }, { _id: T_ANNA, user: ANNA, role: 'taster', state: 'joined' },
      { _id: T_GUEST, user: null, guestName: 'SECRET guest', guestKeyHash: 'SECRET hash', role: 'taster', state: 'joined' }, { _id: T_BEN, user: BEN, role: 'taster', state: 'invited' },
    ],
    entries: [{ taster: T_ANNA, wine: 'bbbbbbbbbbbbbbbbbbbbbbb1', score: 61, scale: '100', normalized: 22, note: 'SECRET note', guess: { price: 1234, producer: 'SECRET guess' } }],
    headToHead: null, bestValue: 'A',
    writeup: { text: 'C was the surprise.', token: LINK, publishedAt: new Date('2026-11-22T10:00:00Z'), editedAt: new Date('2026-11-22T09:00:00Z'), takenDownAt: null },
    ...over,
  };
}
const open = new Map([[REGISTRY[0], { _id: REGISTRY[0], name: NAMES[0], producer: 'Brovia', type: 'red' }], [REGISTRY[1], { _id: REGISTRY[1], name: NAMES[1], producer: 'Dauvissat', type: 'white' }]]);
const named = (wine) => calledIn({ is: wine }, open);
const ctx = () => ({ names: new Map([[HOST, 'SECRET Hanna'], [ANNA, 'SECRET Anna'], [BEN, 'SECRET Ben']]), wines: open, askDrunk: new Set() });
const viewFor = (tasting, tasterId) => buildView(tasting, tasting.tasters.find((row) => row._id === tasterId), ctx());

/** The document as the public read gets it: PAGE_FIELDS selected, as MongoDB selects them. */
function selected(doc) {
  const out = { _id: doc._id };
  for (const path of PAGE_FIELDS.split(' ')) {
    const [head, field] = path.split('.');
    if (doc[head] === undefined) continue;
    if (!field) out[head] = doc[head];
    else if (Array.isArray(doc[head])) out[head] = doc[head].map((row, i) => ({ ...(out[head] || [])[i], [field]: row[field] }));
    else out[head] = { ...out[head], [field]: doc[head][field] };
  }
  return out;
}

describe('the page', () => {
  test('holds the name, the day, how it was held, the text and the wines with the group\'s figures, and nothing else', () => {
    const page = pageOf(selected(closed()), named);
    expect(Object.keys(page).sort()).toEqual(['date', 'method', 'mode', 'name', 'scale', 'text', 'wines']);
    for (const wine of page.wines) {
      expect(Object.keys(wine).sort()).toEqual(['average', 'count', 'flight', 'letter', 'mostDivisive', 'name', 'producer', 'rank', 'vintage', 'wineId']);
    }
    expect(page).toMatchObject({ name: 'Barolo night', date: new Date('2026-11-20T19:00:00Z'), mode: 'blind', method: 'score', scale: '100', text: 'C was the surprise.' });
  });

  test('says nothing of a person, a price, the place, the theme or a link, whether it is read for the public or for the host', () => {
    for (const doc of [selected(closed()), closed()]) {
      const sent = JSON.stringify(pageOf(doc, named));
      expect(sent).not.toMatch(/SECRET|4321|1234|SEK|"low"|"high"|"spread"|\b61\b|\b97\b/);
      for (const id of [HOST, ANNA, BEN, T_HOST, T_ANNA, T_GUEST, LINK, 'bbbbbbbbbbbbbbbbbbbbbbb1', 'eeeeeeeeeeeeeeeeeeeeeeee']) expect(sent).not.toContain(id);
    }
    // The public read does not even ask for them.
    expect(PAGE_FIELDS).not.toMatch(/tasters|entries|host|place|theme|join|answer|bottle|addedBy|broughtBy|token|pick/);
  });

  test('with everything a tasting can have switched on it holds no grid, no flavour, no cost, no seat and no group, whether it is read for the public or for the host', () => {
    const full = closed({
      group: 'SECRET group', gridFields: ['nose', 'acidity'], drill: true, flavourMode: 'free', seats: 7777, scoringBegun: true, requestKey: 'SECRET key', cost: { total: 8888, gone: 3 },
    });
    full.wines.forEach((wine) => {
      wine.answer.structure = { source: 'ai', acidity: { level: 5, from: 4, to: 5 } };
      Object.assign(wine.result, { levels: { acidity: [0, 0, 0, 1, 3] }, flavours: [{ name: 'SECRET word', count: 3 }], flavourTasters: 4 });
    });
    full.entries = full.entries.map((entry) => ({ ...entry, grid: { nose: 'SECRET nose', acidity: 5 }, flavours: [{ name: 'SECRET word' }] }));
    full.tasters = full.tasters.map((row) => ({ ...row, costParts: 1, costPaid: true, waitingSince: new Date('2026-11-01T10:00:00Z') }));
    const plain = pageOf(selected(closed()), named);
    for (const doc of [selected(full), full]) {
      expect(pageOf(doc, named)).toEqual(plain);
      expect(JSON.stringify(pageOf(doc, named))).not.toMatch(/SECRET|7777|8888|nose|acidity|grid|levels|flavour|cost|seats|group|drill|waiting/i);
    }
    expect(PAGE_FIELDS).not.toMatch(/grid|flavour|drill|cost|seats|group|waiting|keptOut|requestKey/);
  });

  test('a wine from a faulty bottle stands last, is said to be one, and has no figure beside its producer\'s name', () => {
    const doc = closed();
    // The best by its average and the one the table agreed least on, were it counted.
    Object.assign(doc.wines[1], { faulty: true, result: figures(97, null, { spread: 9 }) });
    doc.wines[0].result.rank = 1;
    doc.wines[2].result.rank = 2;
    for (const read of [selected(doc), doc]) {
      const { wines } = pageOf(read, named);
      expect(wines.map((wine) => [wine.letter, wine.faulty, wine.rank, wine.average, wine.count, wine.mostDivisive])).toEqual([
        ['C', undefined, 1, 88, 4, false], ['B', undefined, 2, 80, 4, false], ['A', true, null, null, null, false],
      ]);
      expect(JSON.stringify(wines)).not.toContain('97');
    }
    // Behind a wine nobody judged, too; and in its own flight where the flights are ranked one by one.
    doc.wines[2].result = figures(null, null, { count: 0 });
    expect(pageOf(doc, named).wines.map((wine) => wine.letter)).toEqual(['C', 'B', 'A']);
    const flights = closed({ method: 'rank' });
    flights.wines.forEach((wine, i) => { wine.result = [figures(null, null, { count: 0 }), figures(1, 1), figures(1, 1)][i]; });
    flights.wines[0].faulty = true;
    expect(pageOf(flights, named).wines.map((wine) => [wine.flight, wine.letter, wine.faulty])).toEqual([[1, 'A', undefined], [1, 'C', true], [2, 'B', undefined]]);
  });

  test('each wine keeps its own figures, best first', () => {
    const page = pageOf(selected(closed()), named);
    expect(page.wines.map((wine) => [wine.letter, wine.rank, wine.average, wine.count, wine.mostDivisive])).toEqual([['A', 1, 91, 4, true], ['C', 2, 88, 4, false], ['B', 3, 80, 4, false]]);
    // Nobody judged these: last, by letter, without a place.
    const none = closed();
    none.wines.forEach((wine) => { wine.result = { average: null, count: 0, spread: null, low: null, high: null, rank: null }; });
    expect(pageOf(none, named).wines.map((wine) => [wine.letter, wine.rank, wine.average])).toEqual([['A', null, null], ['B', null, null], ['C', null, null]]);
  });

  test('an average that is one taster\'s own score is not told', () => {
    const doc = closed();
    doc.wines[1].result = figures(97, 1, { count: 1, spread: null });
    expect(pageOf(doc, named).wines[0]).toMatchObject({ letter: 'A', rank: 1, average: null, count: 1 });
  });

  test('where one person alone ranked the wines, the places are that person\'s own ranking, and none is told', () => {
    const doc = closed({ method: 'rank' });
    doc.wines.forEach((wine, i) => { Object.assign(wine, { flight: 1, result: { average: [1, 2, 3][i], count: 1, spread: null, low: [1, 2, 3][i], high: [1, 2, 3][i], rank: [1, 2, 3][i] } }); });
    // C, A, B is what they ranked; the page has them by letter.
    expect(pageOf(selected(doc), named).wines.map((wine) => [wine.letter, wine.rank, wine.average, wine.count])).toEqual([['A', null, null, 1], ['B', null, null, 1], ['C', null, null, 1]]);
    // A bottle that came late and one person placed: it stands last in its flight, without what they gave it.
    doc.wines[0].result = figures(1.5, 1);
    doc.wines[1].result = figures(1.75, 2);
    expect(pageOf(doc, named).wines.map((wine) => [wine.letter, wine.rank, wine.average])).toEqual([['C', 1, 1.5], ['A', 2, 1.75], ['B', null, null]]);
  });

  test('and it leaves no gap that says where that person put it: the others are placed among themselves, flight by flight', () => {
    const doc = closed({ method: 'rank' });
    const lone = (place) => ({ average: place, count: 1, spread: null, low: place, high: place, rank: place });
    // The late bottle C came first for the only one who placed it, so the table's best stands second in the figures.
    const [c, a, b] = doc.wines;
    Object.assign(c, { flight: 1, result: lone(1) });
    Object.assign(a, { flight: 1, result: figures(1.25, 2) });
    Object.assign(b, { flight: 1, result: figures(2.25, 3) });
    expect(pageOf(selected(doc), named).wines.map((wine) => [wine.letter, wine.rank, wine.average, wine.count])).toEqual([['A', 1, 1.25, 4], ['B', 2, 2.25, 4], ['C', null, null, 1]]);
    // Two that share a place still do, and another flight has places of its own.
    b.result = figures(1.25, 2);
    const other = { ...a, _id: 'bbbbbbbbbbbbbbbbbbbbbbb4', letter: 'D', flight: 2, result: figures(1.5, 1) };
    expect(pageOf({ ...doc, wines: [c, a, b, other] }, named).wines.map((wine) => [wine.letter, wine.rank])).toEqual([['A', 1], ['B', 1], ['C', null], ['D', 1]]);
  });

  test('a wine nobody may open is named from the label kept with the tasting, and gets no link', () => {
    const [best, , last] = pageOf(selected(closed()), named).wines;
    expect(best).toMatchObject({ name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2016', wineId: REGISTRY[1] });
    expect(last).toMatchObject({ name: 'Rioja Gran Reserva (label)', producer: 'From the label', vintage: '2016', wineId: null });
  });

  test('where the wines were ranked it goes flight by flight, with average ranks and no scale; with one flight no flight is named', () => {
    const doc = closed({ method: 'rank' });
    doc.wines.forEach((wine, i) => { wine.result = [figures(1.75, 2), figures(1.25, 1), figures(1, 1)][i]; });
    const page = pageOf(selected(doc), named);
    expect(page).toMatchObject({ method: 'rank', scale: null });
    expect(page.wines.map((wine) => [wine.flight, wine.letter, wine.rank, wine.average])).toEqual([[1, 'A', 1, 1.25], [1, 'C', 2, 1.75], [2, 'B', 1, 1]]);
    doc.wines[2].flight = 1;
    expect(pageOf(doc, named).wines.map((wine) => wine.flight)).toEqual([null, null, null]);
    // Scored flights are one order, and name none either.
    expect(pageOf(closed(), named).wines.map((wine) => wine.flight)).toEqual([null, null, null]);
  });

  test('a tasting without a date has the day it was held; one that was never held the day it was closed', () => {
    expect(pageOf(selected(closed({ date: null })), named).date).toEqual(new Date('2026-11-20T19:10:00Z'));
    expect(pageOf(selected(closed({ date: null, startedAt: null })), named).date).toEqual(new Date('2026-11-21T00:30:00Z'));
  });
});

describe('who sees what of a write-up', () => {
  test('before the close nobody has one, in any mode and whatever the document holds, and no wine is told through it', () => {
    for (const mode of MODES) {
      for (const status of ['planned', 'running', 'revealed']) {
        const tasting = closed({ mode, status, wines: closed().wines.map((wine) => ({ ...wine, revealedAt: null, result: null })) });
        for (const taster of [T_HOST, T_ANNA, T_GUEST, T_BEN]) {
          const view = viewFor(tasting, taster);
          expect([mode, status, taster, view.writeup, view.can.writeup, view.can.publish]).toEqual([mode, status, taster, null, false, false]);
        }
      }
    }
  });

  test('a draft is its host\'s alone, and so is one that was taken down', () => {
    for (const more of [{}, { takenDownAt: new Date('2026-11-23T10:00:00Z') }]) {
      const tasting = closed({ writeup: { ...closed().writeup, token: null, publishedAt: null, ...more } });
      expect(viewFor(tasting, T_HOST).writeup).toMatchObject({ text: 'C was the surprise.', published: false, token: null, takenDown: Boolean(more.takenDownAt) });
      for (const taster of [T_ANNA, T_GUEST, T_BEN]) {
        expect(viewFor(tasting, taster).writeup).toBeNull();
        expect(JSON.stringify(viewFor(tasting, taster))).not.toContain('surprise');
      }
    }
  });

  test('once it is published a taster and a guest get the link and the text, one who is only invited gets nothing', () => {
    const tasting = closed();
    for (const taster of [T_ANNA, T_GUEST]) {
      expect(viewFor(tasting, taster).writeup).toEqual({ published: true, token: LINK, publishedAt: tasting.writeup.publishedAt, text: 'C was the surprise.' });
      expect(viewFor(tasting, taster).can).toMatchObject({ writeup: false, publish: false });
    }
    expect(viewFor(tasting, T_BEN).writeup).toBeNull();
    expect(JSON.stringify(viewFor(tasting, T_BEN))).not.toContain(LINK);
  });

  test('the host\'s preview is the page, before a word is written and after', () => {
    for (const writeup of [closed().writeup, undefined]) {
      const tasting = closed({ writeup });
      const view = viewFor(tasting, T_HOST);
      expect(view.writeup.page).toEqual(pageOf(selected(tasting), named));
      expect(view.can.writeup).toBe(true);
    }
    expect(viewFor(closed({ writeup: undefined }), T_HOST).writeup).toMatchObject({ text: '', published: false, token: null, publishedAt: null, editedAt: null, takenDown: false });
  });

  test('it can be published while it is not, and after a take-down once its text has changed; a tasting without wines has none', () => {
    const can = (writeup) => viewFor(closed({ writeup }), T_HOST).can.publish;
    const taken = new Date('2026-11-23T10:00:00Z');
    expect(can(undefined)).toBe(true);
    expect(can({ text: 'x', token: LINK })).toBe(false);
    expect(can({ text: 'x', token: null, takenDownAt: taken })).toBe(false);
    expect(can({ text: 'x', token: null, takenDownAt: taken, editedAt: new Date(taken - 1) })).toBe(false);
    expect(can({ text: 'x', token: null, takenDownAt: taken, editedAt: new Date(+taken + 1) })).toBe(true);
    const empty = viewFor(closed({ wines: [], writeup: undefined }), T_HOST);
    expect([empty.writeup, empty.can.writeup, empty.can.publish]).toEqual([null, false, false]);
  });
});
