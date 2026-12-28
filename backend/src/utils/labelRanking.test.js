/**
 * What a label's loose lines are read as, and which wine they name
 * (utils/labelRanking).
 *
 * WHY THIS TEST EXISTS:
 * "Sure" is answered with what a member has of the wine, so it must not be said
 * lightly: a sister wine, a word beside the name that the wine does not have,
 * a colour or a tier the label prints and the wine is not, and two rows of one
 * wine all have to end in a question. Each limit of it has a case just below
 * it here. And a label can hold anything, so what is read of it, and how long
 * it is worked on, is bounded here and not by who sends it.
 */
const {
  LIMITS, SURE, readLabel, compare, isSure, judge, speaksAgainst, namedOutright, closestByWords, _internal: { printed },
} = require('./labelRanking');

const wine = (producer, name, { appellation = '', region = '', country = '', grapes = '', type = 'red', ...stored } = {}) => ({
  id: `${producer}/${name}`, producer, name, appellation, regionName: region, countryName: country, grapeNames: grapes, type, ...stored,
});
const BORDEAUX = { region: 'Bordeaux', country: 'France', grapes: 'Cabernet Sauvignon, Merlot' };
const lynch = wine('Château Lynch-Bages', 'Château Lynch-Bages', { appellation: 'Pauillac', ...BORDEAUX });
const echo = wine('Château Lynch-Bages', 'Echo de Lynch-Bages', { appellation: 'Pauillac', ...BORDEAUX });
const margaux = wine('Château Margaux', 'Château Margaux', { appellation: 'Margaux', ...BORDEAUX });
const pauillac = wine('Baron Exemple', 'Pauillac', { appellation: 'Pauillac', ...BORDEAUX });
const PIEDMONT = { region: 'Piedmont', country: 'Italy', grapes: 'Nebbiolo' };
const barolo = wine('Elvio Cogno', 'Barolo', { appellation: 'Barolo', ...PIEDMONT });
const ravera = wine('Elvio Cogno', 'Barolo Ravera', { appellation: 'Barolo', ...PIEDMONT });
const EVERY = [lynch, echo, margaux, pauillac, barolo, ravera];

const LYNCH = [
  'GRAND CRU CLASSÉ', 'CHÂTEAU', 'LYNCH-BAGES', 'PAUILLAC', 'APPELLATION PAUILLAC CONTRÔLÉE', '2015',
  'MIS EN BOUTEILLE AU CHATEAU', '13% vol. 750 ml',
];
const answerOf = (lines, wines = EVERY) => {
  const { ranked, ahead } = judge(wines, readLabel(lines));
  return { sure: ahead && isSure(ranked[0]), ids: ranked.map((r) => r.wine.id) };
};

describe('what is read', () => {
  test('only the lines that can name a wine are searched, each as a query, the shortest first', () => {
    const { queries, vintage } = readLabel(LYNCH);
    // "Grand cru classé" and "château" are too common to find a wine by.
    expect(queries).toEqual(['pauillac', 'lynch bages']);
    expect(vintage).toBe('2015');
  });

  test('scraps of two or three letters do not keep a name from being searched, and are searched when there is room', () => {
    const scraps = ['abc', 'bcd', 'cdf', 'dfg', 'fgh', 'ghj', 'hjk', 'jkl', 'klm', 'lmn', 'mnp', 'npq'];
    expect(readLabel([...scraps, 'MEERLUST', 'RUBICON']).queries).toEqual(['rubicon', 'meerlust', ...scraps.slice(0, LIMITS.queries - 2)]);
    expect(readLabel(['OTT', 'BANDOL']).queries).toEqual(['bandol', 'ott']);
  });

  test('the text of the law is dropped also when it is misread, and the line of the volume whatever stands in it', () => {
    expect(readLabel(['MIS EN B0UTEILLE AU CHATEAU', 'APPELIATION CONTROLEE', 'Rubicon 750 ml', '14,5 % ALC']).queries).toEqual([]);
    // Nor does anything on that line count for a wine: 12,5 % are no five puttonyos.
    expect(printed(readLabel(['Rubicon 750 ml', 'Meerlust']), 'rubicon')).toBe(0);
    expect(printed(readLabel(['TOKAJI ASZÚ', '12,5 % VOL']), '5')).toBe(0);
  });

  test('a degree or percent sign makes a line that of the volume only behind the strength', () => {
    for (const line of ['ALC. 13% BY VOLUME', 'Alkohol 12,5 %', '14°', 'Alcool 13 °']) expect([line, readLabel([line]).naming]).toEqual([line, []]);
    for (const line of ['SAUVIGNON N°5', 'COMPOSITION N° 12', '100% PINOT NOIR', 'PUR CHENIN 100 %']) expect([line, readLabel([line]).naming.length]).toEqual([line, 1]);
    // The number is all that tells the two apart.
    const [three, four] = ['N° 3 Colombard', 'N° 4 Colombard'].map((name) => wine('Domaine Exemple', name));
    expect(answerOf(['DOMAINE EXEMPLE', 'N°4', 'COLOMBARD'], [three, four]).ids[0]).toBe(four.id);
  });

  test('up to 40 lines, 120 characters of a line and 80 words, and of a word 24 letters; the rest is ignored', () => {
    const numbered = (n) => Array.from({ length: n }, (_, i) => `mot${i}`);
    expect([LIMITS.lines, LIMITS.lineChars, LIMITS.words, LIMITS.wordChars]).toEqual([40, 120, 80, 24]);
    expect(readLabel(numbered(60)).read.flat()).toEqual(readLabel(numbered(40)).read.flat());
    expect(readLabel(numbered(60)).single).toHaveLength(40);
    expect(readLabel([`${'a'.repeat(118)} bc`]).single).toEqual(['a'.repeat(24), 'b']);
    const nineTimesNine = Array.from({ length: 9 }, (_, i) => numbered(9).map((w) => `${w}x${i}`).join(' '));
    expect(readLabel(nineTimesNine).read.map((words) => words.length)).toEqual([9, 9, 9, 9, 9, 9, 9, 9, 8]);
    expect(readLabel(numbered(40)).queries).toHaveLength(LIMITS.queries);
    // Ten words is all that Meilisearch reads of a query.
    expect(readLabel([numbered(14).join(' ')]).queries).toEqual([numbered(10).join(' ')]);
  });

  // Meilisearch refuses a request with half a letter in it, and then no line is searched.
  test('a long word is cut between two letters, also where a letter is two characters', () => {
    const [query] = readLabel([`a${'\u{20000}'.repeat(40)}`]).queries;
    expect(query).toBe(`a${'\u{20000}'.repeat(23)}`);
  });

  test('nothing, and lines with nothing in them', () => {
    for (const lines of [[], [''], ['  ', '—', '***']]) expect(readLabel(lines)).toMatchObject({ queries: [], naming: [], vintage: null });
    expect(answerOf([])).toEqual({ sure: false, ids: [] });
  });
});

