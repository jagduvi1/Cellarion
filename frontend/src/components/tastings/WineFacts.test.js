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
// A type-to-search field is a combobox, and what it suggests are the options of its list.
const pickField = (label) => screen.getByRole('combobox', { name: label });
const typeInto = (label, text) => fireEvent.change(pickField(label), { target: { value: text } });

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
  fireEvent.click(screen.getByRole('option', { name: 'Syrah' }));
  expect(last.grapes).toEqual([{ id: 'g-sy', name: 'Syrah' }]);
  typeInto('Grape', 'mourve');
  fireEvent.click(screen.getByRole('option', { name: 'Mourvèdre' }));
  expect(last.grapes.map((g) => g.name)).toEqual(['Syrah', 'Mourvèdre']);
  // A chosen grape is not offered again.
  typeInto('Grape', 'syr');
  expect(screen.queryByRole('option', { name: 'Syrah' })).toBeNull();
});

test('a grape the lists lack is kept as typed; a typed synonym becomes its variety', () => {
  render(<Harness fields={['grape']} />);
  typeInto('Grape', 'Rotgipfler');
  fireEvent.keyDown(pickField('Grape'), { key: 'Enter' });
  expect(last.grapes).toEqual([{ id: null, name: 'Rotgipfler' }]);
  typeInto('Grape', 'spanna');
  fireEvent.blur(pickField('Grape'));
  expect(last.grapes[1]).toEqual({ id: 'g-ne', name: 'Nebbiolo' });
});

test('a grape typed half is the one variety that begins like it; where none or several do, the page says it is not on the list', () => {
  const unlisted = () => screen.queryAllByText(/is not on the list\.$/).map((line) => line.textContent);
  render(<Harness fields={['grape', 'region']} />);
  typeInto('Grape', 'nebb');
  fireEvent.blur(pickField('Grape'));
  typeInto('Grape', 'shir');
  fireEvent.keyDown(pickField('Grape'), { key: 'Enter' });
  expect(last.grapes).toEqual([{ id: 'g-ne', name: 'Nebbiolo' }, { id: 'g-sy', name: 'Syrah' }]);
  expect(unlisted()).toEqual([]);
  typeInto('Grape', 'Rotgipfler');
  fireEvent.keyDown(pickField('Grape'), { key: 'Enter' });
  expect(unlisted()).toEqual(['“Rotgipfler” is not on the list.']);
  // Two letters are too few to say which one was meant.
  typeInto('Region', 'pi');
  fireEvent.blur(pickField('Region'));
  expect(last.region).toEqual({ id: null, name: 'pi' });
  expect(unlisted()).toEqual(['“Rotgipfler” is not on the list.', '“pi” is not on the list.']);
});

test('nothing is said of a grape the list has by another name, nor while there is no list', () => {
  const grapes = [{ id: null, name: 'Spanna' }];
  const { rerender } = render(<WineFacts fields={['grape']} value={{ grapes }} onChange={() => {}} vocabulary={VOCAB} />);
  expect(screen.queryByText(/is not on the list/)).toBeNull();
  rerender(<WineFacts fields={['grape']} value={{ grapes: [{ id: null, name: 'Rotgipfler' }] }} onChange={() => {}} vocabulary={null} />);
  expect(screen.queryByText(/is not on the list/)).toBeNull();
});

test('a finger that lands on a suggestion to scroll chooses nothing, and the field keeps the focus', () => {
  render(<Harness fields={['grape']} />);
  typeInto('Grape', 'shir');
  fireEvent.pointerDown(screen.getByRole('option', { name: 'Syrah' }));
  fireEvent.pointerCancel(screen.getByRole('option', { name: 'Syrah' }));
  expect(last).toBeNull();
  // false: the mouse down of a tap is prevented, so the field is not left before the click.
  expect(fireEvent.mouseDown(screen.getByRole('option', { name: 'Syrah' }))).toBe(false);
  fireEvent.click(screen.getByRole('option', { name: 'Syrah' }));
  expect(last.grapes).toEqual([{ id: 'g-sy', name: 'Syrah' }]);
});

