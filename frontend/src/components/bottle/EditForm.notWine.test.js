import { render, screen } from '@testing-library/react';

// The move to Other sits in the bottle's edit form, not on the bottle page:
// offered for a registry wine and the user's own draft, never for someone
// else's draft.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock('../../api/bottles', () => ({ updateBottle: vi.fn(), setBottleDefaultImage: vi.fn(), bulkUpdateBottles: vi.fn() }));
vi.mock('../../api/wines', () => ({ markNotWine: vi.fn() }));
vi.mock('../ImageUpload', () => ({ default: () => null }));
vi.mock('../ImageGallery', () => ({ default: () => null }));
vi.mock('../RatingInput', () => ({ default: () => null }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch: () => {}, user: { id: 'u1', preferences: { currency: 'SEK' } } }),
}));

const { default: EditForm } = await import('./EditForm');

const bottleOf = (wine, extra = {}) => ({ _id: 'b1', vintage: '2019', bottleSize: '750ml', notes: '', ratingScale: '5', wineDefinition: wine, ...extra });

test('the edit form offers the move to Other for a registry wine', () => {
  render(<EditForm bottle={bottleOf({ _id: 'w1', name: 'Sidra Natural' })} onSaved={() => {}} onCancel={() => {}} />);
  expect(screen.getByText('bottleDetail.notWineAction')).toBeInTheDocument();
});

test("offered for the user's own draft, not for someone else's", () => {
  const juice = { _id: 'w1', name: 'Traubensaft', draft: true };
  const { unmount } = render(<EditForm bottle={bottleOf(juice, { wineDraft: { mine: true } })} onSaved={() => {}} onCancel={() => {}} />);
  expect(screen.getByText('bottleDetail.notWineAction')).toBeInTheDocument();
  unmount();
  render(<EditForm bottle={bottleOf(juice, { wineDraft: { mine: false } })} onSaved={() => {}} onCancel={() => {}} />);
  expect(screen.queryByText('bottleDetail.notWineAction')).not.toBeInTheDocument();
});