describe('the year', () => {
  const vintageOf = (...lines) => readLabel(lines).vintage;

  test('is the vintage when it is the only one, and never a query', () => {
    expect(vintageOf('2015')).toBe('2015');
    expect(vintageOf('Vintage 2015', 'RÉCOLTE 2015')).toBe('2015');
    expect(vintageOf('2015 13% vol')).toBe('2015');
    expect(vintageOf('Barolo 2015', 'Langhe 2016')).toBeNull();
    // Not a year a bottle has: a house's age, the future, a misread digit.
    expect(vintageOf('Depuis 1855', '2049', '2O15')).toBeNull();
    expect(vintageOf('Barolo')).toBeNull();
    expect(readLabel(['2015', '2O15', 'Barolo 2015']).queries).toEqual(['barolo']);
  });

  test('is one also when its digits were read in two pieces, and a piece of a longer number is not', () => {
    for (const line of ['20 15', '201 5', '20 1 5', 'RISERVA 20 15']) expect([line, vintageOf(line)]).toEqual([line, '2015']);
    for (const line of ['A.P.Nr. 2 583 045 20 15', '20 150', '20 15 0', '120 15']) expect([line, vintageOf(line)]).toEqual([line, null]);
    expect(readLabel(['Barolo 20 15', '20 15']).queries).toEqual(['barolo']);
  });

  test('is not a price on the shelf, and one that was read stays', () => {
    for (const price of ['$19 99', '19 99', '19 90 kr', '20 00 EUR', '€ 20 15']) {
      expect([price, vintageOf('RUBICON', price)]).toEqual([price, null]);
      expect([price, vintageOf('RUBICON', '2019', price)]).toEqual([price, '2019']);
    }
    expect(vintageOf('ESTATE WINE', '199 8')).toBe('1998');
  });

  test.each([
    'SINCE 1952', 'Weingut seit 1968', 'Famille de vignerons depuis 1961', 'ESTABLISHED 1974', 'ESTABLI SHED 1974', 'Est. 1974', 'Fondé en 1955', 'Viticoltori dal 1952', 'Desde 1961',
    'BOTTLED IN 2019', 'Mis en bouteille en juin 2018', 'Embotellado 2019', 'Imbottigliato nel 2019', 'DÉGORGEMENT 2021', 'Disgorged 03/2021', '© 2020 Winery',
  ])('of the house, the bottling or the print is not the vintage: "%s"', (line) => {
    expect(vintageOf(line, 'BRUT')).toBeNull();
    expect(vintageOf(line, '2016')).toBe('2016');
  });

  test('in the story on the back is not it either', () => {
    expect(vintageOf('BAROLO', 'the 2017 harvest was picked early by hand')).toBeNull();
  });
});

