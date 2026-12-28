import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView } from './__fixtures__/tasting';

// "Share the result" is an extra whose code comes with the final results, not
// asked for by anybody. Where it cannot be fetched (the wine bar's Wi-Fi), the
// person keeps reading: no error page, and no reload of the page either.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

/** A tasting of one wine, revealed: its results are final. */
const finished = () => {
  const running = tastingView();
  return { ...running, status: 'revealed', glasses: running.glasses.slice(0, 1), counts: { ...running.counts, wines: 1 } };
};

let reload;
let listener;
const realLocation = window.location;
beforeEach(async () => {
  vi.resetModules();
  window.sessionStorage.clear();
  reload = vi.fn();
  // jsdom's location.reload cannot be replaced; the whole object can.
  delete window.location;
  window.location = { reload, href: 'https://cellarion.app/tastings/tasting1' };
  // As index.js has it.
  listener = (await import('../../utils/chunkReload')).reloadForMissingChunk;
  window.addEventListener('vite:preloadError', listener);
});
afterEach(() => {
  window.removeEventListener('vite:preloadError', listener);
  window.location = realLocation;
  vi.doUnmock('./TastingShare');
});

/** The results as they stand once the picture's code was asked for and `answered`. */
const resultsAfter = async (answered) => {
  const fetching = vi.fn(answered);
  vi.doMock('./TastingShare', fetching);
  const { default: TastingResults } = await import('./TastingResults');
  render(<MemoryRouter><TastingResults tasting={finished()} answers={null} /></MemoryRouter>);
  await waitFor(() => expect(fetching).toHaveBeenCalledTimes(1));
  // React shows a part that arrives late only 0.3 s after its placeholder. The
  // last test below says this wait is long enough to see the button in.
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
};
const expectResultsAlone = () => {
  expect(screen.getByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Share the result' })).toBeNull();
};

test('a fetch that fails leaves the results as they are, without the button and without a reload', async () => {
  await resultsAfter(() => {
    // What a production build does then (Vite's preload helper).
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) throw new TypeError('Failed to fetch dynamically imported module');
    return { default: undefined };
  });
  expectResultsAlone();
  expect(reload).not.toHaveBeenCalled();
});

test('so does one that is answered with nothing', async () => {
  await resultsAfter(() => ({ default: undefined }));
  expectResultsAlone();
});

test('code that arrives brings the button', async () => {
  await resultsAfter(() => ({ default: () => <button type="button">Share the result</button> }));
  expect(screen.getByRole('button', { name: 'Share the result' })).toBeTruthy();
});
