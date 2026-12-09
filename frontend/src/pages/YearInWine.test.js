import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { fullYear, testT } from '../components/yearInWine/__fixtures__/yearInWine';

// Your year in wine: behind its flag, the run-through on the first visit to a
// year and the full page after it, what it cost covered until asked for, and
// a picture to share that carries the cost only when its owner chose to see
// it and to add it.

vi.mock('react-i18next', async () => {
  const { testT: t } = await import('../components/yearInWine/__fixtures__/yearInWine');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../components/BetaBadge', () => ({ default: ({ feature }) => <span data-testid="beta-badge">{feature}</span> }));
vi.mock('../hooks/useTaxonomyNames', () => ({ default: () => ({ byId: {}, byName: { Italy: 'Italien' } }) }));
vi.mock('html-to-image', () => ({ toBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: YearInWine } = await import('./YearInWine');
const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
const { toBlob } = await import('html-to-image');

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
let answer;
let api;

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
  };
}

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}</div>;
}

const renderPage = (at = '/year-in-wine/2025') => render(
  <MemoryRouter initialEntries={[at]}>
    <Routes>
      <Route path="/year-in-wine" element={<YearInWine />} />
      <Route path="/year-in-wine/:year" element={<YearInWine />} />
      <Route path="/statistics" element={<Where />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  answer = fullYear();
  api = vi.fn(async () => ok({ yearInWine: answer }));
  auth = { apiFetch: api, user: { id: 'u1', preferences: { earlyAccess: true } } };
  __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'beta' }]);
});

afterEach(() => {
  __setFeatureFlagsForTest([]);
  vi.unstubAllGlobals();
});

test('with the feature off the page is not there: it goes to Statistics, and asks nothing', async () => {
  __setFeatureFlagsForTest([]);
  renderPage();
  expect(await screen.findByTestId('where')).toHaveTextContent('/statistics');
  expect(api).not.toHaveBeenCalled();
});