describe('a back label sent with the front', () => {
  const STORY = [
    'A blend of grapes from several small parcels', 'on south facing slopes, picked by hand and', 'fermented slowly before ageing in large casks.',
    'Aromas of dark fruit, violets and warm spice', 'lead to a long, elegant and balanced finish.', 'Enjoy with roast lamb, game or mature cheese.',
    'The same casks held the previous year of Ravera.',
  ];
  const WARNING = [
    'GOVERNMENT WARNING: (1)', 'According to the Surgeon', 'General, women should not', 'drink alcoholic beverages', 'during pregnancy because', 'of the risk of birth',
    'defects. (2) Consumption', 'of alcoholic beverages', 'impairs your ability to', 'drive a car or operate', 'machinery, and may cause', 'health problems.',
  ];
  const FRONT = ['ELVIO COGNO', 'BAROLO', '2016', 'Imbottigliato all\'origine'];
  // More words than are read, and nothing to tell them from names but how many stand in a line.
  const CAPITALS = [...STORY.slice(0, 6), ...WARNING].map((line) => line.toUpperCase());

  test.each([['the story', STORY], ['a narrow column', WARNING], ['both', [...STORY, ...WARNING]], ['in capitals', CAPITALS]])(
    'does not push the names out, before it or after it: %s', (_what, back) => {
      for (const lines of [[...FRONT, ...back], [...back, ...FRONT]]) {
        const label = readLabel(lines);
        expect(label.queries).toEqual(expect.arrayContaining(['barolo', 'elvio cogno']));
        expect(judge(EVERY, label).ranked[0].wine).toBe(barolo);
      }
    },
  );

  test('the story is not read as names, so the front is as sure with it as without', () => {
    expect(answerOf([...STORY, ...FRONT])).toEqual(answerOf(FRONT));
    expect(answerOf(FRONT).sure).toBe(true);
  });

  test('is read when it is all there is', () => {
    expect(readLabel(['2016', 'this wine from Elvio Cogno in Barolo was aged in large casks']).queries).toHaveLength(1);
  });

  test('capitals, a name in mixed letters and a script without capitals are no story', () => {
    const lines = ['DA UVE SELEZIONATE NEL VIGNETO OMONIMO', 'Domaine de la Vigne au Roi', 'Mis en bouteille par le propriétaire', 'ფესვების მარანი საფერავი კახეთი'];
    for (const line of lines) expect([line, readLabel(['BAROLO', line, line, line]).read.length]).toEqual([line, 4]);
  });

  test('two lines in small letters are no story: some labels print the names that way', () => {
    const small = ['elvio cogno barolo ravera', 'vigna del monte antico'];
    expect(readLabel(['PIEMONTE', ...small]).naming).toHaveLength(3);
    expect(answerOf(['PIEMONTE', ...small]).ids[0]).toBe(ravera.id);
    expect(readLabel(['PIEMONTE', ...small, 'aged slowly in large casks']).naming).toEqual([['piemonte']]);
  });
});

describe('a word on the label', () => {
  test('counts in full when it is there, also in two parts, and less the more of it was misread', () => {
    const label = readLabel(['LYNCH BA GES', 'P4UILLAC', 'CHATEAUNEUF']);
    expect(printed(label, 'lynch')).toBe(1);
    expect(printed(label, 'bages')).toBe(1);
    expect(printed(readLabel(['LYNCH BA', 'GES']), 'bages')).toBe(0); // two lines are no word
    expect(printed(label, 'neuf')).toBe(0); // too short to be looked for inside another
    expect(printed(label, 'chateau')).toBe(0.9);
    const misread = printed(label, 'pauillac');
    expect(misread).toBeGreaterThan(0.7);
    expect(misread).toBeLessThan(1);
    expect(printed(label, 'margaux')).toBe(0);
    // One wrong letter in a short word, two in a longer one, three in a long one, and not one more.
    const wrong = readLabel(['MQSEL', 'BXURGXGNE', 'GEXREYCHXMBERXIN', 'VXLNXY', 'CHABXXX']);
    for (const word of ['mosel', 'bourgogne', 'gevreychambertin']) expect([word, printed(wrong, word) > 0.6]).toEqual([word, true]);
    for (const word of ['volnay', 'chablis']) expect([word, printed(wrong, word)]).toEqual([word, 0]);
  });

  test('counts also when it was read as one with the next word of the wine', () => {
    const cadelbosco = wine('Ca\' del Bosco', 'Vintage Collection Dosage Zéro');
    // "Ca" and "del" are too short to be looked for inside a longer word.
    expect(compare(cadelbosco, readLabel(['CADEL BOSCO'])).producer).toBe(1);
    expect(compare(cadelbosco, readLabel(['CADFL BOSCO'])).producer).toBeGreaterThan(0.8);
    expect(compare(cadelbosco, readLabel(['BOSCO'])).producer).toBeLessThan(0.5);
    // A word that stands there alone, also misread, does not bring its neighbour with it.
    for (const read of ['BLOCK', 'BLOCKX']) expect(compare(wine('Somebody', 'Block 5'), readLabel([read])).name).toBeLessThanOrEqual(0.5);
  });

  test('with a number in it is that number and no other, also when it was read as one with the word before', () => {
    const [bin407, bin707] = ['407', '707'].map((number) => wine('Penfolds', `Bin ${number} Cabernet Sauvignon`, { grapes: 'Cabernet Sauvignon' }));
    const label = ['PENFOLDS', 'BIN707', 'CABERNET SAUVIGNON'];
    expect(answerOf(label, [bin407])).toMatchObject({ sure: false });
    expect(answerOf(label, [bin407, bin707]).ids[0]).toBe(bin707.id);
    expect(answerOf(['CAMERON HUGHES', 'LOT869', 'ZINFANDEL'], [wine('Cameron Hughes', 'Lot 889 Zinfandel', { grapes: 'Zinfandel' })]).sure).toBe(false);
  });

  test('letters and digits a reader takes for each other are the same', () => {
    expect(printed(readLabel(['8R0UILLY']), 'brouilly')).toBe(1);
    expect(printed(readLabel(['BERNKASTEL']), 'bemkastel')).toBe(1);
  });
});

