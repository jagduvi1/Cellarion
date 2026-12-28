/**
 * A wine named shortly, as a wine list does, against the registry's rows.
 *
 * WHY THIS TEST EXISTS:
 * The answer is read aloud at a table. A wine the member owns that comes back as
 * "not known" makes the advice useless, and another wine told as "probably this
 * one" makes it wrong: the house next door, a ripeness nobody named, the other
 * number of a producer who numbers his wines.
 */
const { readShortName, meantBy } = require('./shortWineName');

const wine = (producer, name, over = {}) => ({ producer, name, type: 'red', country: { name: 'Italy' }, region: { name: 'Piedmont' }, grapes: [], ...over });
const grape = (...names) => names.map((name) => ({ name }));
const label = (one) => one && `${one.producer} / ${one.name}`;
const ask = (producer, name, wines, over = {}) => {
  const { wine: meant, candidates } = meantBy(wines, readShortName({ producer, name, ...over }));
  return { meant: label(meant), candidates: candidates.map(label) };
};

const ALBE = wine('G.D. Vajra', 'Barolo Albe', { appellation: 'Barolo', grapes: grape('Nebbiolo') });
const CHINATO = wine('G.D. Vajra', 'Barolo Chinato', { appellation: 'Barolo Chinato', type: 'dessert', colour: 'red' });
const FRANCE = { country: { name: 'France' }, region: { name: 'Provence' } };
const BANDOL = wine('Domaine Tempier', 'Bandol', { ...FRANCE, appellation: 'Bandol' });
const BANDOL_ROSE = wine('Domaine Tempier', 'Bandol Rosé', { ...FRANCE, appellation: 'Bandol', type: 'rosé' });

test.each([
  ['a producer without the first name', ['Vajra', 'Barolo Albe'], [CHINATO, ALBE], ALBE],
  ['a colour that the registry leaves out', ['Domaine Tempier', 'Bandol Rouge'], [BANDOL_ROSE, BANDOL], BANDOL],
  ['a colour that is only in the type', ['Tempier', 'Bandol', { type: 'rosé' }], [BANDOL, BANDOL_ROSE], BANDOL_ROSE],
  ['the words in another order, with a slip of the pen', ['Vajrra', 'Albe, Barolo 2019'], [ALBE], ALBE],
  ['a grape and a place the registry adds', ['Penfolds', 'Bin 389'], [
    wine('Penfolds', 'Bin 128 Shiraz', { grapes: grape('Syrah') }),
    wine('Penfolds', 'Bin 389 Cabernet Sauvignon South Australia', { grapes: grape('Cabernet Sauvignon'), region: { name: 'South Australia' } }),
  ], { producer: 'Penfolds', name: 'Bin 389 Cabernet Sauvignon South Australia' }],
  ['the plain wine before the one with a vineyard', ['Vajra', 'Barolo'], [wine('G.D. Vajra', 'Barolo Ravera', { appellation: 'Barolo' }), wine('G.D. Vajra', 'Barolo')], { producer: 'G.D. Vajra', name: 'Barolo' }],
  ['a famous wine without its producer', ['', 'Sassicaia'], [wine('Tenuta San Guido', 'Sassicaia', { appellation: 'Bolgheri Sassicaia' }), wine('Tenuta San Guido', 'Guidalberto')], { producer: 'Tenuta San Guido', name: 'Sassicaia' }],
])('%s', (_, [producer, name, over], wines, expected) => {
  expect(ask(producer, name, wines, over)).toEqual({ meant: label(expected), candidates: [] });
});

test('a vineyard or a ripeness nobody named is asked about, never told', () => {
  const ravera = wine('G.D. Vajra', 'Barolo Ravera', { appellation: 'Barolo' });
  expect(ask('Vajra', 'Barolo', [ravera])).toEqual({ meant: null, candidates: [label(ravera)] });
  const sweet = wine('Dr. Loosen', 'Riesling Beerenauslese', { classification: 'Beerenauslese', type: 'dessert', country: { name: 'Germany' }, grapes: grape('Riesling') });
  expect(ask('Loosen', 'Riesling', [sweet])).toEqual({ meant: null, candidates: [label(sweet)] });
});

test('the same name from another appellation is asked about, from a wider one it is the wine', () => {
  const crais = wine('Domaine Exemple', 'Les Crais', { ...FRANCE, appellation: 'Fixin' });
  expect(ask('Exemple', 'Les Crais', [crais], { appellation: 'Marsannay' })).toEqual({ meant: null, candidates: [label(crais)] });
  expect(ask('Exemple', 'Les Crais', [crais], { appellation: 'Fixin Premier Cru' }).meant).toBe(label(crais));
});

test('two wines that are equally close are both named', () => {
  const [a, b] = [wine('Paolo Scavino', 'Barolo'), wine('Enrico Scavino', 'Barolo')];
  expect(ask('Scavino', 'Barolo', [a, b])).toEqual({ meant: null, candidates: [label(a), label(b)] });
});

test('a house of exactly that name is meant before one that only shares it, also when its wine is not known', () => {
  const olivier = wine('Olivier Leflaive', 'Puligny-Montrachet', FRANCE);
  expect(ask('Leflaive', 'Puligny-Montrachet', [olivier]).meant).toBe(label(olivier));
  expect(ask('Leflaive', 'Puligny-Montrachet', [olivier, wine('Domaine Leflaive', 'Puligny-Montrachet Clavoillon', FRANCE)]).meant).toBeNull();
});

test('another colour, country or number is another wine', () => {
  expect(ask('Vajra', 'Barolo Albe', [ALBE], { type: 'white' })).toEqual({ meant: null, candidates: [] });
  expect(ask('Vajra', 'Barolo Albe', [ALBE], { country: 'France' })).toEqual({ meant: null, candidates: [] });
  expect(ask('Vajra', 'Barolo Albe', [ALBE], { country: 'Italia' }).meant).toBe(label(ALBE));
  expect(ask('Penfolds', 'Bin 389', [wine('Penfolds', 'Bin 398')])).toEqual({ meant: null, candidates: [] });
});

test('the colour of a grape stays with the grape', () => {
  const pinots = [wine('Trimbach', 'Pinot Gris', { type: 'white', grapes: grape('Pinot Gris') }), wine('Trimbach', 'Pinot Noir', { grapes: grape('Pinot Noir') })];
  expect(ask('Trimbach', 'Pinot Blanc', pinots)).toEqual({ meant: null, candidates: [] });
});

test('a place alone names no wine, and neither do words that say nothing', () => {
  const wines = [ALBE, wine('Marchesi di Barolo', 'Barolo', { appellation: 'Barolo' }), wine('Bartolo Mascarello', 'Barolo', { appellation: 'Barolo' })];
  expect(ask('', 'Barolo', wines)).toEqual({ meant: null, candidates: [] });
  expect(readShortName({ producer: 'Domaine', name: 'Rouge 2019' })).toBeNull();
});
