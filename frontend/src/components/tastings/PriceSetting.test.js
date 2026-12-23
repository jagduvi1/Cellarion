import { useCallback, useState } from 'react';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { plannedHostView, answer } from './__fixtures__/tasting';

// The host shows the wines' prices with the results, or does not: the setting
// stands by the flight, with a price to enter for each wine only once it is on.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: FlightEditor } = await import('./FlightEditor');
const { default: PriceSetting } = await import('./PriceSetting');

// The page around the flight: runs a request and shows the tasting its answer carried (TastingRoom's act).
// A tasting that is to show its prices and has no currency gets the host's own from the server (services/tastingOps).
let server;
let sent;
function Room() {
  const [tasting, setTasting] = useState(server);
  const run = useCallback(async (call) => {
    const body = await (await call).json();
    setTasting(body.tasting);
    return body;
  }, []);
  return (
    <>
      <FlightEditor tasting={tasting} act={run} vocabulary={null} />
      <PriceSetting tasting={tasting} act={run} />
    </>
  );
}
const rowOf = (text) => screen.getByText(text).closest('li');
const setting = () => screen.queryByRole('checkbox', { name: 'Show the wines\' prices with the results' });
const leave = async (field, text) => {
  act(() => { field.focus(); });
  fireEvent.change(field, { target: { value: text } });
  await act(async () => { field.blur(); });
};
/** The host's flight with a price on record for its first wine, in the currency the bottle was bought in. */
const flightView = (over = {}) => {
  const view = plannedHostView(over);
  view.flight[0] = { ...view.flight[0], answer: { ...view.flight[0].answer, price: 600, currency: 'SEK' } };
  return view;
};

beforeEach(() => {
  server = flightView();
  sent = [];
  auth = {
    user: { id: 'u1' },
    apiFetch: vi.fn(async (url, options) => {
      const body = JSON.parse(options.body);
      sent.push([url.replace('/api/tastings/tasting1', ''), body]);
      server = body.answer
        ? { ...server, flight: server.flight.map((row) => (url.endsWith(row.id) ? { ...row, answer: { ...row.answer, ...body.answer, currency: server.currency } } : row)) }
        : { ...server, ...body, ...(body.showPrices && !server.currency ? { currency: 'SEK' } : {}) };
      return answer({ tasting: server });
    }),
  };
});

test('is off until the host turns it on, which gives the tasting their own currency; then each wine shows its price and takes one', async () => {
  render(<Room />);
  expect(setting().checked).toBe(false);
  expect(screen.queryByText('Price')).toBeNull();
  expect(screen.queryByLabelText('Prices are in')).toBeNull();

  await act(async () => { fireEvent.click(setting()); });
  expect(sent).toEqual([['', { showPrices: true }]]);
  expect(setting().checked).toBe(true);
  expect(screen.getByLabelText('Prices are in').value).toBe('SEK');
  // What everyone will read is on the closed row; a wine without a price is not nagged about.
  const [barolo, rioja] = [rowOf('Brovia — Barolo Cannubi 2016'), rowOf('Tondonia — Rioja 2011')];
  expect(barolo.querySelector('summary').textContent).toBe('Price600 SEK');
  expect(rioja.querySelector('summary').textContent).toBe('Price');
  expect(within(rioja).queryByLabelText('Producer')).toBeNull();

  await leave(within(rioja).getByLabelText('Price (SEK)'), '349,5');
  expect(sent[1]).toEqual(['/wines/w-c', { answer: { price: 349.5 } }]);
  expect(rioja.querySelector('summary').textContent).toBe('Price349.50 SEK');

  // Off again: the prices stay on record, and nothing asks for them.
  await act(async () => { fireEvent.click(setting()); });
  expect(sent[2]).toEqual(['', { showPrices: false }]);
  expect(screen.queryByText('Price')).toBeNull();
});

test('a tasting that has a currency keeps it, and the host can choose another', async () => {
  server = flightView({ currency: 'EUR' });
  render(<Room />);
  await act(async () => { fireEvent.click(setting()); });
  expect(sent).toEqual([['', { showPrices: true }]]);
  // The bottle was bought in kronor: its price is on record as that, and is not counted here.
  expect(within(rowOf('Brovia — Barolo Cannubi 2016')).getByText(/On record as 600 SEK, which is not counted/)).toBeTruthy();
  await leave(screen.getByLabelText('Prices are in'), 'usd');
  expect(sent[1]).toEqual(['', { currency: 'USD' }]);
});

test('where other things are guessed the price joins the answer, and is never named as missing', () => {
  server = flightView({ showPrices: true, currency: 'SEK', guessFields: [{ field: 'appellation', points: 10 }] });
  render(<Room />);
  const rioja = rowOf('Tondonia — Rioja 2011');
  expect(rioja.querySelector('summary').textContent).toBe('The answerMissing: Appellation');
  expect(within(rioja).getByLabelText('Price (SEK)')).toBeTruthy();
});

test('where the price is guessed there is nothing to choose: the reveal tells it', () => {
  server = flightView({ currency: 'SEK', guessFields: [{ field: 'price', points: 10 }] });
  render(<Room />);
  expect(setting()).toBeNull();
  expect(rowOf('Tondonia — Rioja 2011').querySelector('summary').textContent).toBe('The answerMissing: Price');
});

test('after the reveal the price alone can still be put right, until the tasting is closed', async () => {
  const revealed = (over) => {
    const view = flightView({ status: 'revealed', showPrices: true, currency: 'SEK', guessFields: [{ field: 'appellation', points: 10 }], ...over });
    return { ...view, flight: view.flight.map((row, i) => ({ ...row, letter: 'ABC'[i], revealed: true })) };
  };
  server = revealed({ can: { ...plannedHostView().can, arrange: false, addWines: false } });
  const { unmount } = render(<Room />);
  const rioja = rowOf('Tondonia — Rioja 2011');
  expect(within(rioja).queryByLabelText('Appellation')).toBeNull();
  await leave(within(rioja).getByLabelText('Price (SEK)'), '300');
  expect(sent).toEqual([['/wines/w-c', { answer: { price: 300 } }]]);
  unmount();

  server = revealed({ status: 'closed', can: { ...plannedHostView().can, edit: false, arrange: false, addWines: false } });
  render(<Room />);
  expect(setting()).toBeNull();
  expect(screen.queryByLabelText('Price (SEK)')).toBeNull();
});
