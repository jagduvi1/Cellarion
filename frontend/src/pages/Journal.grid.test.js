import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// A wine whose notes were saved from a tasting with a grid shows that grid in
// the journal, and no other wine shows a trace of one.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: vi.fn() }) }));
vi.mock('../api/journal', () => ({ getJournalEntries: vi.fn(), deleteJournalEntry: vi.fn() }));

const { getJournalEntries } = await import('../api/journal');
const Journal = (await import('./Journal')).default;

test('a saved grid stands under the wine it is of', async () => {
  const pairings = [
    { _id: 'p1', wineName: 'Barolo', notes: '91/100', grid: { appearance: '', nose: 'roses', acidity: 5, body: null } },
    { _id: 'p2', wineName: 'Chablis', notes: 'fine', grid: null },
    { _id: 'p3', wineName: 'Rioja', notes: '' },
  ];
  getJournalEntries.mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [{ _id: 'e1', date: '2027-01-15', title: 'Study night', occasion: 'tasting', pairings }], total: 1 }) });
  render(<MemoryRouter><Journal /></MemoryRouter>);
  const grid = (await screen.findByText('roses')).closest('dl');
  expect([...grid.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextSibling.textContent])).toEqual([['Aroma / Nose', 'roses'], ['Acidity', 'high']]);
  expect(document.querySelectorAll('dl')).toHaveLength(1);
  // Beside its own wine, not the next one.
  expect(grid.parentElement.textContent).toMatch(/Barolo.*91\/100/);
});
