import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import BottlePlace from './BottlePlace';

// Where the bottle sits is said once on its page, at the top, and works there:
// a placed bottle's rack is a link, an unplaced one offers "Place in a rack",
// which opens the rack page in the add flow's placing mode with this one
// bottle queued.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, a, b) => (typeof a === 'string' ? a.replace(/{{(\w+)}}/g, (_, k) => b?.[k]) : key),
  }),
}));
let preferences = {};
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', preferences } }) }));

function Probe() {
  const { pathname, search, state } = useLocation();
  return <pre data-testid="where">{`${pathname}${search}|${JSON.stringify(state)}`}</pre>;
}
const show = (over = {}) => render(
  <MemoryRouter initialEntries={['/bottle']}>
    <Routes>
      <Route path="/bottle" element={<BottlePlace bottle={{ _id: 'b1', status: 'active' }} rackInfo={null} cellarHasRacks cellarId="c1" canEdit {...over} />} />
      <Route path="*" element={<Probe />} />
    </Routes>
  </MemoryRouter>,
);
afterEach(() => { preferences = {}; });

test('a placed bottle: its rack and slot are a link to that place, for a viewer too', () => {
  show({ rackInfo: { rackId: 'r1', rackName: 'Wine Fridge', position: 7, inRoom: false }, canEdit: false });
  fireEvent.click(screen.getByRole('link', { name: 'Wine Fridge · slot 7' }));
  expect(screen.getByTestId('where')).toHaveTextContent('/cellars/c1/racks?highlight=b1|null');
});

test('a place in a wall rack is said by box and spot', () => {
  show({ rackInfo: { rackId: 'r1', rackName: 'Cellar wall', position: 40, wall: { box: 'B2', row: 1, col: 3, kind: 'grid' } } });
  expect(screen.getByRole('link', { name: 'Cellar wall · B2 · row 1, 3' })).toBeInTheDocument();
});

test('an unplaced bottle in a cellar with racks links to the rack page with itself as the placing queue', () => {
  show();
  expect(screen.getByText(/Not in a rack yet/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'Place in a rack' }));
  expect(screen.getByTestId('where')).toHaveTextContent('/cellars/c1/racks|{"placeQueue":["b1"],"placeFrom":"bottle"}');
});

test('no racks, or no right to edit: the words alone', () => {
  for (const over of [{ cellarHasRacks: false }, { canEdit: false }]) {
    const { unmount } = show(over);
    expect(screen.getByText('Not in a rack')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    unmount();
  }
});
