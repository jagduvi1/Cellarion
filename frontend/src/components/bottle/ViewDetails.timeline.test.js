import { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ViewDetails from './ViewDetails';
import { updateBottle } from '../../api/bottles';

// The drink window as a timeline: the status rides on the timeline's marker,
// so the phase is not named twice above the table. The member's own window is
// a timeline too, whose years an editor slides on the bar and saves into the
// fields the edit form writes. Without one, whoever may edit the bottle is
// offered the sliding editor under the sommelier's window.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object') ? a : ((b && typeof b === 'object') ? b : {});
    const text = typeof a === 'string' ? a : (opts.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts[k] ?? ''));
  };
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', roles: [], preferences: {} }, apiFetch: vi.fn() }) }));
vi.mock('../../api/bottles', () => ({ updateBottle: vi.fn() }));
vi.mock('../../api/wines', () => ({ markNotWine: vi.fn() }));
vi.mock('./WineRecordSection', () => ({ default: () => null }));
vi.mock('./ContributePrompt', () => ({ default: () => null }));
vi.mock('./DraftWineBanner', () => ({ default: () => null }));
vi.mock('./PriceHistoryTimeline', () => ({ default: () => null }));
vi.mock('./PriceTrackingToggle', () => ({ default: () => null }));
vi.mock('../CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));

const THIS_YEAR = new Date().getFullYear();
const vintageProfile = {
  status: 'reviewed', vintage: '2018',
  earlyFrom: THIS_YEAR - 2, earlyUntil: THIS_YEAR + 1, peakFrom: THIS_YEAR + 2, peakUntil: THIS_YEAR + 9,
};

const renderDetails = (bottleOver = {}, props = {}) => render(
  <MemoryRouter>
    <ViewDetails
      bottle={{ _id: 'b1', vintage: '2018', status: 'active', quantity: 1, wineDefinition: { _id: 'w1', name: 'Barolo', type: 'red', grapes: [] }, ...bottleOver }}
      rackInfo={null} cellarId="c1" vintageProfile={vintageProfile} priceHistory={[]} currentRelease={null}
      rates={{}} userCurrency="USD" canEdit hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
      {...props}
    />
  </MemoryRouter>
);
const yearOf = (name) => Number(screen.getByRole('slider', { name }).getAttribute('aria-valuenow'));

afterEach(() => { vi.clearAllMocks(); });

test('the timeline carries the status, with no badge of its own, and the table folds into the details', () => {
  renderDetails();
  expect(screen.getByTestId('maturity-timeline')).toBeInTheDocument();
  expect(document.querySelector('.bd-maturity-reviewed > .maturity-badge')).toBeNull();
  expect(document.querySelector('.mt-now-label').className).toContain('maturity-badge--early');
  const table = document.querySelector('.mt-details .bd-maturity-table');
  expect(table).not.toBeNull();
  expect(table).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Show details/ }));
  expect(table).toBeVisible();
});

test("with a personal window the sommelier's marker shows only the year, not its status", () => {
  renderDetails({ drinkFrom: THIS_YEAR - 1, drinkTo: THIS_YEAR + 5 });
  expect(document.querySelector('.bd-maturity-reviewed .mt-now-label').textContent).toBe(String(THIS_YEAR));
});

test('the personal window is a timeline with its own status on the marker', () => {
  renderDetails({ drinkFrom: THIS_YEAR - 1, peakFrom: THIS_YEAR + 1, peakUntil: THIS_YEAR + 3, drinkTo: THIS_YEAR + 5 });
  const own = screen.getByTestId('personal-window');
  const label = own.querySelector('.mt-now-label');
  expect(label.textContent).toBe(`${THIS_YEAR} · bottleDetail.personalEarly`);
  expect(label.className).toContain('maturity-badge--early');
  expect(own.querySelectorAll('.mt-seg')).toHaveLength(3);
  // The sommelier's timeline below stays, without a status of its own.
  expect(document.querySelector('.bd-maturity-reviewed .mt-now-label').textContent).toBe(String(THIS_YEAR));
});

