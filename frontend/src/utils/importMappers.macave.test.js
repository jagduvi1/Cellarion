/**
 * Ma Cave à Vins import — one flat ";" file whose column names follow the
 * app's language (German, English and French below), "-" in every empty cell,
 * litre sizes with a decimal comma, day-first dates, one row per wine with its
 * bottle count.
 *
 * The header rows are the app's own; the wines are invented. The file is built
 * the way the app writes it: CR CR LF between rows, a comment with a line
 * break inside quotes.
 */
import { describe, it, expect } from 'vitest';
import { parseAndMap, detectFormat, detectMaCaveFile, resumedImportWarnings } from './importMappers';

const HEADER = 'Name;Kategorie;Jahrgang;Land;Region;Unterregion;Appellation;Winzer / Weingut;Standort;Kaufpreis;Marktwert;Währung;Menge;Kaufpreis gesamt;Marktwert gesamt;Kapazität;Konsumiert;Bewertung (/5);Lagerung;Alkoholgehalt;Rebsorten;Speise- und Weinpaarungen;Kommentar;Hinzufügedatum;Foto';
const PHOTO = 'https://firebasestorage.googleapis.com/v0/b/ma-cave-a-vins-app.appspot.com/o/wines%2Fexample%2Fphoto-1?alt=media&token=example';

const ROWS = [
  `Beispiel Riesling Kabinett;Weiß;2022;Deutschland;Mosel;Bernkastel;-;Beispiel;Keller links;8,5;-;EUR;3;25,5;-;0,75;-;4;-;10,5;100% Riesling;Fisch;-;24-09-2026;${PHOTO}`,
  'Spätburgunder Alte Reben;Rot;2019;Deutschland;Baden;-;Kaiserstuhl;Weingut Muster;-;14;-;EUR;1;14;-;1,5;-;;-;13;Spätburgunder;-;;01-10-2026;',
  'Brut Rosé;Schaumwein;-;Frankreich;Champagne;-;Champagne;Maison Exemple;-;-;-;EUR;2;-;-;0,75;-;;-;12;60% Pinot Noir, 40% Chardonnay;-;"Für Silvester.\r\nZweite Zeile";15-08-2026;',
  'Leer getrunken;Rot;2018;Spanien;Rioja;-;Rioja;Bodega Ejemplo;-;9;-;EUR;0;0;-;0,75;-;;-;13,5;Tempranillo;-;-;02-02-2026;',
];

const fileText = (rows = ROWS) => [HEADER, ...rows].join('\r\r\n') + '\r\r\n';

describe('Ma Cave à Vins: recognising the file', () => {
  it('reads the German export as its own format', () => {
    expect(detectMaCaveFile(HEADER.split(';'))).toBe(true);
    expect(detectFormat(HEADER.split(';'))).toBe('macave');
    expect(parseAndMap(fileText()).format).toBe('macave');
  });

  it('reads headers whose accents are written as combining marks', () => {
    expect(detectMaCaveFile(HEADER.normalize('NFD').split(';'))).toBe(true);
  });

  it('leaves a German file without the app\'s columns to the generic reader', () => {
    expect(detectFormat(['Name', 'Jahrgang', 'Winzer / Weingut', 'Menge'])).toBe('generic');
  });
});

