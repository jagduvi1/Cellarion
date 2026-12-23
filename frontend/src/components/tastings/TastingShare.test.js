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
    expect(card.querySelector('li').textContent).toContain('Average rank 1.25');
    expect(card.textContent).not.toContain('pts');
  });

  // Flights that were ranked one by one: [letter, flight, place, average].
  const byFlight = (flights, rows) => finished({
    method: 'rank', counts: { wines: rows.length, flights, tasters: 3, revealed: rows.length },
    glasses: rows.map(([letter, flight, rank, average]) => {
      const made = glass([letter, rank, average, { name: `Wine called ${letter}`, producer: '', vintage: '2020' }]);
      return { ...made, flight };
    }),
  });

  test('of flights that were ranked one by one is the first of each, named by its flight, and gives no wine a place among them', async () => {
    // The first of the second flight has the best average of the evening: that says nothing beside another flight.
    renderResults(byFlight(2, [['A', 1, 2, 2.5], ['B', 1, 1, 1.75], ['C', 2, 1, 1], ['D', 2, 2, 2]]));
    const card = await pressed();
    const rows = [...card.querySelectorAll('li')];
    expect(rows.map((li) => li.textContent)).toEqual(['Flight 1Wine called B 2020 · Average rank 1.75', 'Flight 2Wine called C 2020 · Average rank 1']);
    expect(card.querySelector('ol')).toBeNull();
    expect(card.querySelector('.tasting-share-rank')).toBeNull();
    expect(card.textContent).toContain('4 wines');
  });

  test('of many flights holds three, in the order they were poured; a flight nobody ranked has no first, and two that share one say so', async () => {
    renderResults(byFlight(5, [
      ['A', 1, 1, 1], ['B', 2, null, null], ['C', 3, 1, 1.5], ['D', 3, 1, 1.5], ['E', 4, 1, 1], ['F', 5, 1, 1],
    ]));
    const rows = [...(await pressed()).querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual(['Flight 1Wine called A 2020 · Average rank 1', 'Flight 3Wine called C 2020 · Average rank 1.5 · +1 more', 'Flight 4Wine called E 2020 · Average rank 1']);
  });

  test('of a vertical says which year came where: a vintage never stands in the text that can be cut', async () => {
    const tasting = finished();
    const names = { name: 'Grand Vin de Léoville du Marquis de Las Cases', producer: 'Château Léoville Las Cases' };
    ['2005', '2010', '2000', '1996'].forEach((vintage, i) => { tasting.glasses[i].wine = { ...names, vintage }; });
    renderResults(tasting);
    const card = await pressed();
    const rows = [...card.querySelectorAll('li')];
    // B, D and A, in the order of the results.
    expect(rows.map((li) => li.querySelector('.tasting-share-figure').textContent)).toEqual(['2010 · 93pts', '1996 · 88pts', '2005 · 84pts']);
    for (const li of rows) expect(li.querySelector('.tasting-share-wine-name').textContent).toBe(`${names.producer} — ${names.name}`);
  });

  test('of a wine or an evening whose name is too long for its lines ends it with an ellipsis; one that fits stays whole', async () => {
    // A browser at 20 characters a line, three lines to a box: jsdom lays nothing out.
    const box = (lines) => ({ configurable: true, get() { return 20 * lines(Math.ceil(this.textContent.length / 20)); } });
    const layout = [['scrollHeight', box((n) => n)], ['clientHeight', box((n) => Math.min(n, 3))]];
    layout.forEach(([key, value]) => Object.defineProperty(HTMLElement.prototype, key, value));
    try {
      const long = 'Zeltinger Sonnenuhr Riesling Trockenbeerenauslese Goldkapsel Versteigerung';
      const tasting = finished({ name: 'The evening of all the wines that we kept for far too long together' });
      tasting.glasses[1].wine = { name: long, producer: 'Markus Molitor', vintage: '2015' };
      renderResults(tasting);
      const card = await pressed();
      const [first, second] = [...card.querySelectorAll('.tasting-share-wine-name')].map((el) => el.textContent);
      expect(first).toMatch(/^Markus Molitor — Zeltinger Sonnenuhr .+…$/);
      expect(first.length).toBeGreaterThan(50);
      expect(first.length).toBeLessThanOrEqual(60);
      expect(second).toBe('Dauvissat — Chablis Les Clos');
      expect(card.querySelector('.tasting-share-name').textContent).toMatch(/^The evening of all the wines that .+…$/);
    } finally {
      layout.forEach(([key]) => delete HTMLElement.prototype[key]);
    }
  });

  test('of a place shared by more wines than there is room for says so', async () => {
    const tasting = finished();
    tasting.glasses = tasting.glasses.map((g) => ({ ...g, result: { ...g.result, rank: 1, average: 90 } }));
    const { unmount } = renderResults(tasting);
    const figures = [...(await pressed()).querySelectorAll('.tasting-share-figure')].map((el) => el.textContent);
    expect(figures).toEqual(['2011 · 90pts', '2016 · 90pts', '2021 · 90pts · +1 more']);
    unmount();

    // Two wines that share a place and both stand on the card: nothing is missing.
    toBlob.mockClear();
    const pair = finished();
    pair.glasses = pair.glasses.map((g) => (g.letter === 'A' ? { ...g, result: { ...g.result, rank: 2, average: 88 } } : g));
    renderResults(pair);
    expect((await pressed()).textContent).not.toContain('more');
  });

  test('of a tasting nobody gave a date says the day it was held', async () => {
    renderResults(finished({ date: null, startedAt: '2026-11-07T18:00:00.000Z' }));
    expect((await pressed()).textContent).toMatch(/November 7, 2026|7 November 2026/);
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
