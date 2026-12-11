import { render, screen } from '@testing-library/react';

// The move to Other sits in the bottle's edit form, not on the bottle page:
// offered for a registry wine, never for a private draft.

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

const bottleOf = (wine) => ({ _id: 'b1', vintage: '2019', bottleSize: '750ml', notes: '', ratingScale: '5', wineDefinition: wine });

test('the edit form offers the move to Other for a registry wine', () => {
  render(<EditForm bottle={bottleOf({ _id: 'w1', name: 'Sidra Natural' })} onSaved={() => {}} onCancel={() => {}} />);
  expect(screen.getByText('bottleDetail.notWineAction')).toBeInTheDocument();
});

test('not for a private draft', () => {
  render(<EditForm bottle={bottleOf({ _id: 'w1', name: 'Traubensaft', draft: true })} onSaved={() => {}} onCancel={() => {}} />);
  expect(screen.queryByText('bottleDetail.notWineAction')).not.toBeInTheDocument();
});