describe('which wine it is', () => {
  test('sure of the wine whose name and producer are on it, with the others behind', () => {
    const { sure, ids } = answerOf(LYNCH);
    expect([sure, ids[0]]).toEqual([true, lynch.id]);
    expect(ids).toContain(echo.id);
    expect(ids).not.toContain(barolo.id);
  });

  test('the order of the lines does not matter', () => {
    expect(answerOf([...LYNCH].reverse())).toEqual(answerOf(LYNCH));
  });

  test('of one producer\'s wines the one that explains the label comes first', () => {
    expect(answerOf(['ECHO DE LYNCH-BAGES', 'PAUILLAC', '2018'], [lynch, echo]).ids).toEqual([echo.id, lynch.id]);
    expect(answerOf(['ELVIO COGNO', 'BAROLO', 'RAVERA'])).toMatchObject({ sure: true, ids: [ravera.id, barolo.id] });
  });

  test('a sister wine asks: the label has a word beside the name that the known wine does not', () => {
    // Only the plain Barolo is in the registry, the bottle is a Barolo Bricco Pernice.
    expect(answerOf(['ELVIO COGNO', 'BAROLO BRICCO PERNICE'], [barolo, margaux])).toEqual({ sure: false, ids: [barolo.id] });
    // The same words on a line of their own are few enough to be a motto.
    expect(answerOf(['ELVIO COGNO', 'BAROLO', 'BRICCO PERNICE'], [barolo])).toEqual({ sure: true, ids: [barolo.id] });
  });

  test('too many words that the wine does not account for ask', () => {
    const mottos = (n) => ['spera', 'gloria', 'fortuna', 'virtus', 'labor'].slice(0, n);
    expect(answerOf(['ELVIO COGNO', 'BAROLO', ...mottos(SURE.stray)], [barolo]).sure).toBe(true);
    expect(answerOf(['ELVIO COGNO', 'BAROLO', ...mottos(SURE.stray + 1)], [barolo]).sure).toBe(false);
    // Short ones and numbers are too often misread or meaningless to count.
    expect(answerOf(['ELVIO COGNO', 'BAROLO', 'MGA', 'ABC', 'XYZ', 'QRS', '2583', '4512A', '0457'], [barolo]).sure).toBe(true);
  });

  test('two rows of the same wine ask, in the order they were found', () => {
    const twin = { ...lynch, id: 'twin' };
    expect(answerOf(LYNCH, [twin, lynch])).toEqual({ sure: false, ids: ['twin', lynch.id] });
  });

  test('without the producer, or without the name, nothing is sure', () => {
    expect(answerOf(['BAROLO'], [barolo])).toEqual({ sure: false, ids: [barolo.id] });
    expect(answerOf(['ELVIO COGNO'], [ravera]).sure).toBe(false);
  });

  // One step below each limit: a looser one is what tells a member of a bottle they do not have.
  test('part of the name, part of the producer and a short lead are not enough', () => {
    const cuvee = wine('Elvio Cogno', 'Barolo Bricco Pernice Vigna', { appellation: 'Barolo' });
    const partOfName = ['ELVIO COGNO', 'BAROLO', 'BRICCO', 'PERNICE'];
    expect(compare(cuvee, readLabel(partOfName))).toMatchObject({ name: 0.75, producer: 1, stray: 0, extra: 0, against: 0 });
    expect(answerOf(partOfName, [cuvee]).sure).toBe(false);
    expect(answerOf([...partOfName, 'VIGNA'], [cuvee]).sure).toBe(true);

    const long = wine('Elvio Cogno Novello Langa', 'Barolo', { appellation: 'Barolo' });
    expect(compare(long, readLabel(['ELVIO COGNO NOVELLO', 'BAROLO']))).toMatchObject({ name: 1, producer: 0.75, stray: 0, extra: 0 });
    expect(answerOf(['ELVIO COGNO NOVELLO', 'BAROLO'], [long]).sure).toBe(false);

    // A sister that has only a common word more is a quarter behind.
    const old = wine('Elvio Cogno', 'Barolo Cuvée', { appellation: 'Barolo', ...PIEDMONT });
    const { ranked } = judge([barolo, old], readLabel(['ELVIO COGNO', 'BAROLO']));
    expect(ranked[0].rank - ranked[1].rank).toBe(0.25);
    expect(isSure(ranked[0])).toBe(true);
    expect(answerOf(['ELVIO COGNO', 'BAROLO'], [barolo, old])).toEqual({ sure: false, ids: [barolo.id, old.id] });
  });

  test('misread letters lower the score, and enough of them the certainty', () => {
    const score = (lines) => judge([lynch], readLabel(lines)).ranked[0].score;
    expect(score(LYNCH)).toBe(1);
    expect(score(['LYNGH-BAGES', 'PAU1LLAC'])).toBeLessThan(1);
    expect(answerOf(['LVNGH-8ACES', 'PAUILLAC'], [lynch]).sure).toBe(false);
  });

  test('a label with nothing but the producer brings the wines of that house, never as sure', () => {
    const range = ['Grandfather Rare Tawny', 'Kalimna Block Single Vineyard', 'Yattarna Reserve Bin Chardonnay'].map((name) => wine('Penfolds', name, { appellation: 'South Australia' }));
    expect(answerOf(['PENFOLDS', '2015'], [...range, barolo])).toEqual({ sure: false, ids: range.map((w) => w.id) });
    expect(answerOf(['PENFOLDS'], range.slice(0, 1))).toEqual({ sure: false, ids: [range[0].id] });
    // Behind the wine whose name is there too.
    expect(answerOf(['PENFOLDS', 'YATTARNA'], range).ids[0]).toBe(range[2].id);
    // Half of a producer is not the producer: many houses share a word.
    expect(answerOf(['MARCHESI FRESCOBALDI'], [wine('Marchesi Antinori', 'Badia Passignano Gran Selezione', { appellation: 'Chianti Classico' })]).ids).toEqual([]);
  });

  test('a producer that is only the name of the place brings none of its wines', () => {
    const place = wine('Southwest France', "La Cave d'Augustin Florent Bergerac", { appellation: 'Bergerac', region: 'Southwest France', country: 'France' });
    expect(answerOf(['DOMAINE FAUREL', 'CAHORS', 'SOUTHWEST FRANCE'], [place]).ids).toEqual([]);
    expect(answerOf(['DOMAINE FAUREL', 'CAHORS', 'SOUTHWEST FRANCE'], [{ ...place, regionName: 'Dordogne', countryName: '' }]).ids).toEqual([place.id]);
    // Its own label still finds it.
    expect(answerOf(["LA CAVE D'AUGUSTIN FLORENT", 'BERGERAC'], [place]).ids).toEqual([place.id]);
  });

  test('five wines at most, and a wine the label does not name is not one of them', () => {
    const many = Array.from({ length: 9 }, (_, i) => wine('Elvio Cogno', `Barolo ${'ABCDEFGHI'[i]}xx`, { appellation: 'Barolo' }));
    expect(answerOf(['ELVIO COGNO', 'BAROLO'], many).ids).toHaveLength(5);
    expect(answerOf(['Riesling Kabinett', 'Mosel'])).toEqual({ sure: false, ids: [] });
    // The place alone is no name, and neither are words that half of all names have.
    expect(compare(margaux, readLabel(['BORDEAUX', 'FRANCE', 'GRAND CRU'])).named).toBe(false);
    expect(compare(wine('Domaine de la Vougeraie', 'Echezeaux'), readLabel(['DOMAINE DE LA ROMANÉE-CONTI', 'LA TÂCHE'])).named).toBe(false);
  });
});

