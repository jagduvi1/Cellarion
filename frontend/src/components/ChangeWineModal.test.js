import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ChangeWineModal from './ChangeWineModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, opts) => (opts && opts.count !== undefined ? `${k}:${opts.count}` : k) }),
}));

let api;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: api }) }));
// The registry search itself is WineSearchPicker's business: stand in with a
// button that picks one wine.
vi.mock('./WineSearchPicker', () => ({
  default: ({ selected, onSelect }) => (selected
    ? <span>picked {selected.name} <button type="button" onClick={() => onSelect(null)}>clear</button></span>
    : <button type="button" onClick={() => onSelect({ _id: 'w-red', name: 'Châteauneuf-du-Pape', producer: 'Domaine du Vieux Lazaret' })}>pick</button>),
}));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  api = vi.fn(async () => ok({ bottle: {}, alsoMoved: 0 }));
});

test('nothing can be confirmed before a wine is picked; then ONE request moves the bottle', async () => {
  const onChanged = vi.fn();
  render(<ChangeWineModal bottleId="b1" currentLabel="Domaine du Vieux Lazaret — Châteauneuf-du-Pape Blanc" onClose={() => {}} onChanged={onChanged} />);
  expect(screen.getByText('changeWine.confirm')).toBeDisabled();
  fireEvent.click(screen.getByText('pick'));
  fireEvent.click(screen.getByText('changeWine.confirm'));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ alsoMoved: 0 })));
  const [url, init] = api.mock.calls[0];
  expect(url).toBe('/api/bottles/b1/change-wine');
  expect(JSON.parse(init.body)).toEqual({ wineDefinitionId: 'w-red' });
});

test('with a lot, the box moves the other bottles of the wine and vintage too', async () => {
  api = vi.fn(async () => ok({ bottle: {}, alsoMoved: 2 }));
  const onChanged = vi.fn();
  render(<ChangeWineModal bottleId="b1" lotCount={2} onClose={() => {}} onChanged={onChanged} />);
  fireEvent.click(screen.getByText('pick'));
  fireEvent.click(screen.getByLabelText(/changeWine.alsoLot:2/));
  fireEvent.click(screen.getByText('changeWine.confirm'));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ alsoMoved: 2 })));
  expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ wineDefinitionId: 'w-red', applyToLot: true });
});

test('a refusal is shown and nothing is reported as changed', async () => {
  api = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'The bottle is already this wine', code: 'same_wine' }) }));
  const onChanged = vi.fn();
  render(<ChangeWineModal bottleId="b1" onClose={() => {}} onChanged={onChanged} />);
  fireEvent.click(screen.getByText('pick'));
  fireEvent.click(screen.getByText('changeWine.confirm'));
  expect(await screen.findByRole('alert')).toHaveTextContent('The bottle is already this wine');
  expect(onChanged).not.toHaveBeenCalled();
});

test('says what to do when the right wine is not in the list', () => {
  render(<ChangeWineModal bottleId="b1" onClose={() => {}} onChanged={() => {}} />);
  expect(screen.getByText('changeWine.notListed')).toBeInTheDocument();
});

// Opened from a curator's message that names the wine: nothing to search for.
describe('opened with the wine a curator named', () => {
  const SUGGESTED = { _id: 'w-riserva', name: 'Barolo Riserva', producer: 'Pira', type: 'red' };

  test('the wine is already chosen, said to be the curators\' suggestion, and one confirm moves the bottle there', async () => {
    const onChanged = vi.fn();
    render(<ChangeWineModal bottleId="b1" currentLabel="Pira — Barolo" initialWine={SUGGESTED} onClose={() => {}} onChanged={onChanged} />);

    expect(screen.getByText(/picked Barolo Riserva/)).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('changeWine.suggested');
    // No list is being searched, so its "not in the list" way out waits.
    expect(screen.queryByText('changeWine.notListed')).not.toBeInTheDocument();
    // Nothing moves until the member confirms.
    expect(api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('changeWine.confirm'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ wine: SUGGESTED })));
    expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ wineDefinitionId: 'w-riserva' });
  });

  test('the member can clear it and pick another: the suggestion line goes with it', () => {
    render(<ChangeWineModal bottleId="b1" initialWine={SUGGESTED} onClose={() => {}} onChanged={() => {}} />);
    fireEvent.click(screen.getByText('clear'));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByText('changeWine.notListed')).toBeInTheDocument();
    expect(screen.getByText('changeWine.confirm')).toBeDisabled();
    fireEvent.click(screen.getByText('pick'));
    // Their own pick is not the curators' suggestion.
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByText('changeWine.confirm')).not.toBeDisabled();
  });

  test('the lot choice is still theirs to make', async () => {
    api = vi.fn(async () => ok({ bottle: {}, alsoMoved: 1 }));
    render(<ChangeWineModal bottleId="b1" lotCount={1} initialWine={SUGGESTED} onClose={() => {}} onChanged={() => {}} />);
    fireEvent.click(screen.getByLabelText(/changeWine.alsoLot:1/));
    fireEvent.click(screen.getByText('changeWine.confirm'));
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({ wineDefinitionId: 'w-riserva', applyToLot: true });
  });

  test('opened the ordinary way there is no suggestion', () => {
    render(<ChangeWineModal bottleId="b1" onClose={() => {}} onChanged={() => {}} />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