test('the year asked for is read in the browser\'s time zone', async () => {
  renderPage('/year-in-wine/2024');
  await screen.findByText('yearInWine.story.skip');
  const url = api.mock.calls[0][0];
  expect(url).toMatch(/^\/api\/stats\/year-in-wine\?year=2024&tz=/);
  expect(decodeURIComponent(url.split('tz=')[1])).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('a year that is not one goes to the default year, without asking', async () => {
  for (const bad of ['/year-in-wine/20x5', '/year-in-wine/1999', `/year-in-wine/${new Date().getFullYear() + 1}`]) {
    const { unmount } = renderPage(bad);
    await screen.findByText('yearInWine.story.skip');
    expect(api.mock.calls.at(-1)[0]).not.toMatch(/year=(20x5|1999)/);
    unmount();
  }
});

test('the first visit plays the run-through; Skip opens the full page, and the next visit starts there', async () => {
  const first = renderPage();
  await screen.findByText('yearInWine.story.skip');
  expect(screen.queryByText('yearInWine.watchAgain')).toBeNull();
  fireEvent.click(screen.getByText('yearInWine.story.skip'));

  expect(await screen.findByText('yearInWine.watchAgain')).toBeInTheDocument();
  expect(window.localStorage.getItem('yearInWine.seen.2025')).toBe('1');
  // Every card, and a wine opens its bottle page.
  const cards = document.querySelector('.yiw-cards');
  expect(within(cards).getByText('Barolo Cannubi').closest('a')).toHaveAttribute('href', '/cellars/c1/bottles/b1');
  expect(within(cards).getByText('Italien')).toBeInTheDocument();
  first.unmount();

  renderPage();
  expect(await screen.findByText('yearInWine.watchAgain')).toBeInTheDocument();
  expect(screen.queryByText('yearInWine.story.skip')).toBeNull();
});

test('the full page shows every card as a poster with its drawing, and the picture has the glass and the months', async () => {
  window.localStorage.setItem('yearInWine.seen.2025', '1');
  renderPage();
  await screen.findByText('yearInWine.watchAgain');
  const cards = document.querySelector('.yiw-cards');
  expect(cards.querySelectorAll('.yiw-poster')).toHaveLength(14);
  expect(cards.querySelector('.yiw-card-opened .yiw-wall').querySelectorAll('.yiw-bottle')).toHaveLength(9);
  expect(cards.querySelector('.yiw-card-colours .yiw-glass')).not.toBeNull();
  expect(within(cards).getByText(/^yearInWine\.months\.peak:/).textContent).toContain('"count":3');
  expect(cards.querySelectorAll('.yiw-card-favourites .yiw-topbars li')).toHaveLength(2);
  expect(cards.querySelector('.yiw-card-best .yiw-stars-fill').style.getPropertyValue('--w')).toBe('90%');
  // Four of five in their window: four fifths of the ring, less the line's round ends.
  expect(Number(cards.querySelector('.yiw-card-window .yiw-ring-value').style.getPropertyValue('--dash'))).toBeCloseTo(239.3, 1);
  // A drawing is decoration beside the same figure in words.
  expect(cards.querySelector('.yiw-wall')).toHaveAttribute('aria-hidden', 'true');
  expect(cards.querySelector('.yiw-months')).toHaveAttribute('aria-hidden', 'true');

  const picture = document.querySelector('.yiw-share-card');
  expect(picture.querySelector('.yiw-glass')).not.toBeNull();
  expect(picture.querySelector('.yiw-months.is-compact')).not.toBeNull();
  expect(picture.querySelector('.yiw-stars')).not.toBeNull();
});

test('the glass in the picture carries its colours itself: the copy that becomes the image has no stylesheet', async () => {
  window.localStorage.setItem('yearInWine.seen.2025', '1');
  renderPage();
  await screen.findByText('yearInWine.watchAgain');
  const shapes = document.querySelectorAll('.yiw-share-card .yiw-glass > path, .yiw-share-card .yiw-glass rect');
  expect(shapes.length).toBeGreaterThanOrEqual(5);
  for (const shape of shapes) {
    expect(shape.getAttribute('fill')).toBeTruthy();
    expect(shape.getAttribute('class')).toBeNull();
  }
});

describe('a year opens when it is over', () => {
  const thisYear = new Date().getFullYear();

  test.each([['everyone'], ['beta']])(
    'the running year is locked (flag %s, early access on): its address goes to the last full year, and it is never asked for',
    async (state) => {
      __setFeatureFlagsForTest([{ key: 'yearInWine', state }]);
      renderPage(`/year-in-wine/${thisYear}`);
      await screen.findByText('yearInWine.story.skip');
      expect(api).toHaveBeenCalledTimes(1);
      expect(api.mock.calls[0][0]).toContain(`year=${thisYear - 1}&`);
      expect(api.mock.calls[0][0]).not.toContain(`year=${thisYear}`);
    },
  );

  test('the way on to the next year stops at the last one that is open', async () => {
    __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'everyone' }]);
    window.localStorage.setItem(`yearInWine.seen.${thisYear - 1}`, '1');
    answer = fullYear({ year: thisYear - 1 });
    renderPage(`/year-in-wine/${thisYear - 1}`);
    await screen.findByText('yearInWine.watchAgain');
    const years = document.querySelector('.yiw-years');
    expect(within(years).getAllByRole('link')).toHaveLength(1);
    expect(within(years).getByRole('link')).toHaveAttribute('href', `/year-in-wine/${thisYear - 2}`);
  });
});

test('a reader who asked for less motion gets the full page at once', async () => {
  vi.stubGlobal('matchMedia', vi.fn((query) => ({ matches: query.includes('prefers-reduced-motion: reduce'), media: query })));
  renderPage();
  expect(await screen.findByText('yearInWine.watchAgain')).toBeInTheDocument();
  expect(screen.queryByText('yearInWine.story.skip')).toBeNull();
});

test('a year with nothing in it says so, with no cards and no picture', async () => {
  answer = { ...fullYear(), level: 'none', opened: { total: 0, drank: 0, gifted: 0, sold: 0, other: 0 }, money: null };
  renderPage();
  expect(await screen.findByText(testT('yearInWine.empty', { year: 2025 }))).toBeInTheDocument();
  expect(screen.queryByText('yearInWine.share.title')).toBeNull();
});

