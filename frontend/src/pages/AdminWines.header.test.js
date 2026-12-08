import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AdminWines from './AdminWines';

// The admin wine library header holds a dozen action buttons. Regression guard for
// https://github.com/jagduvi1/Cellarion/pull/2300 : the buttons must wrap
// instead of being clipped, and the actions box must be allowed to shrink
// (flex-shrink: 0 crushed the title and kept the last buttons off-screen).
// jsdom has no layout engine, so this pins the structure (class on the actions
// box) and the CSS rules that make wrapping effective.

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

test('the header action row uses the wrappable header-actions box', () => {
  const { container } = render(<AdminWines />);
  const actions = container.querySelector('.page-header .header-actions');
  expect(actions).not.toBeNull();
  // Every admin action lives inside it — a button added outside would not wrap.
  expect(actions.querySelectorAll('.btn').length).toBeGreaterThanOrEqual(10);
});

test('the CSS lets the header and its actions wrap instead of clipping', () => {
  expect(rule('.page-header')).toMatch(/flex-wrap:\s*wrap/);
  const actions = rule('.page-header .header-actions');
  expect(actions).toMatch(/flex-wrap:\s*wrap/);
  expect(actions).toMatch(/min-width:\s*0/);
  expect(actions).not.toMatch(/flex-shrink:\s*0/);
});
