import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// Rack and wine list rows, and the other actions stored with the cellar,
// read as words with an icon, not as raw action names behind a dot.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && typeof o === 'object' ? `${k}:${JSON.stringify(o)}` : k) }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const row = (id, action, detail = {}) => ({ _id: id, action, detail, timestamp: '2026-12-10T12:00:00.000Z', actor: { userId: { username: 'anna' } } });
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const api = vi.fn(async (url) => {
  if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home' } });
  if (url === '/api/cellars/c1/audit') {
    return ok({
      logs: [
        row('l1', 'rack.update', { name: 'Kitchen rack', group: null }),
        row('l2', 'winelist.create', { name: 'Summer list' }),
        row('l3', 'winelist.delete'),
        row('l4', 'bottle.open', { preservationMethod: 'coravin' }),
        row('l5', 'bottle.bulk_delete', { requested: 3, deleted: 2, skipped: 1 }),
      ],
    });
  }
  return ok({});
});

const { default: CellarAudit } = await import('./CellarAudit');

test('rack, wine list and opened-bottle rows read as words with an icon', async () => {
  auth = { apiFetch: api, user: { id: 'u1' } };
  const { container } = render(
    <MemoryRouter initialEntries={['/cellars/c1/audit']}>
      <Routes><Route path="/cellars/:id/audit" element={<CellarAudit />} /></Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('cellarAudit.actions.rackUpdate')).toBeInTheDocument();
  expect(screen.getByText('— Kitchen rack')).toBeInTheDocument();
  expect(screen.getByText('cellarAudit.actions.wineListCreate')).toBeInTheDocument();
  expect(screen.getByText('— Summer list')).toBeInTheDocument();
  expect(screen.getByText('cellarAudit.actions.wineListDelete')).toBeInTheDocument();
  expect(screen.getByText('cellarAudit.actions.bottleOpen')).toBeInTheDocument();
  expect(screen.getByText('— cellarAudit.bulkDeleteDetail:{"done":2,"count":3}')).toBeInTheDocument();
  for (const raw of ['rack.update', 'winelist.create', 'winelist.delete', 'bottle.open', 'bottle.bulk_delete']) {
    expect(screen.queryByText(raw)).toBeNull();
  }
  const icons = [...container.querySelectorAll('.cellar-audit-icon svg')].map((el) => el.getAttribute('class'));
  expect(icons).toHaveLength(5);
  expect(icons[0]).toContain('lucide-grid-3x3');
  expect(icons[1]).toContain('lucide-clipboard-list');
  expect(icons[3]).toContain('lucide-wine');
  expect(icons[4]).toContain('lucide-trash-2');
});