// The registry often has only one of two sisters. The label of the other must
// not be told as this one, with its bottles and its rating.
describe('a label that says otherwise', () => {
  const RHONE = { appellation: 'Côtes du Rhône', region: 'Rhône', country: 'France', grapes: 'Syrah, Grenache' };
  const RIESLING = { appellation: 'Mosel', type: 'white', grapes: 'Riesling' };
  test.each([
    ['white for red', 'DOMAINE EXEMPLE / BOURGOGNE / BLANC / 2020', wine('Domaine Exemple', 'Bourgogne Rouge', { appellation: 'Bourgogne', grapes: 'Pinot Noir' })],
    ['white for a red that does not say so', 'E. GUIGAL / CÔTES DU RHÔNE / BLANC / 2020', wine('E. Guigal', 'Côtes du Rhône', RHONE)],
    ['the white of a red château', 'BLANC DE LYNCH-BAGES / CHÂTEAU LYNCH-BAGES / BORDEAUX', lynch],
    ['rosé for brut', 'BILLECART-SALMON / BRUT ROSÉ / CHAMPAGNE', wine('Billecart-Salmon', 'Brut', { appellation: 'Champagne', type: 'sparkling' })],
    ['extra brut for brut', 'LARMANDIER / EXTRA BRUT / CHAMPAGNE', wine('Larmandier', 'Brut', { appellation: 'Champagne', type: 'sparkling' })],
    ['halbtrocken for trocken', 'WEINGUT SELBACH / RIESLING HALBTROCKEN / MOSEL', wine('Weingut Selbach', 'Riesling trocken', RIESLING)],
    ['Trockenbeerenauslese for trocken', 'WEINGUT SELBACH / RIESLING / TROCKENBEERENAUSLESE', wine('Weingut Selbach', 'Riesling trocken', RIESLING)],
    ['Beerenauslese for Auslese', 'WEINGUT SELBACH / DOMPROBST / RIESLING BEERENAUSLESE', wine('Weingut Selbach', 'Domprobst Riesling Auslese', RIESLING)],
    ['a dry wine for one that does not say so', 'WEINGUT SELBACH / RIESLING KABINETT / TROCKEN', wine('Weingut Selbach', 'Riesling Kabinett', RIESLING)],
    ['five puttonyos for six', 'ROYAL TOKAJI / TOKAJI ASZÚ / 5 PUTTONYOS', wine('Royal Tokaji', 'Tokaji Aszú 6 Puttonyos', { appellation: 'Tokaj', type: 'dessert' })],
    ['a Riserva for the plain wine', 'FELSINA / CHIANTI CLASSICO / RISERVA', wine('Felsina', 'Chianti Classico', { appellation: 'Chianti Classico' })],
    ['a Reserva for the Gran Reserva', 'CUNE / RIOJA / RESERVA', wine('Cune', 'Rioja Gran Reserva', { appellation: 'Rioja' })],
    ['the plain wine for the Riserva', 'FELSINA / CHIANTI CLASSICO', wine('Felsina', 'Chianti Classico Riserva', { appellation: 'Chianti Classico' })],
    ['a premier cru for the village', 'DOMAINE FOURRIER / GEVREY-CHAMBERTIN / PREMIER CRU', wine('Domaine Fourrier', 'Gevrey-Chambertin', { appellation: 'Gevrey-Chambertin' })],
    ['Grauburgunder for Spätburgunder', 'WEINGUT SALWEY / KÄSLEBERG / GRAUBURGUNDER', wine('Weingut Salwey', 'Käsleberg Spätburgunder', { appellation: 'Baden', grapes: 'Pinot Noir' })],
  ])('asks: %s', (_what, text, known) => {
    const { sure, ids } = answerOf(text.split(' / '), [known]);
    expect([sure, ids]).toEqual([false, [known.id]]);
  });

  test('nothing the wine is speaks against it: its type, its colour, its grape, and what only its record says', () => {
    const sureOf = (text, known) => answerOf(text.split(' / '), [known]).sure;
    expect(sureOf('E. GUIGAL / CÔTES DU RHÔNE / VIN ROUGE', wine('E. Guigal', 'Côtes du Rhône', RHONE))).toBe(true);
    expect(sureOf('E. GUIGAL / CÔTES DU RHÔNE / BLANC', wine('E. Guigal', 'Côtes du Rhône', { ...RHONE, type: 'white' }))).toBe(true);
    expect(sureOf('LANSON / ROSE LABEL / BRUT ROSÉ', wine('Lanson', 'Rose Label', { type: 'sparkling' }))).toBe(true);
    expect(sureOf('LANSON / PINK LABEL / BRUT ROSÉ', wine('Lanson', 'Pink Label', { type: 'sparkling', colour: 'rosé' }))).toBe(true);
    expect(sureOf('CLOUDY BAY / TE WAHI / SAUVIGNON BLANC', wine('Cloudy Bay', 'Te Wahi', { type: undefined, grapes: 'Sauvignon Blanc' }))).toBe(true);
    // Nearly every Champagne prints it.
    expect(sureOf('BOLLINGER / SPECIAL CUVÉE / BRUT', wine('Bollinger', 'Special Cuvée', { type: 'sparkling' }))).toBe(true);
    const chablis = wine('Domaine Pinson', 'Chablis Montmains', { appellation: 'Chablis', type: 'white' });
    expect(sureOf('DOMAINE PINSON / CHABLIS / MONTMAINS / PREMIER CRU', chablis)).toBe(false);
    expect(sureOf('DOMAINE PINSON / CHABLIS / MONTMAINS / PREMIER CRU', { ...chablis, classification: '1er Cru' })).toBe(true);
    // Its tier in other words, or misread.
    expect(sureOf('DOMAINE PINSON / CHABLIS / MONTMAINS / 1ER CRU', wine('Domaine Pinson', 'Chablis Premier Cru Montmains', { appellation: 'Chablis', type: 'white' }))).toBe(true);
    expect(sureOf('FELSINA / CHIANTI CLASSICO / RISFRVA', wine('Felsina', 'Chianti Classico Riserva', { appellation: 'Chianti Classico' }))).toBe(true);
    const kabinett = wine('Weingut Selbach', 'Riesling Kabinett', RIESLING);
    expect(sureOf('WEINGUT SELBACH / RIESLING KABINETT / TROCKEN', { ...kabinett, labelSweetness: { name: 'trocken' } })).toBe(true);
  });

  // The program shows the first one large.
  test.each([
    ['Felsina', 'Chianti Classico', 'Chianti Classico Riserva', 'FELSINA / CHIANTI CLASSICO / RISERVA'],
    ['Felsina', 'Chianti Classico', 'Chianti Classico Riserva DOCG', 'FELSINA / CHIANTI CLASSICO / RISERVA'],
    ['Biondi-Santi', 'Brunello di Montalcino', 'Brunello di Montalcino Riserva', 'BIONDI-SANTI / BRUNELLO DI MONTALCINO / RISERVA'],
    ['E. Guigal', 'Côtes du Rhône', 'Côtes du Rhône Blanc', 'E. GUIGAL / CÔTES DU RHÔNE / BLANC'],
    ['Domaine Exemple', 'Côtes de Provence', 'Côtes de Provence Rosé', 'DOMAINE EXEMPLE / CÔTES DE PROVENCE / ROSÉ'],
    ['Domaine Exemple', 'Gevrey-Chambertin', 'Gevrey-Chambertin Vieilles Vignes', 'DOMAINE EXEMPLE / GEVREY-CHAMBERTIN / VIEILLES VIGNES'],
    ['Weingut Selbach', 'Riesling Kabinett', 'Riesling Kabinett trocken', 'WEINGUT SELBACH / RIESLING KABINETT / TROCKEN'],
  ])('%s: "%s" comes behind "%s" when the word stands on a line of its own', (producer, plain, full, text) => {
    const wines = [wine(producer, plain), wine(producer, full)];
    expect(answerOf(text.split(' / '), wines).ids).toEqual([wines[1].id, wines[0].id]);
    // And before it when the label does not print the word.
    expect(answerOf(text.split(' / ').slice(0, 2), wines).ids[0]).toBe(wines[0].id);
  });
});