test('a guess takes three grapes at most; a grape can be taken off again', () => {
  render(<Harness fields={['grape']} start={{ grapes: [{ id: 'g-ne', name: 'Nebbiolo' }, { id: 'g-sy', name: 'Syrah' }, { id: 'g-mo', name: 'Mourvèdre' }] }} />);
  expect(screen.queryByRole('combobox', { name: 'Grape' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Syrah' }));
  expect(last.grapes.map((g) => g.name)).toEqual(['Nebbiolo', 'Mourvèdre']);
  expect(pickField('Grape')).toBeTruthy();
});

test('a chosen country narrows the regions offered', () => {
  render(<Harness fields={['country', 'region']} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: 'c-fr' } });
  expect(last.country).toEqual({ id: 'c-fr', name: 'France' });
  typeInto('Region', 'u');
  typeInto('Region', 'us');
  expect(screen.queryByRole('option', { name: 'Tuscany' })).toBeNull();
  typeInto('Region', 'bur');
  fireEvent.click(screen.getByRole('option', { name: 'Burgundy' }));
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

test('a vintage of two figures is the year that was meant when the field is left; what is none is not left standing', () => {
  const now = new Date().getFullYear();
  const two = (year) => String(year).slice(-2);
  render(<Harness fields={['vintage']} />);
  const field = screen.getByRole('textbox');
  const leaveWith = (text) => {
    fireEvent.change(field, { target: { value: text } });
    fireEvent.blur(field);
    return [field.value, last?.vintage];
  };
  expect(leaveWith('18')).toEqual(['2018', '2018']);
  expect(leaveWith('98')).toEqual(['1998', '1998']);
  // The latest one there has been: this year, and not the next.
  expect(leaveWith(two(now))).toEqual([String(now), String(now)]);
  expect(leaveWith(two(now + 1))).toEqual([String(now - 99), String(now - 99)]);
  expect(leaveWith('201')).toEqual(['', '']);
  expect(leaveWith('NV')).toEqual(['NV', 'NV']);
});

test('a vintage on record that is none by these rules is not cleared by looking at it', () => {
  render(<Harness fields={['vintage']} start={{ vintage: '1865' }} />);
  fireEvent.blur(screen.getByRole('textbox'));
  expect([screen.getByRole('textbox').value, last.vintage]).toEqual(['1865', '1865']);
});

test.each(['appellation', 'vintage', 'producer', 'price'])('the return key leaves the field for the %s, and a phone puts its keyboard away', (field) => {
  render(<Harness fields={[field]} />);
  const input = screen.getByRole('textbox');
  input.focus();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(document.activeElement).toBe(document.body);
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

test('the wine that was chosen stands in full under the field, which a phone cuts off before the year', () => {
  const lineup = [{ id: 'w1', wine: { name: 'Gevrey-Chambertin', producer: 'Louis Jadot', vintage: '2018' } }];
  render(<Harness fields={['wine']} lineup={lineup} />);
  const lines = () => screen.queryAllByText('Louis Jadot — Gevrey-Chambertin 2018', { selector: 'p' });
  expect(lines()).toHaveLength(0);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'w1' } });
  expect(lines()).toHaveLength(1);
});

test('a wine that is poured twice is one choice that says so, and a guess that names it says the wine', () => {
  const lineup = [{ id: 'w1', count: 2, wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } }, { id: 'w2', wine: { name: 'Chablis', producer: 'Dauvissat', vintage: '2020' } }];
  render(<Harness fields={['wine']} lineup={lineup} />);
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['–', 'Brovia — Barolo Cannubi 2016 ×\u00a02', 'Dauvissat — Chablis 2020']);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'w1' } });
  expect(last.wine).toBe('w1');
  expect(factsLine(last, ['wine'], { lineup })).toBe('Brovia — Barolo Cannubi 2016');
});

test('a guess on one line, in the order of the fields asked', () => {
  const guess = { grapes: [{ name: 'Nebbiolo' }], region: { name: 'Piedmont' }, country: { name: 'Italy' }, vintage: '2016', price: 600, appellation: '', producer: '' };
  expect(factsLine(guess, ['grape', 'country', 'region', 'vintage', 'price'], { currency: 'SEK' })).toBe('Nebbiolo · Italy · Piedmont · 2016 · 600 SEK');
  expect(factsLine(guess, ['vintage'])).toBe('2016');
  expect(factsLine(null, ['vintage'])).toBe('');
});

