import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AdminTaxonomy from './AdminTaxonomy';

// The place of a region on the map: an admin sees which regions have none, and moves a dot
// that a member reported. The place is sent only when it was changed, because what an admin
// sends outlasts the checked list of the server.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key, a) => (typeof a === 'string' ? a : key) }) }));
const apiFetch = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));
vi.mock('../components/GrapePicker', () => ({ default: () => null }));
vi.mock('../components/BottleSizesAdmin', () => ({ default: () => null }));
vi.mock('../components/AppellationUnmatchedModal', () => ({ default: () => null }));

const update = vi.fn();
const answer = (body) => ({ ok: true, json: async () => body });
const ITALY = { _id: 'it', name: 'Italy' };
const REGIONS = [
  { _id: 'r1', name: 'Tuscany', country: ITALY, wineCount: 9, place: { lat: 43.4, lng: 11.2 } },
  { _id: 'r2', name: 'Delle Venezie', country: ITALY, wineCount: 5 },
  { _id: 'r3', name: 'Never used', country: ITALY, wineCount: 0 },
];
vi.mock('../api/admin', () => ({
  adminGetTaxonomy: async (_fetch, url) => answer(String(url).includes('regions') ? { regions: REGIONS } : { countries: [ITALY] }),
  adminGetCountries: async () => answer({ countries: [ITALY] }), adminGetGrapes: async () => answer({ grapes: [] }), adminGetRegions: async () => answer({ regions: REGIONS }),
  adminUpdateTaxonomy: (...args) => { update(...args); return answer({ region: {} }); },
  adminCreateTaxonomy: vi.fn(), adminDeleteTaxonomy: vi.fn(), adminMergeTaxonomy: vi.fn(), adminApproveRegion: vi.fn(),
}));

const openRegions = async () => {
  render(<AdminTaxonomy />);
  fireEvent.click(await screen.findByRole('button', { name: /admin\.taxonomy\.(tabs\.)?regions/i }));
  await screen.findByText('Not on the map');
};
/** Edit the first region of the list, Tuscany, and answer what was sent. */
const edit = async (changes) => {
  await openRegions();
  fireEvent.click(screen.getAllByRole('button', { name: EDIT })[0]);
  for (const [label, value] of Object.entries(changes)) fireEvent.change(await screen.findByLabelText(label), { target: { value } });
  fireEvent.submit((await screen.findByLabelText(LAT)).closest('form'));
  await waitFor(() => expect(update).toHaveBeenCalled());
  return JSON.stringify(update.mock.calls[0]);
};
const EDIT = /edit/i;
const LAT = 'Place on the map: latitude';
const LNG = 'Place on the map: longitude';
beforeEach(() => update.mockClear());

test('a region with wines and no place is marked', async () => {
  await openRegions();
  expect(screen.getAllByText('Not on the map')).toHaveLength(1);
});

test('a moved dot is sent, and an untouched one is not', async () => {
  expect(await edit({ [LAT]: '43.32', [LNG]: '11.33' })).toContain('"place":{"lat":43.32,"lng":11.33}');
});

test('an edit of something else does not send the place', async () => {
  expect(await edit({})).not.toContain('"place"');
});

test('both fields empty take the dot away', async () => {
  expect(await edit({ [LAT]: '', [LNG]: '' })).toContain('"place":null');
});