describe('the wine of a barcode', () => {
  const against = (known, ...lines) => { const label = readLabel(lines); return speaksAgainst(compare(known, label), label, judge(EVERY, label).ranked[0]); };

  test('is spoken against by a label that names another wine, or another house beside a name many have', () => {
    expect(against(barolo, 'KISTLER', 'CHARDONNAY')).toBe(true);
    expect(against(barolo, 'VIETTI', 'BAROLO')).toBe(true);
    // A third of the producer is not the producer.
    expect(against(wine('Marchesi Antinori Firenze', 'Tignanello'), 'MARCHESI FRESCOBALDI', 'NIPOZZANO')).toBe(true);
    // Common words name nobody.
    expect(against(wine('Domaine de la Vougeraie', 'Echezeaux'), 'DOMAINE DE LA ROMANÉE-CONTI', 'LA TÂCHE')).toBe(true);
  });

  test('is not by its producer, by its name with nothing beside it, or by lines that name nothing', () => {
    expect(against(ravera, 'ELVIO COGNO', 'Novello')).toBe(false);
    expect(against(barolo, 'BAROLO', '2016')).toBe(false);
    expect(against(barolo, '13 % vol', 'Contiene solfiti')).toBe(false);
  });

  // The likeliest mistake: a code that was tied to another wine of the same house.
  test('is spoken against by the name of a sister wine, also when the text alone is not sure of that', () => {
    const difese = wine('Tenuta San Guido', 'Le Difese', { appellation: 'Toscana' });
    const sassicaia = wine('Tenuta San Guido', 'Sassicaia', { appellation: 'Bolgheri' });
    const label = readLabel(['SASSICAIA', 'TENUTA SAN GUIDO', 'Località Le Capanne Bolgheri Italia', 'Marchesi Incisa della Rocchetta']);
    const { ranked: [first] } = judge([difese, sassicaia], label);
    expect([first.wine, isSure(first)]).toEqual([sassicaia, false]);
    expect(speaksAgainst(compare(difese, label), label, first)).toBe(true);
    expect(speaksAgainst(first, label, first)).toBe(false);
    // Nor does it matter what comes first when the name of the barcode's wine is on the label.
    expect(speaksAgainst(compare(sassicaia, label), label, { ...first, wine: difese, rank: 99 })).toBe(false);
  });
});

