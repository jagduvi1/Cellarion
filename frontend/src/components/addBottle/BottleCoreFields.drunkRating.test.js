/**
 * The add-bottle form's rating field says what an empty rating shows: the
 * rating of the bottles of this wine and vintage the member drank
 * (GET /api/cellars/:id/drunk-rating). Nothing is copied onto the new
 * bottle, so the field stays empty and the hint goes once a rating is typed.
 */
import { render, screen, act } from '@testing-library/react';
import { vi } from 'vitest';

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch: apiFetchMock }),
}));
vi.mock('../RatingInput', () => ({ default: () => <div /> }));

const BottleCoreFields = (await import('./BottleCoreFields')).default;

const t = (key, opts) => (opts ? `${key} ${JSON.stringify(opts)}` : key);
const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });

function renderFields(bottle, props = {}) {
  return render(
    <BottleCoreFields
      t={t}
      bottleData={{ vintage: '2019', bottleSize: '750ml', rating: '', ratingScale: '5', ...bottle }}
      setBottleData={() => {}}
      numBottles={1}
      setNumBottles={() => {}}
      cellarId="cellar-1"
      wineId="wine-1"
      {...props}
    />,
  );
}

async function settle() {
  await act(async () => { vi.advanceTimersByTime(400); });
  await act(async () => {});
}

beforeEach(() => {
  vi.useFakeTimers();
  apiFetchMock.mockReset();
});
afterEach(() => vi.useRealTimers());

test('an empty rating says it shows the rating of the bottles of this vintage drunk', async () => {
  apiFetchMock.mockResolvedValue(jsonRes({ drunkRating: { rating: 81.3, count: 2 } }));
  renderFields();
  await settle();
  expect(apiFetchMock).toHaveBeenCalledTimes(1);
  expect(apiFetchMock.mock.calls[0][0]).toBe('/api/cellars/cellar-1/drunk-rating?wine=wine-1&vintage=2019');
  expect(screen.getByText(/addBottle\.ratingFromDrunk/).textContent).toContain('"count":2');
  expect(screen.getByText(/addBottle\.ratingFromDrunk/).textContent).toContain('★');
});

test('a rating typed in the form takes the hint away', async () => {
  apiFetchMock.mockResolvedValue(jsonRes({ drunkRating: { rating: 81.3, count: 2 } }));
  renderFields({ rating: 4 });
  await settle();
  expect(screen.queryByText(/addBottle\.ratingFromDrunk/)).toBeNull();
});

test('nothing drunk of this vintage, no hint', async () => {
  apiFetchMock.mockResolvedValue(jsonRes({ drunkRating: null }));
  renderFields();
  await settle();
  expect(screen.queryByText(/addBottle\.ratingFromDrunk/)).toBeNull();
});

test('no registry wine yet, or a vintage still being typed, asks nothing', async () => {
  renderFields({}, { wineId: null });
  await settle();
  renderFields({ vintage: '20' });
  await settle();
  expect(apiFetchMock).not.toHaveBeenCalled();
});

test('a lookup that fails leaves the form without a hint', async () => {
  apiFetchMock.mockRejectedValue(new Error('offline'));
  renderFields();
  await settle();
  expect(screen.queryByText(/addBottle\.ratingFromDrunk/)).toBeNull();
});