test('someone who cannot edit: the timeline without Adjust, and no offer of a window', () => {
  const { unmount } = renderDetails({ drinkFrom: THIS_YEAR - 1, drinkTo: THIS_YEAR + 5 }, { canEdit: false });
  expect(within(screen.getByTestId('personal-window')).getByTestId('maturity-timeline')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Adjust your drink window' })).toBeNull();
  unmount();
  renderDetails({}, { canEdit: false });
  expect(screen.queryByTestId('personal-window')).toBeNull();
});

test('Adjust: a handle moves by keyboard and stops at its neighbour; Save sends the four fields and patches the page', async () => {
  const stored = { drinkFrom: THIS_YEAR - 1, peakFrom: THIS_YEAR + 2, peakUntil: THIS_YEAR + 5, drinkTo: THIS_YEAR + 5 };
  updateBottle.mockResolvedValue({ ok: true, json: async () => ({ bottle: { _id: 'b1', ...stored } }) });
  const onBottleChange = vi.fn();
  renderDetails({ drinkFrom: THIS_YEAR - 1, peakFrom: THIS_YEAR + 1, peakUntil: THIS_YEAR + 3, drinkTo: THIS_YEAR + 5 }, { onBottleChange });
  fireEvent.click(screen.getByRole('button', { name: 'Adjust your drink window' }));
  const peakUntil = screen.getByRole('slider', { name: 'Peak until' });
  expect(peakUntil).toHaveAttribute('aria-valuetext', `Peak until ${THIS_YEAR + 3}`);
  fireEvent.keyDown(peakUntil, { key: 'PageUp' });
  // Five years on would pass the window's end: it stops there.
  expect(yearOf('Peak until')).toBe(THIS_YEAR + 5);
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Peak from' }), { key: 'ArrowUp' });
  expect(yearOf('Peak from')).toBe(THIS_YEAR + 2);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onBottleChange).toHaveBeenCalledWith(stored));
  expect(updateBottle).toHaveBeenCalledWith(expect.anything(), 'b1', stored);
  expect(screen.queryByRole('slider')).toBeNull();
});

// The sommelier's section: the one whose heading is "Aging & maturity".
const sommSection = () => screen.getByText('bottleDetail.sommMaturity').closest('.bd-section');