// A member's own waiting wines and drafts are private, and a program that is
// told of them by trying out words would have a part of their list.
describe('a wine only its member knows of', () => {
  const garage = wine('Garage Winery Umeå', 'Chardonnay', { type: 'white' });
  const draft = wine('Gift from Dr Lindqvist', 'Wedding Magnum for Anna and Karl');
  const uncle = wine('Uncle Bob', 'Merlot Old Vines');
  const shiraz = wine('Penfolds', 'Shiraz');
  const OWN = [garage, draft, uncle, shiraz];

  test('is found by its label, one at most', () => {
    expect(namedOutright(OWN, readLabel(['CHARDONNAY', 'Garage Winery', 'Umeå', '2021', '13 % vol']))).toBe(garage);
    const lots = Array.from({ length: 5 }, (_, i) => wine('Uncle Bob', `Lot ${i} Merlot`));
    expect(namedOutright(lots, readLabel(['UNCLE BOB', 'MERLOT', 'LOT 3']))).toBe(lots[3]);
  });

  test('is found beside an importer, an address and a number, which leave it unsure', () => {
    const lines = ['CHARDONNAY', 'Garage Winery', 'Umeå', 'Egen odling', 'Lars & Anna', 'Etikett: Studio Nord', 'Lot 2041'];
    const label = readLabel(lines);
    expect(isSure(compare(garage, label))).toBe(false);
    expect(namedOutright(OWN, label)).toBe(garage);
  });

  test('is not beside more than 50 letters that are not its own, and the rest of a longer word is among them', () => {
    const FRONT = ['CHARDONNAY', 'Garage Winery', 'Umeå'];
    const fifty = ['abcdefghkj', 'bcdefghkjm', 'cdefghkjmn', 'defghkjmnp', 'efghkjmnpq'];
    expect(compare(garage, readLabel([...FRONT, ...fifty])).left).toBe(50);
    expect(namedOutright(OWN, readLabel([...FRONT, ...fifty]))).toBe(garage);
    expect(namedOutright(OWN, readLabel([...FRONT, ...fifty, '12']))).toBeNull();
    expect(compare(garage, readLabel(['merlotchardonnay', 'Garage Winery', 'Umeå'])).left).toBe('merlot'.length);
  });

  const WORDS = ['chardonnay merlot barolo syrah malbec', 'garage uncle bob winery', 'gift from wedding magnum', 'umea dr lindqvist anna karl for and'];
  test.each([
    ['in lines', WORDS],
    ['a word to a line', WORDS.join(' ').split(' ')],
    ['in lines that are not searched', WORDS.map((line) => `5 % ${line}`)],
    ['in the small letters of a story', ['Zwyxig', ...WORDS.map((line) => `${line} beside some other small words`)]],
    ['with digits for letters', ['chard0nnay mer1ot bar0lo 5yrah ma1bec', 'garage unc1e b0b w1nery', 'g1ft fr0m wedd1ng magnum', 'umea dr l1ndqv1st anna kar1 for and']],
    ['in short words', ['bob', 'uncle', 'merlot', 'old', 'vines', ...Array.from({ length: 17 }, (_, i) => 'abcdefghjkmnpqtuvxyz'.slice(i, i + 3))]],
    ['several written as one word', ['merlotshirazbarolomalbec', 'penfoldsantinoriguigal', 'chapoutiertorreszenato', 'mondaviruffino']],
  ])('is not brought out by a list of guesses: %s', (_what, lines) => {
    expect(namedOutright(OWN, readLabel(lines))).toBeNull();
    expect(namedOutright(OWN, readLabel(['qxzvjwkpt', ...lines]))).toBeNull();
  });
});

