/**
 * The example fridge a visitor turns on the front page: the shape of the
 * liebherrWpbl5001 preset (utils/cabinetPresets) with made-up contents, as the
 * rack object ShelfView3D draws. Nothing here comes from a member's cellar.
 */
import { CABINET_PRESETS, cabinetCapacity } from '../../utils/cabinetPresets';

const WINES = {
  sparkling: [['Champagne Brut', 'Bollinger', 'NV'], ['Blanc de Blancs', 'Ruinart', 'NV']],
  white: [['Riesling Smaragd Achleiten', 'Prager', '2021'], ['Chablis Montmains', 'Louis Michel', '2022'], ['Sancerre', 'Vacheron', '2023']],
  rosé: [['Bandol Rosé', 'Domaine Tempier', '2024']],
  red: [
    ['Barbaresco', 'Gaja', '2016'], ['Tignanello', 'Antinori', '2019'], ['Viña Ardanza Reserva', 'La Rioja Alta', '2016'],
    ['Barolo Albe', 'G.D. Vajra', '2019'], ['Châteauneuf-du-Pape', 'Château de Beaucastel', '2017'],
  ],
  fortified: [['Vintage Port', 'Taylor\'s', '2003']],
};

// Which type lies from which place on, the top shelf first.
const FILL = [[1, 'sparkling'], [13, 'white'], [49, 'rosé'], [55, 'red'], [185, 'fortified']];
const EMPTY = new Set([31, 32, 74, 75, 76, 119, 120, 161, 162, 163, 164, 195, 196]);

const typeAt = (position) => FILL.reduce((type, [from, next]) => (position >= from ? next : type), 'red');

export function exampleFridge() {
  const { cols, shelves, shelfRows, shelfCols, shelfAlternate, twoDeep, alternate } =
    CABINET_PRESETS.find((preset) => preset.key === 'liebherrWpbl5001');
  const typeConfig = { shelfRows, shelfCols, shelfAlternate, twoDeep, alternate };
  const slots = [];
  for (let position = 1; position <= cabinetCapacity(cols, shelfRows, typeConfig); position += 1) {
    if (EMPTY.has(position)) continue;
    const type = typeAt(position);
    const [name, producer, vintage] = WINES[type][position % WINES[type].length];
    slots.push({ position, bottle: { _id: `example-${position}`, vintage, wineDefinition: { name, producer, type } } });
  }
  return { _id: 'example-fridge', name: 'Liebherr GrandCru', type: 'cabinet', rows: shelves, cols, typeConfig, slots };
}
