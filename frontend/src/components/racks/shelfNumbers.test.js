import { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import en from '../../locales/en/translation.json';
import fr from '../../locales/fr/translation.json';

// The numbers beside the shelves, everywhere the racks page shows one: Shelf
// view, the cabinet fields of the new-rack form, and the edit dialog. They
// must agree with each other, and with "Shelf 1 is" while it is being changed.
// The real texts, so a test reads what a member reads.
let texts = en;
vi.mock('react-i18next', () => {
  const t = (key, opts) => {
    const values = typeof opts === 'object' && opts ? opts : {};
    const at = (k) => k.split('.').reduce((o, part) => o?.[part], texts);
    const plural = values.count === undefined ? undefined : at(`${key}_${values.count === 1 ? 'one' : 'other'}`);
    const text = plural ?? at(key) ?? (typeof opts === 'string' ? opts : key);
    return String(text).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
  };
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => false }));
vi.mock('../BetaBadge', () => ({ default: () => null }));

const ShelfView = (await import('./ShelfView')).default;
const EditRackModal = (await import('./EditRackModal')).default;
const NewRackForm = (await import('./NewRackForm')).default;

afterEach(() => { texts = en; });

const cabinet = (over = {}) => ({
  _id: 'r1', name: 'Fridge', type: 'cabinet', rows: 3, cols: 4, typeConfig: { shelfRows: [1, 1, 1], twoDeep: false }, slots: [], ...over,
});
const openShelf = (over = {}) => ({
  _id: 'r2', name: 'Shelf', type: 'shelf', rows: 3, cols: 2, typeConfig: { bottlesPerCell: 1, backCols: 0 }, slots: [], ...over,
});
const field = () => screen.getByLabelText('Shelf 1 is');

