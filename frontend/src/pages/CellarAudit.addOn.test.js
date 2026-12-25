import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// What an add-on did is logged as the act of the member whose key it holds. The log
// names the add-on beside them, or the member would look for what they never did.

vi.mock('react-i18next', async () => {
  const { default: words } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = key.split('.').reduce((node, part) => node?.[part], words) ?? key;
    return String(text).replace(/\{\{(\w+)\}\}/g, (m, name) => opts.replace?.[name] ?? opts[name] ?? m);
  };
  return { useTranslation: () => ({ t }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const { default: CellarAudit } = await import('./CellarAudit');

test('a bottle that an add-on added says which one, beside the member; their own says nothing', async () => {
  const row = (id, detail) => ({ _id: id, action: 'bottle.add', detail, timestamp: '2026-12-24T10:00:00.000Z', actor: { userId: { username: 'anna' } } });
  const answers = {
    '/api/cellars/c1': { cellar: { _id: 'c1', name: 'Home' } },
    '/api/cellars/c1/audit': { logs: [row('l1', { wineName: 'Ardoise', addOn: { clientId: 'addon_1', name: 'Shelf Planner' } }), row('l2', { wineName: 'Basalte' })] },
  };
  auth = { apiFetch: vi.fn(async (url) => ({ ok: true, status: 200, json: async () => answers[url] || {} })), user: { id: 'u1' } };
  const { container } = render(
    <MemoryRouter initialEntries={['/cellars/c1/audit']}>
      <Routes><Route path="/cellars/:id/audit" element={<CellarAudit />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByText(/Ardoise/);
  expect([...container.querySelectorAll('.cellar-audit-user')].map((el) => el.textContent.trim())).toEqual(['anna (with the add-on Shelf Planner)', 'anna']);
});