test("no window yet: 'Set your own window' sits under the sommelier's timeline and starts the handles on its years", async () => {
  const created = { drinkFrom: THIS_YEAR - 2, peakFrom: THIS_YEAR + 2, peakUntil: THIS_YEAR + 9, drinkTo: THIS_YEAR + 9 };
  updateBottle.mockResolvedValue({ ok: true, json: async () => ({ bottle: { _id: 'b1', ...created } }) });
  const onBottleChange = vi.fn();
  renderDetails({}, { onBottleChange });
  // No "Your drink window" section holding only a link.
  expect(screen.queryByTestId('personal-window')).toBeNull();
  expect(screen.queryByText('bottleDetail.personalWindow')).toBeNull();
  const offer = within(sommSection()).getByTestId('personal-window-offer');
  // Below the sommelier's timeline, in the same section.
  const sommTimeline = within(sommSection()).getByTestId('maturity-timeline');
  expect(sommTimeline.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(within(offer).getByRole('button', { name: 'Set your own window' }));
  // The editor opens right there.
  expect(within(offer).getAllByRole('slider')).toHaveLength(4);
  // Early from THIS_YEAR - 2, peak THIS_YEAR + 2 … + 9 and no late phase: the window ends with the peak.
  expect([yearOf('Drink from'), yearOf('Peak from'), yearOf('Peak until'), yearOf('Drink until')])
    .toEqual([THIS_YEAR - 2, THIS_YEAR + 2, THIS_YEAR + 9, THIS_YEAR + 9]);
  expect(screen.queryByRole('button', { name: 'Remove my window' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onBottleChange).toHaveBeenCalledWith(created));
  expect(updateBottle).toHaveBeenCalledWith(expect.anything(), 'b1', created);
});

test('a wine the sommelier has not reviewed yet: the offer is there too, from this year to five years on', () => {
  renderDetails({}, { vintageProfile: { status: 'pending', vintage: '2018' } });
  const offer = within(sommSection()).getByTestId('personal-window-offer');
  fireEvent.click(within(offer).getByRole('button', { name: 'Set your own window' }));
  expect(screen.getAllByRole('slider')).toHaveLength(2);
  expect([yearOf('Drink from'), yearOf('Drink until')]).toEqual([THIS_YEAR, THIS_YEAR + 5]);
});

test('no sommelier section (an unknown vintage): the offer gets a small section of its own', () => {
  const { unmount } = renderDetails({ vintage: 'Unknown' });
  expect(screen.queryByText('bottleDetail.sommMaturity')).toBeNull();
  const own = screen.getByTestId('personal-window');
  expect(own).toHaveTextContent('bottleDetail.personalWindow');
  expect(within(own).getByRole('button', { name: 'Set your own window' })).toBeInTheDocument();
});

test('a window made under the sommelier\'s moves to its own section with the keyboard on Adjust; removed, the offer is back', async () => {
  const created = { drinkFrom: THIS_YEAR, peakFrom: null, peakUntil: null, drinkTo: THIS_YEAR + 5 };
  updateBottle.mockResolvedValue({ ok: true, json: async () => ({ bottle: { _id: 'b1', ...created } }) });
  function Page() {
    const [bottle, setBottle] = useState({ _id: 'b1', vintage: '2018', status: 'active', quantity: 1, wineDefinition: { _id: 'w1', name: 'Barolo', type: 'red', grapes: [] } });
    return (
      <MemoryRouter>
        <ViewDetails
          bottle={bottle} rackInfo={null} cellarId="c1" vintageProfile={{ status: 'pending', vintage: '2018' }} priceHistory={[]} currentRelease={null}
          rates={{}} userCurrency="USD" canEdit hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
          onBottleChange={(patch) => setBottle((b) => ({ ...b, ...patch }))}
        />
      </MemoryRouter>
    );
  }
  render(<Page />);
  fireEvent.click(screen.getByRole('button', { name: 'Set your own window' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const adjust = await screen.findByRole('button', { name: 'Adjust your drink window' });
  expect(within(screen.getByTestId('personal-window')).getByTestId('maturity-timeline')).toBeInTheDocument();
  expect(screen.queryByTestId('personal-window-offer')).toBeNull();
  // The focus moves in an effect of the section that has just mounted.
  await waitFor(() => expect(adjust).toHaveFocus());

  updateBottle.mockResolvedValue({ ok: true, json: async () => ({ bottle: { _id: 'b1', drinkFrom: null, peakFrom: null, peakUntil: null, drinkTo: null } }) });
  fireEvent.click(adjust);
  fireEvent.click(screen.getByRole('button', { name: 'Remove my window' }));
  const offer = await screen.findByTestId('personal-window-offer');
  expect(screen.queryByTestId('personal-window')).toBeNull();
  await waitFor(() => expect(within(offer).getByRole('button', { name: 'Set your own window' })).toHaveFocus());
});

test('a drink that is not wine gets no drink-window offer', () => {
  renderDetails({ wineDefinition: { _id: 'w1', name: 'IPA', type: 'other', grapes: [], nonWine: true } });
  expect(screen.queryByRole('button', { name: /Set your own/ })).toBeNull();
});

test("the offer waits for the sommelier's profile, which the handles start from", () => {
  const { rerender } = renderDetails({}, { vintageProfile: null });
  expect(screen.queryByRole('button', { name: 'Set your own window' })).toBeNull();
  rerender(
    <MemoryRouter>
      <ViewDetails
        bottle={{ _id: 'b1', vintage: '2018', status: 'active', quantity: 1, wineDefinition: { _id: 'w1', name: 'Barolo', type: 'red', grapes: [] } }}
        rackInfo={null} cellarId="c1" vintageProfile={vintageProfile} priceHistory={[]} currentRelease={null}
        rates={{}} userCurrency="USD" canEdit hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
      />
    </MemoryRouter>
  );
  expect(screen.getByRole('button', { name: 'Set your own window' })).toBeInTheDocument();
});
