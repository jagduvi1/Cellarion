import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BottleRowMenu from './BottleRowMenu';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, a, b) => (b?.place ? `${key}:${b.place}` : key) }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', preferences: {} } }) }));

const RACKED = { _id: 'b1', status: 'active', openedAt: null, rackInfo: { rackId: 'r1', rackName: 'Left wall', position: 3, inRoom: false } };
const onOpen = vi.fn(); const onDrink = vi.fn();
const open = (over = {}) => {
  const view = render(
    <MemoryRouter>
      <BottleRowMenu bottle={RACKED} cellarId="c1" cellarHasRacks canEdit canEditDetails linkState={{ fromVintage: '/v' }} onOpen={onOpen} onDrink={onDrink} {...over} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /winePages\.rowMenu/ }));
  return view;
};
const words = () => screen.getAllByRole('menuitem').map((i) => i.textContent.trim());
beforeEach(() => { onOpen.mockClear(); onDrink.mockClear(); });

test('a racked bottle: open, drink, show in the rack, edit, about — and the menu closes on a choice', () => {
  open();
  expect(words()).toEqual(['openBottle.openBtn', 'cellarVintageBeta.drinkShort', 'winePages.showInRack', 'cellarVintage.table.edit', 'winePages.details']);
  expect(screen.getByRole('menuitem', { name: 'winePages.showInRack' })).toHaveAttribute('href', '/cellars/c1/racks?highlight=b1');
  expect(screen.getByRole('menuitem', { name: 'winePages.details' })).toHaveAttribute('href', '/cellars/c1/bottles/b1');
  fireEvent.click(screen.getByRole('menuitem', { name: 'cellarVintageBeta.drinkShort' }));
  expect(onDrink).toHaveBeenCalledWith(RACKED);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('an unplaced bottle can be placed, an open one is not opened again', () => {
  open({ bottle: { ...RACKED, rackInfo: null, openedAt: '2026-12-01' } });
  expect(words()).toEqual(['cellarVintageBeta.drinkShort', 'bottleDetail.placeInRack', 'cellarVintage.table.edit', 'winePages.details']);
});

test('a viewer sees where it is and its page, nothing that changes it', () => {
  open({ canEdit: false, canEditDetails: false });
  expect(words()).toEqual(['winePages.showInRack', 'winePages.details']);
});

test('the keyboard: focus goes into the menu, the arrows move, Escape closes and gives focus back', () => {
  open();
  expect(screen.getByRole('menuitem', { name: 'openBottle.openBtn' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' });
  expect(screen.getByRole('menuitem', { name: 'winePages.details' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('button', { name: /winePages\.rowMenu/ })).toHaveFocus();
});
