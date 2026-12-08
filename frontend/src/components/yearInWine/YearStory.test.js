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

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test('the cards move on by themselves, wait on the covered cost, and end after the last one', () => {
  const onDone = vi.fn();
  const y = fullYear();
  render(<Harness y={y} onDone={onDone} />);
  expect(screen.getByText('2025')).toBeInTheDocument();
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 1, total: 10 }));

  // intro → opened → colours → months → favourites → best → patience → window → money
  for (let i = 0; i < 8; i++) step();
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
  step(); step();
  expect(screen.getByText('yearInWine.money.dare')).toBeInTheDocument();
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
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 10 }));
  fireEvent.click(stage);
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 10 }));
  fireEvent.keyDown(stage, { key: 'ArrowLeft' });
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 2, total: 10 }));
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
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 10 }));
  fireEvent.keyDown(nextButton, { key: 'Escape' });
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('a tap on the cost card\'s own buttons answers the button, not the tap', () => {
  render(<Harness y={fullYear({ level: 'short' })} onDone={vi.fn()} />);
  step(); step();
  fireEvent.click(screen.getByText('yearInWine.money.show'));
  // Still on the money card, now open.
  expect(screen.getByText('yearInWine.money.spent')).toBeInTheDocument();
  expect(count()).toBe(testT('yearInWine.story.progress', { n: 3, total: 4 }));
});

test('the run-through never links away: a wine is its name only', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  for (let i = 0; i < 5; i++) step();
  expect(screen.getByText('Barolo Cannubi').closest('a')).toBeNull();
});

test('each poster has the colours of its card, and its drawing', () => {
  render(<Harness y={fullYear()} onDone={vi.fn()} />);
  const stage = () => document.querySelector('.yiw-stage');
  expect(stage()).toHaveClass('yiw-poster', 'yiw-card-intro');
  step();
  // One drawn bottle per bottle that left: 7 drunk, 1 given away, 1 sold.
  expect(stage()).toHaveClass('yiw-card-opened');
  expect(stage().querySelectorAll('.yiw-bottle')).toHaveLength(9);
  expect(stage().querySelectorAll('.yiw-bottle.is-gifted')).toHaveLength(1);
  step();
  expect(stage()).toHaveClass('yiw-card-colours');
  expect(stage().querySelectorAll('.yiw-glass-wine rect')).toHaveLength(2);
  step();
  expect(stage()).toHaveClass('yiw-card-months');
  expect(stage().querySelectorAll('.yiw-months li')).toHaveLength(12);
  expect(stage().querySelectorAll('.yiw-months li.is-peak')).toHaveLength(1);
});
