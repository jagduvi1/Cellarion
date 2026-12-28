/**
 * The front page tells visitors that their own AI assistant can work with
 * their cellar: a card among the features, the only one with a link.
 */
import { render, screen, within } from '@testing-library/react';
import en from '../locales/en/translation.json';
import LandingPage from './LandingPage';

vi.mock('react-i18next', async () => {
  const shipped = (await import('../locales/en/translation.json')).default;
  const t = (key) => key.split('.').reduce((node, part) => node?.[part], shipped) ?? key;
  return { useTranslation: () => ({ t, i18n: { language: 'en', changeLanguage: vi.fn() } }) };
});
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/', key: 'default' }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null, loading: false, demoLogin: vi.fn() }) }));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../i18n', () => ({ resolveLocaleCode: (language) => language }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../components/DiscussionsFeedWidget', () => ({ default: () => null }));
vi.mock('../api/settings', () => ({ getPublicSettings: () => new Promise(() => {}) }));

test('the card about your own AI leads to the page that connects one', () => {
  const { container } = render(<LandingPage />);
  const card = screen.getByRole('heading', { name: en.landing.featureAiTitle }).closest('.landing-feature-card');
  expect(within(card).getByRole('link')).toHaveAttribute('href', '/connect-ai');
  expect(container.querySelectorAll('.landing-feature-card a')).toHaveLength(1);
});
