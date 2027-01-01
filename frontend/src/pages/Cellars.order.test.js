import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Cellars from './Cellars';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (k, fallback, vars) => (typeof fallback === 'string' ? fallback.replace(/\{\{(\w+)\}\}/g, (_, n) => vars?.[n]) : k),
  }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const cellar = (id, name) => ({ _id: id, name, userRole: 'owner' });
const setUp = ({ starred = null, cellars = [cellar('a', 'Resto'), cellar('b', 'H16'), cellar('c', 'W59')], saves = { success: true } } = {}) => {
  auth = {
    user: { id: 'u1', preferences: { defaultCellarId: starred } },
    updatePreferences: vi.fn(async () => saves),
    apiFetch: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ cellars }) })),
  };
  render(<MemoryRouter initialEntries={['/cellars?all=1']}><Cellars /></MemoryRouter>);
};
const cards = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const rows = () => screen.getAllByRole('listitem').map((li) => li.textContent);
// jsdom's pointer events carry no position; a mouse event of that name does.
const pointerTo = (clientY) => fireEvent(window, new MouseEvent('pointermove', { clientY }));
const openOrder = async () => fireEvent.click(await screen.findByText('Change order'));

test('the arrows move a cellar, and Save stores every cellar in the new order', async () => {
  setUp();
  await openOrder();
  fireEvent.click(screen.getByLabelText('Move W59 up'));
  fireEvent.click(screen.getByLabelText('Move W59 up'));
  fireEvent.click(screen.getByLabelText('Move W59 up')); // first already: nothing happens
  expect(rows()).toEqual(['W59', 'Resto', 'H16']);
  expect(screen.getByRole('status')).toHaveTextContent('W59 is now number 1');
  expect(auth.updatePreferences).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('common.save'));
  await waitFor(() => expect(cards()).toEqual(['W59', 'Resto', 'H16']));
  expect(auth.updatePreferences).toHaveBeenCalledWith({ cellarOrder: ['c', 'a', 'b'] });
});

test('a row is dragged by its grip, and stays where it is dropped', async () => {
  setUp();
  await openOrder();
  // Rows of 50 px under each other, wherever a cellar is now.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    return { top: [...this.parentNode.children].indexOf(this) * 50, height: 50 };
  });
  fireEvent.pointerDown(screen.getByTestId('grip-a'), { button: 0 });
  pointerTo(140);
  expect(rows()).toEqual(['H16', 'W59', 'Resto']);
  fireEvent.pointerUp(window);
  pointerTo(0);
  expect(rows()).toEqual(['H16', 'W59', 'Resto']);
  vi.restoreAllMocks();
});

test('the starred cellar is first and cannot be moved', async () => {
  setUp({ starred: 'c' });
  await openOrder();
  expect(rows()).toEqual(['W59', 'Resto', 'H16']);
  expect(screen.getByText(/Your starred cellar always comes first/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Move W59 down')).toBeNull();
  fireEvent.click(screen.getByLabelText('Move H16 up'));
  fireEvent.click(screen.getByText('common.save'));
  await waitFor(() => expect(auth.updatePreferences).toHaveBeenCalledWith({ cellarOrder: ['c', 'b', 'a'] }));
});

test('an order that could not be saved says so and keeps the editor open; Cancel keeps the old order', async () => {
  setUp({ saves: { success: false, error: 'Failed to fetch' } });
  await openOrder();
  fireEvent.click(screen.getByLabelText('Move W59 up'));
  fireEvent.click(screen.getByText('common.save'));
  expect(await screen.findByText(/could not be reached/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('common.cancel'));
  expect(cards()).toEqual(['Resto', 'H16', 'W59']);
});

test('a new star puts its cellar first at once', async () => {
  setUp();
  await screen.findByText('Change order');
  fireEvent.click(screen.getAllByLabelText('cellars.setDefault')[2]);
  await waitFor(() => expect(cards()).toEqual(['W59', 'Resto', 'H16']));
});

test('no button when there is nothing to order: one cellar beside the starred one', async () => {
  setUp({ starred: 'a', cellars: [cellar('a', 'Resto'), cellar('b', 'H16')] });
  await screen.findByText('Resto');
  expect(screen.queryByText('Change order')).toBeNull();
});