describe('Ma Cave à Vins: the columns', () => {
  const { items } = parseAndMap(fileText());
  const byName = (name) => items.filter((it) => it.wineName === name);

  it('reads producer, vintage, place, type, grapes, price, size, rating and the date added', () => {
    const [riesling] = byName('Riesling Kabinett');
    expect(riesling).toMatchObject({
      producer: 'Beispiel',
      vintage: '2022',
      country: 'Deutschland',
      region: 'Mosel',
      // An empty appellation falls back to the sub-region.
      appellation: 'Bernkastel',
      type: 'white',
      grapes: ['Riesling'],
      price: 8.5,
      currency: 'EUR',
      bottleSize: '750ml',
      location: 'Keller links',
      rating: 4,
      ratingScale: '5',
      dateAdded: '2026-09-24',
    });
    expect(riesling.vintageMissing).toBeUndefined();
  });

  it('expands the bottle count, and a wine with nothing left becomes no bottle', () => {
    expect(byName('Riesling Kabinett')).toHaveLength(3);
    expect(byName('Brut Rosé')).toHaveLength(2);
    expect(byName('Leer getrunken')).toHaveLength(0);
    expect(items).toHaveLength(6);
  });

  it('reads "-" as an empty cell', () => {
    const [pinot] = byName('Spätburgunder Alte Reben');
    expect(pinot.location).toBe('');
    expect(pinot.notes).toBe('');
    const [sekt] = byName('Brut Rosé');
    expect(sekt.price).toBeUndefined();
    expect(sekt).toMatchObject({ vintage: 'NV', vintageMissing: true });
  });

  it('reads the German categories and a size in litres', () => {
    expect(byName('Spätburgunder Alte Reben')[0]).toMatchObject({ type: 'red', bottleSize: '1500ml' });
    expect(byName('Brut Rosé')[0].type).toBe('sparkling');
  });

  it('keeps a comment with a line break, and the pairings under the file\'s own header', () => {
    expect(byName('Brut Rosé')[0].notes).toBe('Für Silvester.\r\nZweite Zeile');
    expect(byName('Riesling Kabinett')[0].notes).toBe('Speise- und Weinpaarungen: Fisch');
  });

  it('carries a reference to the photo link, never the link itself', () => {
    const riesling = byName('Riesling Kabinett');
    const ref = riesling[0].photoRef;
    expect(ref).toMatch(/^photo-/);
    expect(riesling.every((it) => it.photoRef === ref)).toBe(true);
    expect(JSON.stringify(items)).not.toContain('firebasestorage');
    expect(byName('Brut Rosé')[0].photoRef).toBeUndefined();
  });

  it('strips the blend shares from the grapes', () => {
    expect(byName('Brut Rosé')[0].grapes).toEqual(['Pinot Noir', 'Chardonnay']);
  });

  it('warns only about the bottles that really have no vintage', () => {
    const { warnings } = parseAndMap(fileText());
    expect(warnings.filter((w) => w.code === 'vintage-missing')).toEqual([{ code: 'vintage-missing', count: 2 }]);
  });

  it('counts the photos the file links to, with the box to bring them in unticked', () => {
    const { warnings } = parseAndMap(fileText());
    expect(warnings).toContainEqual({ code: 'macave-photos', count: 1, include: false });
  });

  it('says nothing about photos when the file links none', () => {
    const { warnings = [] } = parseAndMap(fileText([ROWS[1], ROWS[2]]));
    expect(warnings.map((w) => w.code)).not.toContain('macave-photos');
  });
});

describe('Ma Cave à Vins: an appellation that is the producer', () => {
  it('uses the sub-region instead', () => {
    const row = 'Cuvée;Rot;2020;Deutschland;Mosel;Piesport;Weingut Muster;Weingut Muster;-;-;-;EUR;1;-;-;0,75;-;;-;-;-;-;-;01-01-2026;';
    expect(parseAndMap(fileText([row])).items[0].appellation).toBe('Piesport');
  });
});

describe('Ma Cave à Vins: the producer in the name', () => {
  const row = (name, producer) => `${name};Rot;2020;Deutschland;Pfalz;-;-;${producer};-;-;-;EUR;1;-;-;0,75;-;;-;-;-;-;-;01-01-2026;`;

  it('takes the producer off the front of the name', () => {
    const { items } = parseAndMap(fileText([row('Beispiel Riesling Sekt trocken', 'Beispiel')]));
    expect(items[0].wineName).toBe('Riesling Sekt trocken');
  });

  it('leaves a name that only starts with the same letters', () => {
    const { items } = parseAndMap(fileText([row('Beispielhof Cuvée', 'Beispiel')]));
    expect(items[0].wineName).toBe('Beispielhof Cuvée');
  });

  it('leaves a name the producer joins with a hyphen', () => {
    expect(parseAndMap(fileText([row('Müller-Thurgau trocken', 'Müller')])).items[0].wineName).toBe('Müller-Thurgau trocken');
    expect(parseAndMap(fileText([row('Muster - Spätlese', 'Muster')])).items[0].wineName).toBe('Spätlese');
  });
});

