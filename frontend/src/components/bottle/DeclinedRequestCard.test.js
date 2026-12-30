import { render, screen, fireEvent } from '@testing-library/react';
import en from '../../locales/en/translation.json';
import DeclinedRequestCard from './DeclinedRequestCard';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key.split('.').reduce((o, k) => o?.[k], en) || key }),
}));

const REASON = 'The label names no winery. Send a photo of it and we add the wine.';
const bottle = (over = {}) => ({
  _id: 'b1', wineDefinition: null,
  pendingWineRequest: { wineName: 'Emozione', status: 'rejected', adminNotes: REASON }, ...over,
});

describe('a bottle whose wine request was declined', () => {
  test('says so with the reason, and one tap opens "Change wine"', () => {
    const onChangeWine = vi.fn();
    render(<DeclinedRequestCard bottle={bottle()} onChangeWine={onChangeWine} />);
    expect(screen.getByRole('heading', { name: 'We could not add this wine to the registry' })).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose the wine…' }));
    expect(onChangeWine).toHaveBeenCalledTimes(1);
  });

  test('a viewer who cannot edit reads the reason and gets no button', () => {
    render(<DeclinedRequestCard bottle={bottle()} onChangeWine={null} />);
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  test('nothing for a bottle that still waits, or that has its wine', () => {
    const { container, rerender } = render(<DeclinedRequestCard bottle={bottle({ pendingWineRequest: { wineName: 'X', status: 'pending' } })} onChangeWine={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DeclinedRequestCard bottle={bottle({ wineDefinition: { _id: 'w1' } })} onChangeWine={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