describe('the price field takes decimals as they are typed', () => {
  const typeKeys = (field, keys) => {
    let text = field.value;
    for (const key of keys) { text += key; fireEvent.change(field, { target: { value: text } }); }
  };

  test('"12.5" typed key by key is 12.5, and the field keeps the point', () => {
    render(<Harness fields={['price']} />);
    const field = screen.getByRole('textbox');
    typeKeys(field, ['1', '2', '.']);
    expect(field.value).toBe('12.');
    expect(last.price).toBe(12);
    typeKeys(field, ['5']);
    expect(field.value).toBe('12.5');
    expect(last.price).toBe(12.5);
  });

  test('a comma is a decimal sign too', () => {
    render(<Harness fields={['price']} />);
    const field = screen.getByRole('textbox');
    typeKeys(field, ['1', '2', ',', '5', '0']);
    expect(field.value).toBe('12,50');
    expect(last.price).toBe(12.5);
  });

  test('a price that changes from outside is shown', () => {
    function Outside() {
      const [value, setValue] = useState({ price: 24.9 });
      return (
        <>
          <button type="button" onClick={() => setValue({ price: 31 })}>another</button>
          <WineFacts fields={['price']} value={value} onChange={setValue} vocabulary={VOCAB} />
        </>
      );
    }
    render(<Outside />);
    expect(screen.getByRole('textbox').value).toBe('24.9');
    fireEvent.click(screen.getByRole('button', { name: 'another' }));
    expect(screen.getByRole('textbox').value).toBe('31');
  });
});

describe('what the price field alone cannot say', () => {
  test('a line under the price is read with the field, and is no part of its name', () => {
    render(<WineFacts fields={['price']} value={null} onChange={() => {}} vocabulary={VOCAB} currency="SEK" priceNote="On record as 300 EUR." />);
    const field = screen.getByLabelText('Price (SEK)');
    const note = screen.getByText('On record as 300 EUR.');
    expect(field.getAttribute('aria-describedby')).toBe(note.id);
    expect(note.id).toBeTruthy();
  });

  test('without such a line the field describes itself by nothing', () => {
    render(<WineFacts fields={['price']} value={null} onChange={() => {}} vocabulary={VOCAB} currency="SEK" />);
    expect(screen.getByLabelText('Price (SEK)').hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('the suggestions can be reached and chosen with the keyboard', () => {
  const field = () => pickField('Grape');
  const active = () => document.getElementById(field().getAttribute('aria-activedescendant'));

  test('the field says it has a list, and which suggestion the arrow keys are on', () => {
    render(<Harness fields={['grape']} />);
    expect(field().getAttribute('aria-expanded')).toBe('false');
    typeInto('Grape', 'sy');
    expect(field().getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('listbox');
    expect(field().getAttribute('aria-controls')).toBe(list.id);
    expect(field().getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(active().textContent).toBe('Syrah');
    expect(active().getAttribute('aria-selected')).toBe('true');
  });

  test('arrow keys and Enter choose a suggestion, not the letters typed', () => {
    render(<Harness fields={['grape']} />);
    typeInto('Grape', 'syr');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(last.grapes).toEqual([{ id: 'g-sy', name: 'Syrah' }]);
    expect(field().value).toBe('');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('the arrows go round the list', () => {
    const grapes = [{ id: 'g-me', name: 'Merlot', synonyms: [] }, { id: 'g-mu', name: 'Meunier', synonyms: [] }];
    function Two() {
      const [value, setValue] = useState(null);
      return <WineFacts fields={['grape']} value={value} onChange={setValue} vocabulary={{ ...VOCAB, grapes }} />;
    }
    render(<Two />);
    typeInto('Grape', 'me');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Merlot', 'Meunier']);
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(active().textContent).toBe('Merlot');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(active().textContent).toBe('Meunier');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(active().textContent).toBe('Merlot');
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    expect(active().textContent).toBe('Meunier');
    expect(screen.getAllByRole('option').filter((option) => option.getAttribute('aria-selected') === 'true')).toHaveLength(1);
  });

  test('Tab on a suggestion chooses it, and the letters typed are not stored beside it', () => {
    render(<Harness fields={['grape']} />);
    typeInto('Grape', 'syr');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Tab' });
    fireEvent.blur(field());
    expect(last.grapes).toEqual([{ id: 'g-sy', name: 'Syrah' }]);
  });

  test('Escape closes the list and keeps what was typed', () => {
    render(<Harness fields={['grape']} />);
    typeInto('Grape', 'sy');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(field().value).toBe('sy');
    // Enter then takes the letters as typed: nothing is highlighted any more.
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(last.grapes).toEqual([{ id: null, name: 'sy' }]);
  });

  test('a suggestion can be chosen by a click that comes without a pointer, as a screen reader sends it', () => {
    render(<Harness fields={['grape']} />);
    typeInto('Grape', 'neb');
    fireEvent.click(screen.getByRole('option', { name: 'Nebbiolo' }));
    expect(last.grapes).toEqual([{ id: 'g-ne', name: 'Nebbiolo' }]);
  });
});
