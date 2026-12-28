import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView } from './__fixtures__/tasting';

// "The evening in numbers", above the results: each sentence only when it
// says something, and the prices of the wines only where the host shows them.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: TastingResults } = await import('./TastingResults');

const TASTERS = [['t-host', 'Hanna'], ['t-me', 'Me'], ['t-anna', 'Anna'], ['t-ben', 'Ben']]
  .map(([id, name]) => ({ id, name, role: id === 't-host' ? 'host' : 'taster', state: 'joined', guest: false, me: id === 't-me' }));
const glass = (letter, average, rank, over = {}) => ({
  letter, flight: 1, revealed: true, wine: { name: `Wine ${letter}`, producer: '', vintage: '', wineId: null }, my: null,
  result: { average, count: 4, spread: 1, low: average - 1, high: average + 1, rank, mostDivisive: false, myDelta: null }, scores: [], askDrunk: false, ...over,
});
const winner = (forFirst, forSecond, over = {}) => ({ first: 'A', second: 'C', forFirst, forSecond, undecided: 0, clear: false, ...over });
const pair = (a, b) => ({ a, b, difference: 1.5, wines: 5 });
const to = (taster) => ({ taster, difference: 1.5, wines: 5 });
const VALUE = [{ letter: 'B', price: 25, currency: 'USD', perPoint: 0.4 }, { letter: 'A', price: 1200, currency: 'USD', perPoint: 17.6 }];

/** The results of an evening that is over, as a taster reads them; `stats` as the server worked them out. */
const results = (stats, over = {}) => tastingView({
  status: 'revealed', tasters: TASTERS, counts: { wines: 3, flights: 1, tasters: 4, revealed: 3 },
  glasses: [glass('A', 88.33, 1), glass('B', 86.25, 2), glass('C', 80, 3)],
  stats: stats && { winner: null, value: null, palates: null, ...stats },
  ...over,
});
const show = (view) => render(<MemoryRouter><TastingResults tasting={view} answers={null} /></MemoryRouter>);
const title = () => screen.queryByText('The evening in numbers');
const sentences = () => [...document.querySelectorAll('.tasting-numbers li')].map((li) => li.textContent);

test('the winner, the best value, whose palate was closest and who judged alike, above the ranking', () => {
  show(results({
    winner: winner(5, 1, { clear: true }), value: VALUE,
    palates: { mine: { closest: to('t-anna'), furthest: to('t-ben') }, closestPair: pair('t-anna', 't-ben') },
  }));
  expect(sentences()).toEqual([
    'A clear winner: A over C, 5 to 1',
    'Best value: B, 86 points at 25 USD',
    'Your palate was closest to Anna\'s',
    'Most alike: Anna and Ben',
  ]);
  const card = title().closest('.tasting-card');
  const ranking = document.querySelector('.tasting-ranking');
  expect(card.compareDocumentPosition(ranking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a group that was split is told so, not given a winner', () => {
  show(results({ winner: winner(3, 3) }));
  expect(sentences()).toEqual(['Too close to call between A and C (3 to 3)']);
});

test('it is not called close when most preferred the wine with the lower average, or when the two are level and one had the votes', () => {
  // One or two very high scores put A first; the vote was not close at all.
  for (const votes of [winner(1, 5), winner(1, 8), winner(0, 3), winner(5, 1), winner(2, 1)]) {
    const { unmount } = show(results({ winner: votes }));
    expect([votes.forFirst, votes.forSecond, title()]).toEqual([votes.forFirst, votes.forSecond, null]);
    unmount();
  }
  // One vote short of two thirds, on either side, it was.
  for (const [forFirst, forSecond] of [[5, 3], [3, 5]]) {
    const { unmount } = show(results({ winner: winner(forFirst, forSecond) }));
    expect(sentences()).toEqual([`Too close to call between A and C (${forFirst} to ${forSecond})`]);
    unmount();
  }
});

test('where nobody preferred either wine there was no vote to tell of', () => {
  show(results({ winner: winner(0, 0, { undecided: 3 }) }));
  expect(title()).toBeNull();
});

test('nobody is called the most alike where only one pair could be compared, however many are at the table', () => {
  const mine = { closest: to('t-ben'), furthest: to('t-ben') };
  show(results({ palates: { mine, closestPair: null } }));
  expect(title()).toBeNull();
});

test('two tasters are no group: nothing is said of a winner, or of who is most alike', () => {
  show(results({
    winner: winner(2, 0), palates: { mine: { closest: to('t-host'), furthest: to('t-host') }, closestPair: null },
  }, { tasters: TASTERS.slice(0, 2), counts: { wines: 3, flights: 1, tasters: 2, revealed: 3 } }));
  expect(title()).toBeNull();
  // One of three who liked both the same is a judge as well.
  show(results({ winner: winner(1, 1, { undecided: 1 }) }));
  expect(sentences()).toEqual(['Too close to call between A and C (1 to 1)']);
});

test('one priced wine alone is not the best of anything, and stars are written as stars', () => {
  const { unmount } = show(results({ value: VALUE.slice(0, 1) }));
  expect(title()).toBeNull();
  unmount();
  show(results({ value: VALUE }, { scale: '5', glasses: [glass('A', 4.33, 1), glass('B', 4.17, 2)] }));
  expect(sentences()).toEqual(['Best value: B, 4.2★ at 25 USD']);
});

test('a guest reads the same sentences, with their own palate where theirs can be compared', () => {
  const palates = { mine: { closest: to('t-ben'), furthest: to('t-anna') }, closestPair: pair('t-host', 't-me') };
  const { unmount } = show(results({ palates }, { me: { ...tastingView().me, guest: true } }));
  expect(sentences()).toEqual(['Your palate was closest to Ben\'s', 'Most alike: Hanna and Me']);
  unmount();
  show(results({ palates: { ...palates, mine: null } }, { me: { ...tastingView().me, guest: true } }));
  expect(sentences()).toEqual(['Most alike: Hanna and Me']);
});

test('while a wine is hidden there is no card, and none with nothing in it either', () => {
  for (const stats of [null, {}]) {
    const { unmount } = show(results(stats));
    expect(title()).toBeNull();
    unmount();
  }
});

describe('what a revealed wine cost', () => {
  const line = () => document.querySelector('.tasting-ranked-answer');

  test('stands with its result where the host shows the prices, in the currency it is on record in; a wine without one says nothing', () => {
    show(results(null, {
      showPrices: true, currency: 'USD',
      glasses: [glass('A', 88, 1, { answer: { price: 1200, currency: 'EUR' } }), glass('B', 86, 2, { answer: { price: null, currency: null } })],
    }));
    expect([...document.querySelectorAll('.tasting-ranked-answer')].map((p) => p.textContent)).toEqual(['1,200 EUR']);
  });

  test('stands beside what was guessed, and a price whose currency nobody knows is not given the tasting\'s', () => {
    show(results(null, {
      showPrices: true, currency: 'USD', guessFields: [{ field: 'vintage', points: 10 }],
      glasses: [glass('A', 88, 1, { answer: { vintage: '2016', price: 45.5, currency: null } })],
    }));
    expect(line().textContent).toBe('2016 · 45.50');
  });
});
