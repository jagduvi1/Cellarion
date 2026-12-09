import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { fullYear, testT } from './__fixtures__/yearInWine';
import { cardsFor, CARD_MS } from '../../utils/yearInWine';

vi.mock('react-i18next', async () => {
  const { testT: t } = await import('./__fixtures__/yearInWine');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: YearStory } = await import('./YearStory');
const { MONEY_ANSWER_AFTER_MS, loadWorldMap } = await import('./YearCard');

function Harness({ y, onDone }) {
  const [money, setMoney] = useState('covered');
  return (
    <MemoryRouter>
      <YearStory
        y={y} cards={cardsFor(y)} names={undefined} money={money}
        onReveal={() => setMoney('shown')} onDecline={() => setMoney('declined')} onDone={onDone}
      />
    </MemoryRouter>
  );
}

const count = () => screen.getByText(/^yearInWine\.story\.progress:/).textContent;
const step = () => act(() => { vi.advanceTimersByTime(CARD_MS); });
// The cost card has been on the screen long enough to be read as a question.
const readTheCard = () => act(() => { vi.advanceTimersByTime(MONEY_ANSWER_AFTER_MS); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test('the cards move on by themselves, wait on the covered cost, and end after the last one', () => {
  const onDone = vi.fn();
  const y = fullYear();
  render(<Harness y={y} onDone={onDone} />);
  expect(screen.getByText('2025')).toBeInTheDocument();
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 1, total: 14 }));

  // intro → opened → length → colours → months → favourites → world → best → patience → timeTravel → window → weight → money
  for (let i = 0; i < 12; i++) step();
  expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();

  // What it cost is not shown until asked for: the run-through waits.
  step(); step(); step();
  expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('yearInWine.money.show'));
  expect(screen.getByText('yearInWine.money.spent')).toBeInTheDocument();
  step();
  expect(screen.getByText(testT('yearInWine.outro.cheers', { year: 2026 }))).toBeInTheDocument();
  step();
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('turning the cost down moves on as well', () => {
  const y = fullYear({ level: 'short' });
  render(<Harness y={y} onDone={vi.fn()} />);
  // intro → opened → weight → money
  step(); step(); step();
  expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();
  readTheCard();
  fireEvent.click(screen.getByText('yearInWine.money.decline'));
  expect(screen.getByText('yearInWine.money.declined')).toBeInTheDocument();
  step();
  expect(screen.getByText(testT('yearInWine.outro.cheers', { year: 2026 }))).toBeInTheDocument();
});

test('→ and a tap move on, ← goes back, Escape and Skip end it once', () => {
  const onDone = vi.fn();
  render(<Harness y={fullYear()} onDone={onDone} />);
  const stage = screen.getByText('2025').closest('.yiw-stage');
  fireEvent.keyDown(stage, { key: 'ArrowRight' });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 14 }));
  fireEvent.click(stage);
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 14 }));
  fireEvent.keyDown(stage, { key: 'ArrowLeft' });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 14 }));
  fireEvent.keyDown(stage, { key: 'Escape' });
  fireEvent.click(screen.getByText('yearInWine.story.skip'));
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('the keys work with the focus on a button under the card too', () => {
  const onDone = vi.fn();
  render(<Harness y={fullYear()} onDone={onDone} />);
  const nextButton = screen.getByText('yearInWine.story.next');
  fireEvent.click(nextButton);
  fireEvent.keyDown(nextButton, { key: 'ArrowRight' });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 14 }));
  fireEvent.keyDown(nextButton, { key: 'Escape' });
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('a tap on the cost card\'s own buttons answers the button, not the tap', () => {
  render(<Harness y={fullYear({ level: 'short' })} onDone={vi.fn()} />);
  step(); step(); step();
  readTheCard();
  fireEvent.click(screen.getByText('yearInWine.money.show'));
  // Still on the money card, now open.
  expect(screen.getByText('yearInWine.money.spent')).toBeInTheDocument();
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 4, total: 5 }));
});

test('the run-through never links away: a wine is its name only', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  for (let i = 0; i < 7; i++) step();
  expect(screen.getByText('Barolo Cannubi').closest('a')).toBeNull();
});

test('each poster has the colours of its card, and its drawing', async () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  const stage = () => document.querySelector('.yiw-stage');
  expect(stage()).toHaveClass('yiw-poster', 'yiw-card-intro');
  step();
  // One drawn bottle per bottle that left: 7 drunk, 1 given away, 1 sold.
  expect(stage()).toHaveClass('yiw-card-opened');
  expect(stage().querySelectorAll('.yiw-bottle')).toHaveLength(9);
  expect(stage().querySelectorAll('.yiw-bottle.is-gifted')).toHaveLength(1);
  step();
  // Seven bottles end to end are longer than a bicycle.
  expect(stage()).toHaveClass('yiw-card-length');
  expect(stage().querySelectorAll('.yiw-line-bottle')).toHaveLength(7);
  expect(screen.getByText('yearInWine.length.than.bicycle')).toBeInTheDocument();
  step();
  expect(stage()).toHaveClass('yiw-card-colours');
  expect(stage().querySelectorAll('.yiw-glass-wine rect')).toHaveLength(2);
  step();
  expect(stage()).toHaveClass('yiw-card-months');
  expect(stage().querySelectorAll('.yiw-months li')).toHaveLength(12);
  expect(stage().querySelectorAll('.yiw-months li.is-peak')).toHaveLength(1);
  step(); step();
  // The map is fetched for the card; until it is there its place is kept.
  expect(stage()).toHaveClass('yiw-card-world');
  expect(stage().querySelector('.yiw-world')).not.toBeNull();
  await act(async () => { await vi.dynamicImportSettled(); });
  // The two countries the map knows are lit; none of its shapes takes the keyboard.
  expect(stage().querySelectorAll('.yiw-world path.is-lit')).toHaveLength(2);
  expect(stage().querySelector('.yiw-world path').getAttribute('tabindex')).toBe('-1');
});