describe('Ma Cave à Vins: values beyond the plain shapes', () => {
  const withCells = (cells) => {
    const base = ROWS[1].split(';');
    for (const [i, v] of Object.entries(cells)) base[i] = v;
    return base.join(';');
  };
  const read = (cells) => parseAndMap(fileText([withCells(cells)]));

  it('reads blend shares written after the grape, and grapes split by "/"', () => {
    expect(read({ 20: 'Cabernet Sauvignon 60%, Merlot 40%' }).items[0].grapes).toEqual(['Cabernet Sauvignon', 'Merlot']);
    expect(read({ 20: 'Grenache/Syrah/Mourvèdre' }).items[0].grapes).toEqual(['Grenache', 'Syrah', 'Mourvèdre']);
  });

  it('reads the style before the colour, and flags a spirit instead of giving it a wine colour', () => {
    expect(read({ 1: 'Schaumwein rosé' }).items[0].type).toBe('sparkling');
    expect(read({ 1: 'Süß' }).items[0].type).toBe('dessert');
    expect(read({ 1: 'Weißherbst' }).items[0].type).toBe('rosé');
    const spirit = read({ 1: 'Spirituosen' }).items[0];
    expect(spirit.type).toBeNull();
    expect(spirit.nonWineHint).toBe(true);
    expect(read({ 1: 'Rot' }).items[0].nonWineHint).toBeUndefined();
  });

  it('reads an empty bottle count as none left when the consumed column has a number', () => {
    const drunkUp = read({ 12: '-', 16: '6' });
    expect(drunkUp.items).toHaveLength(0);
    expect(drunkUp.warnings).toContainEqual({ code: 'macave-none-left', count: 1 });
    // With nothing drunk either, the row itself is one bottle.
    expect(read({ 12: '-', 16: '-' }).items).toHaveLength(1);
  });

  it('says when a wine with no bottle left is not added', () => {
    const { warnings } = parseAndMap(fileText([ROWS[0], ROWS[3]]));
    expect(warnings).toContainEqual({ code: 'macave-none-left', count: 1 });
  });

  it('recognises the producer header written without spaces around the "/"', () => {
    expect(detectMaCaveFile(HEADER.replace('Winzer / Weingut', 'Winzer/Weingut').split(';'))).toBe(true);
  });
});

describe('Ma Cave à Vins: the photo links', () => {
  it('counts only photos of bottles that come in, on the allowed photo store', () => {
    const local = ROWS[1].replace(/;$/, ';file:///Users/me/photo.jpg');
    const noneLeft = ROWS[3].replace(/;$/, `;${PHOTO.replace('photo-1', 'photo-9')}`);
    const { items, warnings } = parseAndMap(fileText([ROWS[0], local, noneLeft]));
    expect(items.find((it) => it.wineName === 'Spätburgunder Alte Reben').photoRef).toBeUndefined();
    expect(warnings).toContainEqual({ code: 'macave-photos', count: 1, include: false });
  });

  it('a resumed draft says its photos need the file again, instead of offering the box', () => {
    expect(resumedImportWarnings([{ code: 'vintage-missing', count: 2 }, { code: 'macave-photos', count: 3 }]))
      .toEqual([{ code: 'vintage-missing', count: 2 }, { code: 'macave-photos-need-file', count: 3 }]);
    expect(resumedImportWarnings(undefined)).toEqual([]);
  });
});