test('of a list too long to compare, the wines with the most words on the label are kept', () => {
  const list = Array.from({ length: 50 }, (_, i) => wine('Somebody', `Else ${i}`));
  const label = readLabel(['ELVIO COGNO', 'RAVERA']);
  expect(closestByWords([...list, barolo, ravera], label, 3).slice(0, 2)).toEqual([ravera, barolo]);
  expect(closestByWords(list, label, 50)).toBe(list);
});

// The ranking holds up every other member while it runs, and a member can store
// wines with 200 letters in every field. Counted and not timed: how long it
// takes is the computer's.
test('the work on one label is bounded, however long and alike the words are', () => {
  let seed = 7;
  const letter = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return 'acdefghjkmnopqrtuvwxyz'[Math.floor((seed / 2147483648) * 22)]; };
  const word = (stem, length) => { let made = stem; while (made.length < length) made += letter(); return made; };
  for (const [stem, length] of [['a', 4], ['abca', 7], ['abcacdceff', 12], ['abcacdceffghafabcacd', 24]]) {
    const field = () => { let text = ''; while (text.length + length < 200) text += `${word(stem, length)} `; return text.trim(); };
    const wines = Array.from({ length: LIMITS.ranked }, (_, i) => wine(field(), field(), { appellation: field(), region: field(), grapes: field(), id: `${i}` }));
    const label = readLabel(Array.from({ length: 40 }, () => `${word(stem, length)} ${word(stem, length)}`));
    judge(wines, label);
    namedOutright(wines, label);
    expect([length, label.letters >= LIMITS.letters, label.letters < LIMITS.letters + LIMITS.wordChars]).toEqual([length, true, true]);
    // The same words are still the same.
    expect(printed(label, label.naming[0][0])).toBe(1);
  }
  // Of a name only the first words are looked at.
  const words = Array.from({ length: LIMITS.fieldWords + 1 }, (_, i) => `${word('mot', 8)}${'abcdefghijklm'[i]}`);
  expect(compare(wine('Nobody', words.join(' ')), readLabel([words.at(-1)])).name).toBe(0);
  expect(compare(wine('Nobody', words.slice(1).join(' ')), readLabel([words.at(-1)])).name).toBeGreaterThan(0);
});
