import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import UrgencyLadder from './UrgencyLadder';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, a, b) => (typeof a === 'string' ? a.replace(/{{(\w+)}}/g, (_, k) => b?.[k]) : key) }),
}));

const row = (over) => ({ id: 'b1', cellarId: 'c1', name: 'Old Red', producer: 'X', vintage: '2010', type: 'red', price: null, status: 'late', drinkUntil: 2028, image: null, ...over });
const show = (bottles) => render(<MemoryRouter><UrgencyLadder bottles={bottles} currency="EUR" /></MemoryRouter>);

test('each wine says the last year of its window: until it, or that it ended', () => {
  show([row({ id: 'b0', status: 'declining', drinkUntil: 2023 }), row()]);
  expect(screen.getAllByRole('listitem').map((li) => li.querySelector('.urgency-days').textContent)).toEqual(['Ended 2023', 'Until 2028']);
});

test('no last year (an open window, or a copy kept from before): nothing is made up', () => {
  show([row({ drinkUntil: null }), row({ id: 'b2', status: 'declining', drinkUntil: undefined })]);
  expect(document.querySelector('.urgency-days')).toBeNull();
});
