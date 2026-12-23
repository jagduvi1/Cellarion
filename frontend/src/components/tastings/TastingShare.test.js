import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView } from './__fixtures__/tasting';

// "Share the result": the first three wines of a finished tasting as a
// picture that leaves the group, so nothing on it says who was there or what
// anyone thought. The picture is read here as the card handed to html-to-image.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('html-to-image', () => ({ toBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));

const { default: TastingResults } = await import('./TastingResults');
const { toBlob } = await import('html-to-image');

const WINES = [
  ['A', 3, 84.4, { name: 'Rioja', producer: 'Tondonia', vintage: '2011' }],
  ['B', 1, 92.6, { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' }],
  ['C', 4, 80, { name: 'Morgon', producer: 'Foillard', vintage: '2021' }],
  ['D', 2, 88, { name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2020' }],
];
const glass = ([letter, rank, average, wine]) => ({
  letter, flight: 1, revealed: true, wine, broughtBy: 'Benedikte', askDrunk: false,
  my: { score: 91, scale: '100', note: 'my own words' },
  result: { average, low: 79, high: 97, spread: 3.1, count: 3, rank, mostDivisive: false, myDelta: 1 },
  scores: [
    { taster: 't-host', score: 79, scale: '100', note: 'corked, said Hanna' },
    { taster: 't-me', score: 91, scale: '100', note: 'my own words' },
    { taster: 't-ben', score: 97, scale: '100', note: 'the best tonight' },
  ],
});
/** A tasting whose every wine is revealed: four wines, and three tasters with names to look for. */
const finished = (over = {}) => tastingView({
  name: 'Friday flight', status: 'revealed', date: '2027-01-15T18:00:00.000Z', host: { name: 'Hannelore' },
  me: { tasterId: 't-me', role: 'taster', state: 'joined', guest: false, name: 'Josefine', scale: '100', holdsKey: false },
  tasters: [
    { id: 't-host', name: 'Hannelore', role: 'host', state: 'joined', guest: false, me: false },
    { id: 't-me', name: 'Josefine', role: 'taster', state: 'joined', guest: false, me: true },
    { id: 't-ben', name: 'Benedikte', role: 'taster', state: 'joined', guest: true, me: false },
  ],
  counts: { wines: 4, flights: 1, tasters: 3, revealed: 4 },
  glasses: WINES.map(glass),
  ...over,
});
const renderResults = (tasting) => render(<MemoryRouter><TastingResults tasting={tasting} answers={null} /></MemoryRouter>);
const shareButton = () => screen.findByRole('button', { name: 'Share the result' });
/** Press the button; the card the picture was made of. */
const pressed = async () => {
  fireEvent.click(await shareButton());
  await waitFor(() => expect(toBlob).toHaveBeenCalled());
  return toBlob.mock.calls[0][0];
};

let click;
beforeEach(() => {
  toBlob.mockClear();
  toBlob.mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => {
  click.mockRestore();
  delete URL.createObjectURL;
  delete URL.revokeObjectURL;
  delete navigator.share;
  delete navigator.canShare;
});

describe('the picture', () => {
  test('holds the tasting, its first three wines in order with their averages, and how many wines and tasters there were', async () => {
    renderResults(finished());
    const card = await pressed();
    const rows = [...card.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^1.*Brovia — Barolo Cannubi 2016.*93pts$/);
    expect(rows[1]).toMatch(/^2.*Dauvissat — Chablis Les Clos 2020.*88pts$/);
    expect(rows[2]).toMatch(/^3.*Tondonia — Rioja 2011.*84pts$/);
    expect(card.textContent).not.toContain('Morgon');
    expect(card.textContent).toContain('Cellarion');
    expect(card.textContent).toContain('Friday flight');
    expect(card.textContent).toMatch(/2027/);
    expect(card.textContent).toContain('4 wines · 3 tasters');
  });

  test('names no taster, no host and no bringer, and carries nobody\'s own score or note', async () => {
    renderResults(finished());
    const card = await pressed();
    // On the page beside it they all are.
    expect(document.body.textContent).toContain('Benedikte');
    for (const theirs of ['Hannelore', 'Josefine', 'Benedikte', 'corked', 'my own words', 'the best tonight', '79', '91', '97']) {
      expect(card.outerHTML).not.toContain(theirs);
    }
  });

  test('of a ranked tasting says that its figure is an average rank, where low is good', async () => {
    const tasting = finished({ method: 'rank' });
    tasting.glasses = tasting.glasses.map((g) => ({ ...g, result: { ...g.result, average: g.result.rank + 0.25 } }));
    renderResults(tasting);
    const card = await pressed();
    expect(card.querySelector('li').textContent).toContain('average rank 1.3');
    expect(card.textContent).not.toContain('pts');
  });

  test('of a tasting whose guests have been deleted still counts the tasters who scored', async () => {
    renderResults(finished({ status: 'closed', counts: { wines: 4, flights: 1, tasters: 1, revealed: 4 } }));
    expect((await pressed()).textContent).toContain('4 wines · 3 tasters');
  });
});

describe('who is offered it, and when', () => {
  test('a guest is, like everyone else in the tasting', async () => {
    renderResults(finished({ me: { tasterId: 't-ben', role: 'taster', state: 'joined', guest: true, name: 'Benedikte', scale: '100', holdsKey: false } }));
    expect(await shareButton()).toBeTruthy();
  });

  test('nobody while a wine is still hidden, nor where nobody scored any', async () => {
    const running = finished({ status: 'running' });
    running.glasses[2] = { letter: 'C', flight: 1, revealed: false, wine: null, my: null };
    const { unmount } = renderResults(running);
    // The code of the picture has had its time to load.
    await import('./TastingShare');
    await waitFor(() => expect(screen.getByText(/not revealed yet/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Share the result' })).toBeNull();
    unmount();

    const silent = finished();
    silent.glasses = silent.glasses.map((g) => ({ ...g, scores: [], result: { average: null, low: null, high: null, spread: null, count: 0, rank: null, mostDivisive: false, myDelta: null } }));
    renderResults(silent);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Share the result' })).toBeNull();
  });
});

describe('where the picture goes', () => {
  const withShareSheet = (share) => {
    navigator.canShare = vi.fn(() => true);
    navigator.share = share;
  };

  test('to the share sheet, as a file, where the browser can', async () => {
    withShareSheet(vi.fn(async () => {}));
    renderResults(finished());
    await pressed();
    await waitFor(() => expect(navigator.share).toHaveBeenCalled());
    const { files, title } = navigator.share.mock.calls[0][0];
    expect(title).toBe('Friday flight');
    expect(files[0].type).toBe('image/png');
    expect(click).not.toHaveBeenCalled();
  });

  test('closing the share sheet is no error, and downloads nothing', async () => {
    withShareSheet(vi.fn(async () => { throw new DOMException('closed', 'AbortError'); }));
    renderResults(finished());
    await pressed();
    await waitFor(async () => expect((await shareButton()).disabled).toBe(false));
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a browser that shares no files, or a share that fails, downloads it', async () => {
    const { unmount } = renderResults(finished());
    await pressed();
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    unmount();

    withShareSheet(vi.fn(async () => { throw new DOMException('too late', 'NotAllowedError'); }));
    renderResults(finished());
    await pressed();
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
  });

  test('a picture that cannot be made is said, and can be tried again', async () => {
    toBlob.mockResolvedValue(null);
    renderResults(finished());
    await pressed();
    expect((await screen.findByRole('alert')).textContent).toBe('yearInWine.share.failed');
    expect((await shareButton()).disabled).toBe(false);
  });
});