describe('Ma Cave à Vins: the English and French exports', () => {
  const EN = 'Name;Category;Vintage;Country;Region;Sub-Region;Appellation;Winery;Location;Purchase price;Market value;Currency;Quantity;Purchase price total;Market value total;Capacity;Consumed;Score (/5);Cellaring;Alcohol content;Grape Varieties;Food and wine pairings;Comment;Added on;Photo';
  const FR = "Nom;Catégorie;Millésime;Pays;Région;Sous-Région;Appellation;Vigneron / Domaine;Emplacement;Prix d'achat;Valeur marché;Devise;Quantité;Prix d'achat total;Valeur marché totale;Capacité;Consommées;Score (/5);Garde;Taux d'alcool;Cépages;Accords mets et vins;Commentaire;Date d'ajout;Photo";
  const file = (header, rows) => [header, ...rows].join('\r\r\n') + '\r\r\n';

  const EN_ROWS = [
    `Example Riesling;White;2021;Germany;Mosel;Bernkastel;-;Example;Shelf 2;12,5;-;EUR;2;25;-;0,75;1;4;5 years;11;Riesling;Fish;-;03-10-2026;${PHOTO}`,
    'Brut Rosé;Sparkling Rosé;-;France;Champagne;-;Champagne;Maison Exemple;-;-;-;EUR;1;-;-;1,5;-;;-;12;Pinot Noir;-;-;04-10-2026;',
  ];
  const FR_ROWS = [
    `Cuvée Exemple;Rouge;2019;Chili;Vallée du Maule;-;-;Domaine Exemple;Cave A;9,9;-;EUR;3;29,7;-;0,75;2;;10 ans;13,5;Carignan;Agneau;-;05-10-2026;${PHOTO}`,
    'Sauvignon;Blanc;2023;Allemagne;Pfalz;-;-;Exemple;-;-;-;EUR;0;0;-;0,75;1;;-;12;Sauvignon Blanc;-;-;06-10-2026;',
    'Cuvée Rosée;Effervescent rosé;-;France;Alsace;-;Crémant d\'Alsace;Domaine Exemple;-;-;-;EUR;1;-;-;0,75;-;;-;12;Pinot Noir;-;-;07-10-2026;',
  ];

  it('recognises both as this app\'s file, the English one not as Vivino', () => {
    expect(detectFormat(EN.split(';'))).toBe('macave');
    expect(detectFormat(FR.split(';'))).toBe('macave');
  });

  it('reads the English columns and categories', () => {
    const { items, warnings } = parseAndMap(file(EN, EN_ROWS));
    const riesling = items.filter((it) => it.wineName === 'Riesling');
    expect(riesling).toHaveLength(2);
    expect(riesling[0]).toMatchObject({
      producer: 'Example', vintage: '2021', country: 'Germany', region: 'Mosel', appellation: 'Bernkastel',
      type: 'white', grapes: ['Riesling'], price: 12.5, currency: 'EUR', bottleSize: '750ml',
      location: 'Shelf 2', rating: 4, ratingScale: '5', dateAdded: '2026-10-03',
      notes: 'Food and wine pairings: Fish\nCellaring: 5 years',
    });
    expect(riesling[0].photoRef).toMatch(/^photo-/);
    expect(items.find((it) => it.wineName === 'Brut Rosé')).toMatchObject({ type: 'sparkling', bottleSize: '1500ml' });
    expect(warnings).toContainEqual({ code: 'macave-consumed-not-imported', count: 1, column: 'Consumed' });
  });

  it('reads the French columns and categories', () => {
    const { items, warnings } = parseAndMap(file(FR, FR_ROWS));
    const cuvee = items.filter((it) => it.wineName === 'Cuvée Exemple');
    expect(cuvee).toHaveLength(3);
    expect(cuvee[0]).toMatchObject({
      producer: 'Domaine Exemple', vintage: '2019', country: 'Chili', region: 'Vallée du Maule',
      type: 'red', grapes: ['Carignan'], price: 9.9, location: 'Cave A', dateAdded: '2026-10-05',
      notes: 'Accords mets et vins: Agneau\nGarde: 10 ans',
    });
    expect(items.filter((it) => it.wineName === 'Sauvignon')).toHaveLength(0);
    expect(items.find((it) => it.wineName === 'Cuvée Rosée')).toMatchObject({ type: 'sparkling', appellation: "Crémant d'Alsace" });
    expect(warnings).toContainEqual({ code: 'macave-consumed-not-imported', count: 2, column: 'Consommées' });
    expect(warnings).toContainEqual({ code: 'macave-none-left', count: 1 });
    expect(warnings).toContainEqual({ code: 'macave-photos', count: 1, include: false });
  });

  it('reads a French white and a curled apostrophe in a header', () => {
    expect(parseAndMap(file(FR, [FR_ROWS[1].replace(';0;0;', ';1;0;')])).items[0].type).toBe('white');
    const curled = FR.replace(/'/g, '’');
    expect(detectMaCaveFile(curled.split(';'))).toBe(true);
    expect(parseAndMap(file(curled, [FR_ROWS[0]])).items[0]).toMatchObject({ price: 9.9, dateAdded: '2026-10-05' });
  });
});

describe('Ma Cave à Vins: what is not imported is said', () => {
  it('names the consumed column when a row has a count in it', () => {
    const drunk = ROWS[3].replace(';0,75;-;', ';0,75;4;');
    const { warnings } = parseAndMap(fileText([ROWS[0], drunk]));
    expect(warnings).toContainEqual({ code: 'macave-consumed-not-imported', count: 1, column: 'Konsumiert' });
  });

  it('says nothing about the consumed column when it only holds "-"', () => {
    const { warnings = [] } = parseAndMap(fileText());
    expect(warnings.map((w) => w.code)).not.toContain('macave-consumed-not-imported');
  });

  it('does not call a price column of "-" unread', () => {
    const { warnings = [] } = parseAndMap(fileText([ROWS[2]]));
    expect(warnings.map((w) => w.code)).not.toContain('price-not-read');
  });
});
