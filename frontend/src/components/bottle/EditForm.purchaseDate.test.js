import { render } from '@testing-library/react';

// The purchase-date field offers the days the server takes, and keeps a stored
// date outside them reachable so the rest of the form can still be saved.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('../../api/bottles', () => ({ updateBottle: vi.fn(), setBottleDefaultImage: vi.fn(), bulkUpdateBottles: vi.fn() }));
vi.mock('../ImageUpload', () => ({ default: () => null }));
vi.mock('../ImageGallery', () => ({ default: () => null }));
vi.mock('../RatingInput', () => ({ default: () => null }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch: () => {}, user: { preferences: { currency: 'SEK' } } }),
}));

const { default: EditForm } = await import('./EditForm');

const BOTTLE = { _id: 'b1', vintage: '2019', bottleSize: '750ml', notes: '', ratingScale: '5' };
const nextYearEnd = `${new Date().getUTCFullYear() + 1}-12-31`;

const dateInput = (bottle) => {
  const { container } = render(<EditForm bottle={bottle} onSaved={() => {}} onCancel={() => {}} />);
  return container.querySelector('input[type="date"]');
};

describe('EditForm purchase date field', () => {
  test('offers the days from 1900 to the end of next year', () => {
    const input = dateInput({ ...BOTTLE, purchaseDate: '2024-03-01T00:00:00.000Z' });
    expect(input.getAttribute('min')).toBe('1900-01-01');
    expect(input.getAttribute('max')).toBe(nextYearEnd);
  });

  test('a stored date before 1900 stays inside the range, so saving is not blocked', () => {
    const input = dateInput({ ...BOTTLE, purchaseDate: '1850-05-01T00:00:00.000Z' });
    expect(input.getAttribute('min')).toBe('1850-05-01');
    expect(input.getAttribute('max')).toBe(nextYearEnd);
  });
});