test('the run-through brings its card and buttons onto the screen when it opens, and no further than needed', () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  try {
    render(<Harness y={fullYear()} onDone={vi.fn()} />);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(document.querySelector('.yiw-story'));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    step();
    expect(scroll).toHaveBeenCalledTimes(1);
  } finally {
    delete Element.prototype.scrollIntoView;
  }
});

test('Pause holds a card, and Play gives it what was left of its time', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  const first = testT('yearInWine.story.progress', { n: 1, total: 14 });
  act(() => { vi.advanceTimersByTime(CARD_MS - 1000); });
  fireEvent.click(screen.getByRole('button', { name: 'yearInWine.story.pause' }));
  act(() => { vi.advanceTimersByTime(CARD_MS * 3); });
  expect(count()).toBe(first);
  expect(document.querySelector('.yiw-progress-fill.is-paused')).not.toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'yearInWine.story.play' }));
  act(() => { vi.advanceTimersByTime(900); });
  expect(count()).toBe(first);
  act(() => { vi.advanceTimersByTime(200); });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 14 }));
});

test('the space bar pauses from the card; on a button it presses that button', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  const stage = document.querySelector('.yiw-stage');
  fireEvent.keyDown(stage, { key: ' ' });
  expect(screen.getByRole('button', { name: 'yearInWine.story.play' })).toBeInTheDocument();
  step(); step();
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 1, total: 14 }));
  fireEvent.keyDown(screen.getByText('yearInWine.story.next'), { key: ' ' });
  expect(screen.getByRole('button', { name: 'yearInWine.story.play' })).toBeInTheDocument();
  fireEvent.keyDown(stage, { key: ' ' });
  expect(screen.getByRole('button', { name: 'yearInWine.story.pause' })).toBeInTheDocument();
});

test('a card moved to by hand gets a whole turn, whatever was left of the one before', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  act(() => { vi.advanceTimersByTime(CARD_MS - 500); });
  fireEvent.click(screen.getByText('yearInWine.story.next'));
  act(() => { vi.advanceTimersByTime(CARD_MS - 100); });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 14 }));
  act(() => { vi.advanceTimersByTime(200); });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 14 }));
});

test('a tap that lands on a button of the cost card the moment the card arrives answers nothing', () => {
  render(<Harness y={fullYear({ level: 'short' })} onDone={vi.fn()} />);
  step(); step(); step();
  // Tapping through the cards, the next tap falls where "Show me" has just appeared.
  fireEvent.click(screen.getByText('yearInWine.money.show'));
  expect(screen.queryByText('yearInWine.money.spent')).toBeNull();
  fireEvent.click(screen.getByText('yearInWine.money.decline'));
  expect(screen.queryByText('yearInWine.money.declined')).toBeNull();
  expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();

  readTheCard();
  fireEvent.click(screen.getByText('yearInWine.money.show'));
  expect(screen.getByText('yearInWine.money.spent')).toBeInTheDocument();
});

test('after the cost is answered the focus is back on the card, so the keys keep working', () => {
  render(<Harness y={fullYear({ level: 'short' })} onDone={vi.fn()} />);
  step(); step(); step();
  readTheCard();
  const show = screen.getByText('yearInWine.money.show');
  show.focus();
  fireEvent.click(show);
  // The button is gone with the answer; the focus did not go with it.
  expect(document.activeElement).toBe(document.querySelector('.yiw-stage'));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 5, total: 5 }));
});

test('the region a screen reader listens to stays while its cards change', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  const region = document.querySelector('.yiw-stage [aria-live="polite"]');
  expect(region).not.toBeNull();
  const firstCard = region.firstElementChild;
  step();
  expect(document.querySelector('.yiw-stage [aria-live="polite"]')).toBe(region);
  expect(region.firstElementChild).not.toBe(firstCard);
});

test('a figure that counts up does so for the eye: a screen reader gets the final figure', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  step();
  // The opened card: 7 bottles drunk.
  const figure = document.querySelector('.yiw-stage .yiw-big-number');
  expect(figure.querySelector('[aria-hidden="true"]')).not.toBeNull();
  expect(figure.querySelector('.yiw-sr')).toHaveTextContent(/^7$/);
});

test('the map is fetched once for a visit, however often it is asked for', () => {
  expect(loadWorldMap()).toBe(loadWorldMap());
});
