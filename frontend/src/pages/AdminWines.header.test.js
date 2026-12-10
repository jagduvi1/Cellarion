import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AdminWines from './AdminWines';

// The admin wine library header holds a dozen action buttons. It opts into the
// page-scoped wrap modifiers: the buttons must wrap instead of being clipped,
// and the actions box must be allowed to shrink (flex-shrink: 0 crushed the
// title and kept the last buttons off-screen). jsdom has no layout engine, so
// this pins the structure (modifier classes) and the CSS rules that make
// wrapping effective; the shared .page-header rules must stay un-wrapped for
// the other pages that use them.

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const apiFetch = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));

const jsonRes = (body) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
vi.mock('../api/admin', async (importOriginal) => ({
  ...(await importOriginal()),
  adminGetWines: async () => jsonRes({ wines: [], total: 0, pages: 1 }),
  adminGetCountries: async () => jsonRes({ countries: [] }),
  adminGetGrapes: async () => jsonRes({ grapes: [] }),
  adminGetRegions: async () => jsonRes({ regions: [] }),
  adminGetAppellations: async () => jsonRes({ appellations: [] }),
  adminGetWineProposals: async () => jsonRes({ pendingCount: 0 }),
  adminGetOwnerInquiries: async () => jsonRes({ pendingCount: 0 }),
}));
vi.mock('../api/taxonomy', () => ({
  getClassifications: async () => jsonRes({ classifications: [] }),
  getCountries: async () => jsonRes({ countries: [] }),
  getGrapes: async () => jsonRes({ grapes: [] }),
  getRegions: async () => jsonRes({ regions: [] }),
  getAppellations: async () => jsonRes({ appellations: [] }),
}));

const cssPath = resolve(process.cwd(), 'src/index.css');
const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector) => {
  const m = css.match(new RegExp(selector.replace(/[.*[\]]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : '';
};

test('the admin wine library header opts into the wrap modifiers', () => {
  const { container } = render(<AdminWines />);
  const header = container.querySelector('.page-header');
  expect(header.classList.contains('page-header--wrap')).toBe(true);
  const actions = header.querySelector('.header-actions');
  expect(actions.classList.contains('header-actions--wrap')).toBe(true);
  // Every admin action lives inside it — a button added outside would not wrap.
  expect(actions.querySelectorAll('.btn').length).toBeGreaterThanOrEqual(10);
});

test('the wrap rules live on the modifiers, the shared header rules stay as they were', () => {
  expect(rule('.page-header--wrap')).toMatch(/flex-wrap:\s*wrap/);
  const actions = rule('.page-header .header-actions--wrap');
  expect(actions).toMatch(/flex-wrap:\s*wrap/);
  // flex-basis auto (not 0) so the box keeps its real width and moves to its own
  // line below the title when the buttons don't fit — min-width: 0 lets it shrink.
  expect(actions).toMatch(/flex:\s*1 1 auto/);
  expect(actions).toMatch(/min-width:\s*0/);
  // Shared rules untouched: no wrap on the plain header/actions used by other pages.
  expect(rule('.page-header')).not.toMatch(/flex-wrap/);
  const shared = rule('.page-header .header-actions');
  expect(shared).not.toMatch(/flex-wrap/);
  expect(shared).toMatch(/flex-shrink:\s*0/);
});
