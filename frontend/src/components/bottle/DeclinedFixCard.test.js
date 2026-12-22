import { render, screen, fireEvent } from '@testing-library/react';
import DeclinedFixCard, { declinedWithOtherWine } from './DeclinedFixCard';

// A member's fix is often not applied because their bottle is another wine
// than the record. The notification said so and sent them to "Change wine" to
// search for it; few did. The bottle page now shows the reason with the wine
// the curator named, one tap from the move.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));

const NOW = new Date('2026-12-22T12:00:00Z').getTime();
const RED = { _id: 'w-red', name: 'Barolo Rosso', producer: 'Pira', type: 'red' };
const declined = (over = {}) => ({
  _id: 'p1', status: 'rejected', rejectReason: 'This record is the white; your bottle is the red.',
  moveTo: RED, decidedAt: '2026-12-21T12:00:00Z', ...over,
});

describe('which fix the page speaks of', () => {
  test('the newest one, when it was not applied and names a wine', () => {
    expect(declinedWithOtherWine([declined(), declined({ _id: 'p0', moveTo: null })], NOW)).toMatchObject({ _id: 'p1' });
  });

  test('a newer suggestion of theirs, waiting or decided, is the live one', () => {
    expect(declinedWithOtherWine([{ _id: 'p2', status: 'pending' }, declined()], NOW)).toBeNull();
    expect(declinedWithOtherWine([{ _id: 'p2', status: 'approved', decidedAt: '2026-12-22T00:00:00Z' }, declined()], NOW)).toBeNull();
  });

  test('not one that names no wine, was closed with the wine, or is older than thirty days', () => {
    expect(declinedWithOtherWine([declined({ moveTo: null })], NOW)).toBeNull();
    expect(declinedWithOtherWine([declined({ status: 'closed' })], NOW)).toBeNull();
    expect(declinedWithOtherWine([declined({ decidedAt: '2026-11-21T12:00:00Z' })], NOW)).toBeNull();
    expect(declinedWithOtherWine([declined({ decidedAt: '2026-11-23T12:00:00Z' })], NOW)).toMatchObject({ _id: 'p1' });
    expect(declinedWithOtherWine([declined({ decidedAt: undefined })], NOW)).toBeNull();
  });

  test('nothing read yet is nothing to show', () => {
    for (const none of [undefined, null, []]) expect(declinedWithOtherWine(none, NOW)).toBeNull();
  });
});

describe('the card', () => {
  // The card reads the clock itself: keep the fix inside its thirty days.
  const fresh = () => declined({ decidedAt: new Date(Date.now() - 3600 * 1000).toISOString() });

  test('shows the reason and the wine, and one tap hands the wine over', () => {
    const onMoveTo = vi.fn();
    render(<DeclinedFixCard proposals={[fresh()]} onMoveTo={onMoveTo} />);

    expect(screen.getByRole('heading', { name: 'Your suggested fix was not applied' })).toBeInTheDocument();
    expect(screen.getByText('This record is the white; your bottle is the red.')).toBeInTheDocument();
    expect(screen.getByText('Pira — Barolo Rosso')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move the bottle to this wine…' }));
    expect(onMoveTo).toHaveBeenCalledWith(RED);
  });

  test('renders nothing without such a fix, or where the viewer cannot move the bottle', () => {
    const { container, rerender } = render(<DeclinedFixCard proposals={[]} onMoveTo={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DeclinedFixCard proposals={[{ _id: 'p2', status: 'pending' }, fresh()]} onMoveTo={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DeclinedFixCard proposals={[fresh()]} onMoveTo={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