test('looking at a year answers its New Year invitation, even when the run-through is left half-way', async () => {
  renderPage();
  await screen.findByText('yearInWine.story.skip');
  expect(window.localStorage.getItem('yearInWine.invited.2025')).toBe('1');
  // The run-through was not finished: the year is not marked as watched.
  expect(window.localStorage.getItem('yearInWine.seen.2025')).toBeNull();
});

test('a year with nothing in it leaves the invitation alone', async () => {
  answer = { ...fullYear(), level: 'none', opened: { total: 0, drank: 0, gifted: 0, sold: 0, other: 0 }, money: null };
  renderPage();
  await screen.findByText(testT('yearInWine.empty', { year: 2025 }));
  expect(window.localStorage.getItem('yearInWine.invited.2025')).toBeNull();
});

test('a failed read is said in words, not a blank page', async () => {
  api.mockResolvedValueOnce({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({ error: 'boom' }) });
  renderPage();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('boom')).toBeNull();
});

describe('what it cost', () => {
  beforeEach(() => { window.localStorage.setItem('yearInWine.seen.2025', '1'); });

  test('starts covered; the picture goes without it until it is open and picked', async () => {
    renderPage();
    await screen.findByText('yearInWine.watchAgain');
    const picture = () => document.querySelector('.yiw-share-card');
    expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();
    expect(within(picture()).queryByText('yearInWine.money.spent')).toBeNull();

    const [without, withCost] = screen.getAllByRole('radio');
    expect(without).toBeChecked();
    expect(withCost).toBeDisabled();
    expect(screen.getByText('yearInWine.share.costCovered')).toBeInTheDocument();

    fireEvent.click(screen.getByText('yearInWine.money.show'));
    // The page shows it now; the picture still does not until it is picked.
    expect(screen.getAllByText('yearInWine.money.spent').length).toBe(1);
    expect(withCost).not.toBeDisabled();
    expect(within(picture()).queryByText('yearInWine.money.spent')).toBeNull();

    fireEvent.click(withCost);
    expect(within(picture()).getByText('yearInWine.money.spent')).toBeInTheDocument();
  });

  test('"I\'d rather not know" keeps it covered, and the picture without it', async () => {
    renderPage();
    await screen.findByText('yearInWine.watchAgain');
    fireEvent.click(screen.getByText('yearInWine.money.decline'));
    expect(screen.getByText('yearInWine.money.declined')).toBeInTheDocument();
    expect(screen.getAllByRole('radio')[1]).toBeDisabled();
  });

  test('a year with no prices has no cost card and no choice', async () => {
    answer = fullYear({ money: null });
    renderPage();
    await screen.findByText('yearInWine.watchAgain');
    expect(screen.queryByText('yearInWine.money.dare')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });
});

test('the picture carries no name and no drink-window years', async () => {
  window.localStorage.setItem('yearInWine.seen.2025', '1');
  auth.user.username = 'cellarowner';
  renderPage();
  await screen.findByText('yearInWine.watchAgain');
  // Each piece of text by itself: side by side, two figures would read as one.
  const walker = document.createTreeWalker(document.querySelector('.yiw-share-card'), NodeFilter.SHOW_TEXT);
  const pieces = [];
  while (walker.nextNode()) pieces.push(walker.currentNode.nodeValue);
  const text = pieces.join(' ');
  expect(text).not.toContain('cellarowner');
  // Its only years: the year itself.
  expect(text.match(/(?<!\d)(19|20)\d\d(?!\d)/g)).toEqual(['2025']);
});

test('without a share sheet the picture is downloaded', async () => {
  window.localStorage.setItem('yearInWine.seen.2025', '1');
  // jsdom has no object URLs.
  const createObjectURL = vi.fn(() => 'blob:x');
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  renderPage();
  await screen.findByText('yearInWine.watchAgain');
  fireEvent.click(screen.getByText('yearInWine.share.download'));
  await waitFor(() => expect(click).toHaveBeenCalled());
  expect(toBlob).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ pixelRatio: 3 }));
  expect(createObjectURL).toHaveBeenCalled();
  click.mockRestore();
  delete URL.createObjectURL;
  delete URL.revokeObjectURL;
});
