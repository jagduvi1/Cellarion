import { useCallback, useState } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { tastingView, plannedHostView, answer, deferred } from './__fixtures__/tasting';
import { memberSession } from '../../utils/tastingSession';

// Putting a wine in a tasting with the search as it is: what is sent for a
// bottle, for a wine of the registry and for one typed in. The registry holds
// a wine without its vintage, and the line-up of a semi-blind tasting takes two
// bottles for one wine only when their vintages say the same.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: YourBottle } = await import('./YourBottle');
const { default: FlightEditor } = await import('./FlightEditor');

const WINE = { _id: 'w1', name: 'Barolo Cannubi', producer: 'Brovia' };
const FOUND = { bottles: [{ _id: 'b1', vintage: '2016', wine: WINE }], consumed: [], wines: [WINE] };
const lobby = (over = {}) => tastingView({
  bring: true, keyHolder: 'bringers', mode: 'semi_blind', status: 'planned', glasses: null, myWines: [],
  can: { ...tastingView().can, bring: true, score: false }, ...over,
});
let sent;
let served;

/** The page around it: runs a request and shows the tasting its answer carried (TastingRoom's act). */
function Room({ start, host = false }) {
  const [tasting, setTasting] = useState(start);
  const run = useCallback(async (call) => {
    const res = await call;
    const body = await res.json();
    if (!res.ok) return null;
    if (body.tasting) setTasting(body.tasting);
    return body;
  }, []);
  return host ? <FlightEditor tasting={tasting} act={run} vocabulary={null} /> : <YourBottle tasting={tasting} session={memberSession(auth.apiFetch)} act={run} vocabulary={null} />;
}
const field = () => screen.getByPlaceholderText('Search your cellar or the registry, or type a wine');
const year = () => screen.getByLabelText('Vintage');
const add = () => screen.getByRole('button', { name: 'Add Wine' });
/** Type in the search and pick the `nth` answer: the bottles come before the wines of the registry. */
const pick = async (nth) => {
  fireEvent.change(field(), { target: { value: 'barolo' } });
  const options = await screen.findAllByRole('button', { name: /^Barolo Cannubi/ });
  fireEvent.click(options[nth]);
};
const wines = () => sent.map((body) => body.wines);

beforeEach(() => {
  sent = [];
  served = async (body) => answer({ tasting: lobby(), added: body.wines.length, skipped: [] });
  auth = {
    user: { id: 'u1' },
    apiFetch: vi.fn(async (url, options = {}) => {
      if (url.startsWith('/api/journal/wine-search')) return answer(FOUND);
      const body = JSON.parse(options.body);
      sent.push(body);
      return served(body);
    }),
  };
});

test('a wine picked from the registry search is asked for its year, and goes out with it', async () => {
  render(<Room start={lobby()} />);
  await pick(1);
  // The registry holds none, so nothing is sent before they could say it.
  expect(sent).toEqual([]);
  expect(document.activeElement).toBe(year());
  fireEvent.change(year(), { target: { value: '2016' } });
  await act(async () => { fireEvent.click(add()); });
  expect(wines()).toEqual([[{ wineId: 'w1', vintage: '2016' }]]);
  // And the field is empty for the next one.
  await waitFor(() => expect(field().value).toBe(''));
  expect(screen.queryByLabelText('Vintage')).toBeNull();
});

test('the host is asked the same, and the wine joins the flight it would have', async () => {
  render(<Room host start={plannedHostView()} />);
  await pick(1);
  fireEvent.change(year(), { target: { value: 'nv' } });
  await act(async () => { fireEvent.keyDown(year(), { key: 'Enter' }); });
  expect(wines()).toEqual([[{ wineId: 'w1', vintage: 'NV', flight: 1 }]]);
});

test('a year nobody knows is left empty; one that is only half typed, or still to come, is not sent as none', async () => {
  render(<Room start={lobby()} />);
  await pick(1);
  for (const half of ['201', String(new Date().getFullYear() + 1), '1066', 'N']) {
    fireEvent.change(year(), { target: { value: half } });
    expect([half, add().disabled]).toEqual([half, true]);
    fireEvent.keyDown(year(), { key: 'Enter' });
  }
  expect(sent).toEqual([]);
  fireEvent.change(year(), { target: { value: '' } });
  await act(async () => { fireEvent.click(add()); });
  expect(wines()).toEqual([[{ wineId: 'w1' }]]);
});

test('a bottle of their own has its year, so it goes in the moment it is picked', async () => {
  render(<Room start={lobby()} />);
  await pick(0);
  await waitFor(() => expect(wines()).toEqual([[{ bottleId: 'b1' }]]));
  expect(screen.queryByLabelText('Vintage')).toBeNull();
});

test('two quick taps add the wine once, and one that was not added keeps the wine and its year', async () => {
  const onItsWay = deferred();
  served = () => onItsWay.promise;
  render(<Room start={lobby()} />);
  await pick(1);
  fireEvent.change(year(), { target: { value: '2016' } });
  fireEvent.click(add());
  fireEvent.click(add());
  fireEvent.keyDown(year(), { key: 'Enter' });
  await act(async () => { onItsWay.resolve(answer({ error: 'no' }, 500)); });
  expect(sent).toHaveLength(1);
  expect([field().value, year().value]).toEqual(['Barolo Cannubi', '2016']);
});

test('a late one is asked about by its year too, and another search forgets the year of the wine before', async () => {
  render(<Room start={lobby({ status: 'running', glasses: tastingView().glasses, myWines: [{ id: 'my-1', letter: 'B', wine: { name: 'Rioja', producer: '', vintage: '' }, answer: {} }] })} />);
  await pick(1);
  fireEvent.change(year(), { target: { value: '2016' } });
  fireEvent.click(add());
  expect(await screen.findByText(/^Brovia Barolo Cannubi 2016 gets the next letter/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
  await waitFor(() => expect(screen.queryByText(/gets the next letter/)).toBeNull());
  expect(sent).toEqual([]);

  await pick(1);
  fireEvent.change(year(), { target: { value: '2015' } });
  await pick(1);
  expect(year().value).toBe('');
});
