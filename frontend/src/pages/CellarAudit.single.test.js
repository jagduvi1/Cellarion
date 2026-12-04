import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// A single take-out names its reason, and a single edit its fields, by their
// labels, as the bulk ones do (CellarAudit.bulk.test.js), not by the codes
// they are stored as.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && typeof o === 'object' ? `${k}:${JSON.stringify(o)}` : k) }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const api = vi.fn(async (url) => {
  if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home' } });
  if (url === '/api/cellars/c1/audit') {
    return ok({
      logs: [
        { _id: 'l1', action: 'bottle.consume', detail: { reason: 'gifted' }, timestamp: '2026-12-02T10:00:00.000Z', actor: { userId: { username: 'anna' } } },
        { _id: 'l2', action: 'bottle.update', detail: { changes: { price: { from: 10, to: 12 }, occasion: { from: null, to: 'Birthday' } } }, timestamp: '2026-12-02T09:59:00.000Z', actor: { userId: { username: 'anna' } } },
      ],
    });
  }
  return ok({});
});

const { default: CellarAudit } = await import('./CellarAudit');

test('a single take-out names the reason, and a single edit the fields, by their labels', async () => {
  auth = { apiFetch: api, user: { id: 'u1' } };
  render(
    <MemoryRouter initialEntries={['/cellars/c1/audit']}>
      <Routes><Route path="/cellars/:id/audit" element={<CellarAudit />} /></Routes>
    </MemoryRouter>,
  );

  expect(await screen.findByText('— history.reasonGifted')).toBeInTheDocument();
  expect(screen.getByText(/^— cellarAudit\.field\.price: 10 → 12 · cellarAudit\.field\.occasion: .* → Birthday$/)).toBeInTheDocument();
});
