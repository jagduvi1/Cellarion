import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));
let mockUser = null;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
vi.mock('./AuthImage', () => ({ default: ({ src, alt, className, onError }) => <img src={src} alt={alt} className={className} onError={onError} /> }));

const BottleCard = (await import('./BottleCard')).default;

const PHOTO = '/api/uploads/processed/p.webp';
const LABEL = '/api/uploads/labels/l.webp';
const bottle = (over = {}) => ({
  _id: 'b1', status: 'active', vintage: '2016',
  wineDefinition: { _id: 'w1', name: 'Barolo', producer: 'Vajra', type: 'red' },
  pendingImageUrl: PHOTO,
  imageLabels: { [PHOTO]: LABEL },
  ...over,
});
const renderCard = (b, viewMode = 'list') => render(<MemoryRouter><BottleCard bottle={b} cellarId="c1" viewMode={viewMode} /></MemoryRouter>);

describe('BottleCard label view (Settings → Bottle pictures)', () => {
  afterEach(() => { mockUser = null; });

  test.each(['list', 'card'])('shows the whole photo by default (%s view)', (viewMode) => {
    mockUser = { preferences: {} };
    renderCard(bottle(), viewMode);
    expect(screen.getByRole('img', { name: 'Barolo' })).toHaveAttribute('src', PHOTO);
  });

  test.each(['list', 'card'])('shows the label cut from the same photo when the member chose label close-ups (%s view)', (viewMode) => {
    mockUser = { preferences: { cardImage: 'label' } };
    renderCard(bottle(), viewMode);
    const img = screen.getByRole('img', { name: 'Barolo' });
    expect(img).toHaveAttribute('src', LABEL);
    expect(img.className).toMatch(/bottle-image--label/);
  });

  test('a picture without a label crop is shown whole in the label view', () => {
    mockUser = { preferences: { cardImage: 'label' } };
    renderCard(bottle({ imageLabels: {} }));
    expect(screen.getByRole('img', { name: 'Barolo' })).toHaveAttribute('src', PHOTO);
  });

  test('a starred photo without a crop is shown whole — never another picture\'s crop', () => {
    mockUser = { preferences: { cardImage: 'label' } };
    // The card shows the starred photo; only the pending one has a crop.
    renderCard(bottle({ defaultImageUrl: '/api/uploads/processed/starred.webp' }));
    expect(screen.getByRole('img', { name: 'Barolo' })).toHaveAttribute('src', '/api/uploads/processed/starred.webp');
  });

  test('a starred photo still decides which picture: the label view shows the starred photo\'s own crop', () => {
    mockUser = { preferences: { cardImage: 'label' } };
    const starred = '/api/uploads/processed/starred.webp';
    renderCard(bottle({ defaultImageUrl: starred, imageLabels: { [PHOTO]: LABEL, [starred]: '/api/uploads/labels/starred.webp' } }));
    expect(screen.getByRole('img', { name: 'Barolo' })).toHaveAttribute('src', '/api/uploads/labels/starred.webp');
  });

  test('a crop that fails to load falls back to the photo', () => {
    mockUser = { preferences: { cardImage: 'label' } };
    renderCard(bottle());
    fireEvent.error(screen.getByRole('img', { name: 'Barolo' }));
    expect(screen.getByRole('img', { name: 'Barolo' })).toHaveAttribute('src', PHOTO);
  });
});
