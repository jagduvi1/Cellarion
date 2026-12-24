import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { answer } from '../../components/tastings/__fixtures__/tasting';

// The page of a published write-up, as somebody who was not there reads it: the
// host's text as text, the group's figures, and a way to report it that asks for
// no account. It is kept out of every index.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: TastingWriteup } = await import('./TastingWriteup');

const LINK = 'LINKLINKLINKLINKLINKLI';
const wine = (letter, over = {}) => ({ letter, flight: null, name: `Wine ${letter}`, producer: '', vintage: '', wineId: null, rank: null, average: null, count: 0, mostDivisive: false, ...over });
const PAGE = {
  name: 'Barolo night', date: '2026-11-20T19:00:00.000Z', mode: 'blind', method: 'score', scale: '100', text: 'C was the surprise.\nBy far.\n\n<script>alert(1)</script> www.example.com',
  wines: [
    wine('C', { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', wineId: 'w1', rank: 1, average: 91.4, count: 7, mostDivisive: true }),
    wine('A', { name: 'Chablis', rank: 2, average: 88, count: 6 }),
    wine('B', { rank: 3, average: null, count: 1 }),
    wine('D'),
  ],
};
let served;
let fetchMock;
const renderPage = () => render(
  <HelmetProvider>
    <MemoryRouter initialEntries={[`/tastings/writeup/${LINK}`]}>
      <Routes><Route path="/tastings/writeup/:token" element={<TastingWriteup />} /></Routes>
    </MemoryRouter>
  </HelmetProvider>,
);
const rows = () => within(screen.getByRole('article')).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  auth = { user: null, loading: false, apiFetch: vi.fn(async () => answer({ reported: true }, 201)) };
  served = async () => answer({ page: PAGE });
  fetchMock = vi.fn(async (url, options = {}) => (options.method === 'POST' ? answer({ reported: true }, 201) : served()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('the wines stand by place, each with its letter, the group\'s average on its scale and how many scored it', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { level: 1, name: 'Barolo night' })).toBeTruthy();
  expect(String(fetchMock.mock.calls[0][0])).toMatch(new RegExp(`/api/tasting-writeups/${LINK}$`));
  expect(rows()).toEqual([
    '1CBrovia — Barolo Cannubi 2016Most divisive91pts7 scores', '2AChablis88pts6 scores', '3BWine B–1 scores', '–DWine D–',
  ]);
  // A link only where anyone may open the wine.
  expect(within(screen.getByRole('article')).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/wines/w1']);
  expect(screen.getByText('Blind')).toBeTruthy();
  expect(screen.getByText('4 wines')).toBeTruthy();
  expect(screen.getByText(/20.*2026|2026.*20/)).toBeTruthy();
});

test('a wine from a faulty bottle stands last with that said of it, and no figure beside its name, scored or ranked', async () => {
  const corked = wine('E', { name: 'Corked', producer: 'Somebody', faulty: true, count: null });
  served = async () => answer({ page: { ...PAGE, wines: [PAGE.wines[1], corked] } });
  const { unmount } = renderPage();
  await screen.findByRole('article');
  expect(rows()).toEqual(['2AChablis88pts6 scores', '–ESomebody — CorkedFaulty bottle, not counted']);
  unmount();
  served = async () => answer({ page: { ...PAGE, method: 'rank', scale: null, wines: [wine('A', { rank: 1, average: 1, count: 3 }), corked] } });
  renderPage();
  await screen.findByRole('article');
  expect(rows()).toEqual(['1AWine AAverage rank 13 tasters', '–ESomebody — CorkedFaulty bottle, not counted']);
});

test('ranked wines have an average rank, flight by flight, and say where fewer ranked one', async () => {
  served = async () => answer({ page: {
    ...PAGE, method: 'rank', scale: null,
    wines: [wine('B', { flight: 1, rank: 1, average: 1.25, count: 4 }), wine('A', { flight: 1, rank: 2, average: 1.67, count: 3 }), wine('C', { flight: 2, rank: 1, average: 1, count: 4 })],
  } });
  renderPage();
  await screen.findByRole('article');
  expect(rows()).toEqual(['1BWine BFlight 1Average rank 1.254 tasters', '2AWine AFlight 1Average rank 1.67Ranked by 3 of 4', '1CWine CFlight 2Average rank 14 tasters']);
});

test('the host\'s text is shown as text: a blank line is a paragraph, and nothing in it is markup or a link', async () => {
  renderPage();
  const [first, second] = [await screen.findByText(/^C was the surprise/), screen.getByText(/example\.com/)];
  expect(first.textContent).toBe('C was the surprise.\nBy far.');
  expect(second.textContent).toBe('<script>alert(1)</script> www.example.com');
  expect(document.querySelector('article script, article a[href*="example"]')).toBeNull();
});

test('it asks not to be indexed, by a tag on the page and by a header on every address under /tastings/', async () => {
  renderPage();
  await screen.findByRole('article');
  await waitFor(() => expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, nofollow'));
  await waitFor(() => expect(document.title).toBe('Barolo night · Cellarion'));
  // A crawler that runs no script reads the header alone; ^~ keeps the static-file rule, which sends none, from taking an address over.
  const nginx = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../nginx.conf'), 'utf8');
  const at = nginx.indexOf('location ^~ /tastings/ {');
  expect(at).toBeGreaterThan(-1);
  const block = nginx.slice(at, nginx.indexOf('\n    }', at));
  expect(block).toMatch(/add_header X-Robots-Tag\s+"noindex, nofollow" always;/);
  expect(block).toMatch(/try_files\s+\/index\.html =404;/);
  expect(block).toMatch(/include\s+\/etc\/nginx\/snippets\/security-headers\.conf;/);
});

test('a page that is gone says so, and one that could not be fetched can be asked for again', async () => {
  served = async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404);
  const { unmount } = renderPage();
  expect(await screen.findByText('This page is not available. Its host may have taken it down.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Report' })).toBeNull();
  unmount();

  served = async () => { throw new TypeError('Failed to fetch'); };
  renderPage();
  await screen.findByRole('alert');
  served = async () => answer({ page: PAGE });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
  expect(await screen.findByRole('article')).toBeTruthy();
});

test('a request that hangs is given up, and the page says that there is no connection', async () => {
  vi.useFakeTimers();
  served = () => new Promise(() => {});
  renderPage();
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
});

describe('reporting it', () => {
  const report = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByRole('button', { name: 'Submit Report' }).disabled).toBe(true);
    fireEvent.change(form.getByRole('combobox'), { target: { value: 'harassment' } });
    fireEvent.change(form.getByRole('textbox'), { target: { value: ' It is about me ' } });
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Submit Report' })); });
  };
  const body = { method: 'POST', body: JSON.stringify({ reason: 'harassment', details: 'It is about me' }) };

  test('takes no account: a reader without one sends it, and is thanked', async () => {
    renderPage();
    await report();
    const [url, options] = fetchMock.mock.calls.at(-1);
    expect(String(url)).toMatch(new RegExp(`/api/tasting-writeups/${LINK}/report$`));
    expect(options).toMatchObject(body);
    expect(options.headers.Authorization).toBeUndefined();
    expect(screen.getByText(/^Thank you for your report/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create an account' })).toBeTruthy();
  });

  test('of a member goes with their account, and they are not asked to make one', async () => {
    auth.user = { id: 'u1' };
    renderPage();
    await report();
    expect(auth.apiFetch).toHaveBeenCalledWith(`/api/tasting-writeups/${LINK}/report`, expect.objectContaining(body));
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Create an account' })).toBeNull();
  });

  test('says where to write to, since not every report is kept and the answer does not tell', async () => {
    renderPage();
    await report();
    const thanks = within(screen.getByRole('dialog'));
    expect(thanks.getByText(/^Contact Support/)).toBeTruthy();
    // The address stands in the policy.
    expect(thanks.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('/privacy#tastings');
  });

  test('that was refused says why and keeps what was written', async () => {
    fetchMock.mockImplementation(async (url, options = {}) => (options.method === 'POST' ? answer({ error: 'You have sent several reports today. Try again tomorrow.' }, 429) : served()));
    renderPage();
    await report();
    expect(screen.getByText('You have sent several reports today. Try again tomorrow.')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('textbox').value).toBe(' It is about me ');
  });
});
