import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';

// The form a guess and an answer share: picks from the taxonomy as you type,
// keeps what is not on the lists as typed, and never hands on half a vintage.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: WineFacts, factsLine } = await import('./WineFacts');

const VOCAB = {
  countries: [{ id: 'c-it', name: 'Italy', code: 'IT' }, { id: 'c-fr', name: 'France', code: 'FR' }],
  regions: [{ id: 'r-pi', name: 'Piedmont', country: 'c-it' }, { id: 'r-tu', name: 'Tuscany', country: 'c-it' }, { id: 'r-bu', name: 'Burgundy', country: 'c-fr' }],
  grapes: [{ id: 'g-ne', name: 'Nebbiolo', synonyms: ['Spanna'] }, { id: 'g-sy', name: 'Syrah', synonyms: ['Shiraz'] }, { id: 'g-mo', name: 'Mourvèdre', synonyms: [] }],
};

let last;
function Harness({ fields, start = null, lineup, maxGrapes }) {
  const [value, setValue] = useState(start);
  last = value;
  return <WineFacts fields={fields} value={value} onChange={(next) => { last = next; setValue(next); }} vocabulary={VOCAB} lineup={lineup} currency="SEK" maxGrapes={maxGrapes} />;
}
const typeInto = (label, text) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: text } });

test('only the fields asked for are shown', () => {
  render(<Harness fields={['grape', 'vintage']} />);
  expect(screen.getByText('Grape')).toBeTruthy();
  expect(screen.getByText('Vintage')).toBeTruthy();
  expect(screen.queryByText('Country')).toBeNull();
  expect(screen.queryByText('Price')).toBeNull();
});

test('a grape is found as it is typed, by its name or a synonym, without minding accents', () => {
  render(<Harness fields={['grape']} />);
  typeInto('Grape', 'shir');
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Syrah' }));
  expect(last.grapes).toEqual([{ id: 'g-sy', name: 'Syrah' }]);
  typeInto('Grape', 'mourve');
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Mourvèdre' }));
  expect(last.grapes.map((g) => g.name)).toEqual(['Syrah', 'Mourvèdre']);
  // A chosen grape is not offered again.
  typeInto('Grape', 'syr');
  expect(screen.queryByRole('button', { name: 'Syrah' })).toBeNull();
});

test('a grape the lists lack is kept as typed; a typed synonym becomes its variety', () => {
  render(<Harness fields={['grape']} />);
  typeInto('Grape', 'Rotgipfler');
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Grape' }), { key: 'Enter' });
  expect(last.grapes).toEqual([{ id: null, name: 'Rotgipfler' }]);
  typeInto('Grape', 'spanna');
  fireEvent.blur(screen.getByRole('textbox', { name: 'Grape' }));
  expect(last.grapes[1]).toEqual({ id: 'g-ne', name: 'Nebbiolo' });
});

test('a guess takes three grapes at most; a grape can be taken off again', () => {
  render(<Harness fields={['grape']} start={{ grapes: [{ id: 'g-ne', name: 'Nebbiolo' }, { id: 'g-sy', name: 'Syrah' }, { id: 'g-mo', name: 'Mourvèdre' }] }} />);
  expect(screen.queryByRole('textbox', { name: 'Grape' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Syrah' }));
  expect(last.grapes.map((g) => g.name)).toEqual(['Nebbiolo', 'Mourvèdre']);
  expect(screen.getByRole('textbox', { name: 'Grape' })).toBeTruthy();
});

test('a chosen country narrows the regions offered', () => {
  render(<Harness fields={['country', 'region']} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'c-fr' } });
  expect(last.country).toEqual({ id: 'c-fr', name: 'France' });
  typeInto('Region', 'u');
  typeInto('Region', 'us');
  expect(screen.queryByRole('button', { name: 'Tuscany' })).toBeNull();
  typeInto('Region', 'bur');
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Burgundy' }));
  expect(last.region).toEqual({ id: 'r-bu', name: 'Burgundy' });
});

test('a vintage is handed on only when it is a whole year, or NV', () => {
  render(<Harness fields={['vintage']} />);
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: '20' } });
  expect(last?.vintage || '').toBe('');
  fireEvent.change(field, { target: { value: '2016' } });
  expect(last.vintage).toBe('2016');
  fireEvent.change(field, { target: { value: '201' } });
  expect(last.vintage).toBe('');
  fireEvent.change(field, { target: { value: 'nv' } });
  expect(last.vintage).toBe('NV');
  fireEvent.change(field, { target: { value: '3016' } });
  expect(last.vintage).toBe('');
});

test('a price is a number, with a comma or a point, in the tasting\'s currency', () => {
  render(<Harness fields={['price']} />);
  expect(screen.getByText('Price (SEK)')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '349,50' } });
  expect(last.price).toBe(349.5);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
  expect(last.price).toBeNull();
});

test('in a semi-blind tasting the glass is matched to a wine of the line-up', () => {
  const lineup = [{ id: 'w1', wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } }, { id: 'w2', wine: { name: 'Chablis', producer: 'Dauvissat', vintage: '2020' } }];
  render(<Harness fields={['wine']} lineup={lineup} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'w2' } });
  expect(last.wine).toBe('w2');
  expect(factsLine(last, ['wine'], { lineup })).toBe('Dauvissat — Chablis 2020');
});

test('the host picks from their own flight by the key the tasters pick by, never by a row\'s own id', () => {
  const flight = [
    { id: 'entry-1', pick: 'key-1', bag: 1, wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } },
    { id: 'entry-2', pick: 'key-2', bag: 2, wine: { name: 'Chablis', producer: 'Dauvissat', vintage: '2020' } },
  ];
  render(<Harness fields={['wine']} lineup={flight} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'key-2' } });
  expect(last.wine).toBe('key-2');
  expect(factsLine(last, ['wine'], { lineup: flight })).toBe('Dauvissat — Chablis 2020');
  expect(factsLine({ wine: 'entry-1' }, ['wine'], { lineup: flight })).toBe('');
});

test('a guess on one line, in the order of the fields asked', () => {
  const guess = { grapes: [{ name: 'Nebbiolo' }], region: { name: 'Piedmont' }, country: { name: 'Italy' }, vintage: '2016', price: 600, appellation: '', producer: '' };
  expect(factsLine(guess, ['grape', 'country', 'region', 'vintage', 'price'], { currency: 'SEK' })).toBe('Nebbiolo · Italy · Piedmont · 2016 · 600 SEK');
  expect(factsLine(guess, ['vintage'])).toBe('2016');
  expect(factsLine(null, ['vintage'])).toBe('');
});
