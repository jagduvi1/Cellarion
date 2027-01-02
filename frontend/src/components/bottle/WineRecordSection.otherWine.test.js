/**
 * "Suggest a fix" on a bottle page points at "Change wine".
 *
 * WHY THIS TEST EXISTS:
 * A member whose bottle is filed under the wrong wine (the red under the
 * estate's white, another cuvée) sees the record's Fix buttons and corrects
 * the record, which other members share. The correction is refused, and the
 * action that would have helped, "Change wine", sits in the page's overflow
 * menu. So the form for the fields such a member reaches for says so and
 * hands over; where there is no bottle to move, it says nothing.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../api/wineProposals', () => ({ createWineProposal: vi.fn(), getMyWineProposals: vi.fn() }));
vi.mock('../../api/taxonomy', () => ({ getGrapeNames: vi.fn() }));
vi.mock('../../api/registryData', () => ({ getWinePublicData: vi.fn(), suggestWineValue: vi.fn(), proposeRegistryKey: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, vars) => {
      const s = typeof fallback === 'string' ? fallback : key;
      return vars ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k]) : s;
    },
  }),
}));

const { createWineProposal, getMyWineProposals } = await import('../../api/wineProposals');
const { getWinePublicData } = await import('../../api/registryData');
const { getGrapeNames } = await import('../../api/taxonomy');
const { __resetGrapeNamesCache } = await import('../../hooks/useGrapeNames');
const WineRecordSection = (await import('./WineRecordSection')).default;

const WINE = {
  _id: 'w1', producer: 'Gérard Bertrand', name: 'Hérésie', appellation: 'Corbières', classification: null, type: 'white',
  grapes: [{ _id: 'g1', name: 'Grenache Blanc' }], country: { name: 'France' }, region: { name: 'Languedoc' },
};
const ok = (body) => ({ ok: true, json: async () => body });
const HINT = /Is your own bottle another wine than this one/;

beforeEach(() => {
  vi.clearAllMocks();
  getMyWineProposals.mockResolvedValue(ok({ proposals: [] }));
  getWinePublicData.mockResolvedValue(ok({ fields: [] }));
  getGrapeNames.mockResolvedValue(ok({ grapes: [] }));
  __resetGrapeNamesCache();
});

const open = async (field, props = {}) => {
  render(<WineRecordSection wine={WINE} canSuggest apiFetch={vi.fn()} {...props} />);
  fireEvent.click(screen.getByText('Suggest a fix'));
  fireEvent.click(screen.getByLabelText(`Suggest a fix for ${field}`));
  await screen.findByText(`Suggest a fix: ${field}`);
};

test('the type form says a bottle of another wine should be moved, and the button hands over to "Change wine"', async () => {
  const onChangeWine = vi.fn();
  await open('Type', { onChangeWine });
  expect(screen.getByText(HINT)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Change wine…' }));
  expect(onChangeWine).toHaveBeenCalledTimes(1);
  // The fix form is gone and nothing was filed.
  expect(screen.queryByText('Suggest a fix: Type')).not.toBeInTheDocument();
  expect(createWineProposal).not.toHaveBeenCalled();
});

test.each(['Name', 'Producer'])('the %s form carries the same pointer', async (field) => {
  await open(field, { onChangeWine: vi.fn() });
  expect(screen.getByText(HINT)).toBeInTheDocument();
});

test.each(['Grapes', 'Appellation', 'Region'])('the %s form does not: those are facts of the record, not signs of another wine', async (field) => {
  await open(field, { onChangeWine: vi.fn() });
  expect(screen.queryByText(HINT)).not.toBeInTheDocument();
});

test('where there is no bottle to move (a vintage page, a drunk bottle) the form says nothing of it', async () => {
  await open('Type');
  expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Change wine…' })).not.toBeInTheDocument();
});

// The bottle page shows what a curator answered to a fix that was not applied
// (DeclinedFixCard). It is told the viewer's own suggestions by this section,
// which reads them anyway.
