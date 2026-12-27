/**
 * The line in an empty cellar for members with an AI assistant of their own:
 * it leads to the page that connects one, and is there only where one can
 * connect (cellarion.app, and not in the demo).
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { auth, where } = vi.hoisted(() => ({ auth: { user: { id: 'u1' } }, where: { hosted: true } }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key, fallback) => fallback || key }) }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../utils/mcpConnect', () => ({ HOSTED_ORIGIN: 'https://cellarion.app', isHostedOrigin: () => where.hosted }));

const { default: EmptyCellar } = await import('./EmptyCellar');

const open = () => render(<MemoryRouter><EmptyCellar cellarId="c1" /></MemoryRouter>);
const line = () => screen.queryByRole('link', { name: /Claude or ChatGPT/ });

beforeEach(() => {
  auth.user = { id: 'u1' };
  where.hosted = true;
});

test('leads to the page that connects an assistant, below the three ways to add a bottle', () => {
  open();
  expect(line()).toHaveAttribute('href', '/connect-ai');
  const links = screen.getAllByRole('link');
  expect(links.indexOf(line())).toBe(3);
});

test('is not shown on a self-hosted install, which keeps its three ways and the guide', () => {
  where.hosted = false;
  open();
  expect(line()).toBeNull();
  expect(screen.getAllByRole('link')).toHaveLength(4);
});

test('is not shown in the demo', () => {
  auth.user = { id: 'u1', isDemo: true };
  open();
  expect(line()).toBeNull();
});