describe('Shelf view', () => {
  // Each shelf drawn, top of the picture first: its name and its first slot.
  const drawn = (container) => [...container.querySelectorAll('svg > g')].map((g) => ({
    name: g.querySelector('.shelf-view-shelf-label').textContent,
    firstSlot: Number(within(g).getAllByRole('button')[0].getAttribute('aria-label').match(/\d+/)[0]),
  }));

  test.each([['a cabinet', cabinet, [1, 5, 9]], ['an open shelf', openShelf, [1, 3, 5]]])(
    '%s: the numbers follow the setting, the picture does not', (_, rack, slots) => {
      const names = { top: ['Shelf 1', 'Shelf 2', 'Shelf 3'], bottom: ['Shelf 3', 'Shelf 2', 'Shelf 1'] };
      const { container, rerender } = render(<ShelfView rack={rack({ shelfOneAt: 'top' })} />);
      expect(drawn(container)).toEqual(names.top.map((name, i) => ({ name, firstSlot: slots[i] })));
      rerender(<ShelfView rack={rack({ shelfOneAt: 'bottom' })} />);
      expect(drawn(container)).toEqual(names.bottom.map((name, i) => ({ name, firstSlot: slots[i] })));
      // Stored without the setting: from the bottom.
      rerender(<ShelfView rack={rack()} />);
      expect(drawn(container).map((s) => s.name)).toEqual(names.bottom);
    },
  );

  test('the back view numbers the shelves the same way', () => {
    const { container } = render(<ShelfView rack={cabinet({ typeConfig: { shelfRows: [2, 2, 2], twoDeep: true }, shelfOneAt: 'top' })} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Back view' }));
    expect(drawn(container)).toEqual([{ name: 'Shelf 1', firstSlot: 5 }, { name: 'Shelf 2', firstSlot: 13 }, { name: 'Shelf 3', firstSlot: 21 }]);
  });

  test('the shelf name is translated, and a longer word gets the room it needs', () => {
    const tall = openShelf({ rows: 12, shelfOneAt: 'top' });
    const labelEnd = (container) => Number(container.querySelector('.shelf-view-shelf-label').getAttribute('x'));
    const { container, unmount } = render(<ShelfView rack={tall} />);
    const english = labelEnd(container);
    unmount();
    texts = fr;
    const { container: french } = render(<ShelfView rack={tall} />);
    expect(drawn(french)[11].name).toBe(fr.racks.cabinetShelfN.replace('{{n}}', '12'));
    expect(labelEnd(french)).toBeGreaterThan(english);
  });
});

describe('the edit dialog', () => {
  const open = (rack) => {
    const onSave = vi.fn(async () => ({ ok: true }));
    const { container, unmount } = render(<EditRackModal rack={rack} onSave={onSave} onClose={vi.fn()} />);
    const save = async () => {
      fireEvent.click(screen.getByRole('button', { name: en.racks.saveRack }));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      return onSave.mock.calls[0][0];
    };
    const names = () => [...(container.ownerDocument.querySelectorAll('.rack-shelf-name'))].map((el) => el.textContent);
    return { save, names, unmount };
  };

  test('a rack without the setting shows "the bottom shelf", and a rename does not write it', async () => {
    for (const rack of [cabinet(), openShelf()]) {
      const { save, unmount } = open(rack);
      expect(field()).toHaveValue('bottom');
      expect(field()).toHaveDisplayValue('the bottom shelf');
      fireEvent.change(screen.getByDisplayValue(rack.name), { target: { value: 'New name' } });
      expect(await save()).toEqual({ name: 'New name', group: '' });
      unmount();
    }
  });

  test('changed alone it is sent alone: no shelves, no word of the numbering', async () => {
    const { save } = open(cabinet({ renumberedAt: '2026-12-20T10:00:00.000Z' }));
    fireEvent.change(field(), { target: { value: 'top' } });
    expect(await save()).toEqual({ name: 'Fridge', group: '', shelfOneAt: 'top' });
  });

  test('changed and changed back it is not sent', async () => {
    const { save } = open(openShelf());
    fireEvent.change(field(), { target: { value: 'top' } });
    fireEvent.change(field(), { target: { value: 'bottom' } });
    expect(await save()).toEqual({ name: 'Shelf', group: '' });
  });

  test('the shelves of the form are renamed as the setting is changed, their order stays', () => {
    const { names } = open(cabinet({ typeConfig: { shelfRows: [1, 2, 3], twoDeep: false } }));
    const rows = () => screen.getAllByLabelText(/^Shelf \d+ rows$/).map((i) => [i.getAttribute('aria-label'), i.value]);
    expect(names()).toEqual(['Shelf 3', 'Shelf 2', 'Shelf 1']);
    expect(rows()).toEqual([['Shelf 3 rows', '1'], ['Shelf 2 rows', '2'], ['Shelf 1 rows', '3']]);
    fireEvent.change(field(), { target: { value: 'top' } });
    // Nothing moved, so no shelf says it "was" another one.
    expect(names()).toEqual(['Shelf 1', 'Shelf 2', 'Shelf 3']);
    expect(rows()).toEqual([['Shelf 1 rows', '1'], ['Shelf 2 rows', '2'], ['Shelf 3 rows', '3']]);
    expect(screen.getByRole('button', { name: 'Move shelf 1 up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move shelf 3 down' })).toBeDisabled();
  });

  test('"was shelf" names the number the shelf had, counted the way the form counts', () => {
    const { names } = open(cabinet());
    // From the bottom a new shelf at the bottom gives every other one a higher number.
    fireEvent.click(screen.getByRole('button', { name: 'Add a shelf' }));
    expect(names()).toEqual(['Shelf 4 · was shelf 3', 'Shelf 3 · was shelf 2', 'Shelf 2 · was shelf 1', 'Shelf 1 · new']);
    fireEvent.change(field(), { target: { value: 'top' } });
    expect(names()).toEqual(['Shelf 1', 'Shelf 2', 'Shelf 3', 'Shelf 4 · new']);
    fireEvent.click(screen.getByRole('button', { name: 'Move shelf 1 down' }));
    expect(names()).toEqual(['Shelf 1 · was shelf 2', 'Shelf 2 · was shelf 1', 'Shelf 3', 'Shelf 4 · new']);
  });

  test('from the bottom, taking out the top shelf leaves the numbers of the others alone', () => {
    const { names } = open(cabinet());
    fireEvent.click(screen.getByRole('button', { name: 'Remove shelf 3' }));
    expect(names()).toEqual(['Shelf 2', 'Shelf 1']);
  });

  test('a rack of another type has no such field', () => {
    for (const rack of [{ ...openShelf(), type: 'grid', typeConfig: {} }, { ...openShelf(), isModular: true, modules: [] }]) {
      const { unmount } = open(rack);
      expect(screen.queryByLabelText('Shelf 1 is')).toBeNull();
      unmount();
    }
  });
});

describe('the new-rack form', () => {
  let held;
  function Page({ start }) {
    const [newRack, setNewRack] = useState({ name: '', shelfOneAt: 'top', ...start });
    held = newRack;
    return <NewRackForm newRack={newRack} setNewRack={setNewRack} onTypeChange={() => {}} onSubmit={() => {}} saving={false} />;
  }

  test('a cabinet starts from the top, and its shelves follow the field', () => {
    render(<Page start={{ type: 'cabinet', rows: 3, cols: 4, typeConfig: { shelfRows: [1, 2, 3] } }} />);
    const rows = () => screen.getAllByLabelText(/^Shelf \d+ rows$/).map((i) => [i.getAttribute('aria-label'), i.value]);
    expect(field()).toHaveDisplayValue('the top shelf');
    expect(rows()).toEqual([['Shelf 1 rows', '1'], ['Shelf 2 rows', '2'], ['Shelf 3 rows', '3']]);
    fireEvent.change(field(), { target: { value: 'bottom' } });
    expect(rows()).toEqual([['Shelf 3 rows', '1'], ['Shelf 2 rows', '2'], ['Shelf 1 rows', '3']]);
    expect(held).toMatchObject({ shelfOneAt: 'bottom', typeConfig: { shelfRows: [1, 2, 3] } });
  });

  test('an open shelf has the field too; a grid does not', () => {
    const { unmount } = render(<Page start={{ type: 'shelf', rows: 3, cols: 2, typeConfig: {} }} />);
    expect(field()).toHaveValue('top');
    unmount();
    render(<Page start={{ type: 'grid', rows: 3, cols: 2, typeConfig: {} }} />);
    expect(screen.queryByLabelText('Shelf 1 is')).toBeNull();
  });
});
