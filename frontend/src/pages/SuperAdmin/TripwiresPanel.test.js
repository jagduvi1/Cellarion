import { render, screen, fireEvent } from '@testing-library/react';
import TripwiresPanel from './TripwiresPanel';

// The admin's list of tripwire accounts (backend services/tripwires): bait
// nobody uses, watched by the security watch.
const reply = (body, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) });

const BAIT = { id: '64b000000000000000000009', username: 'ops-backup-7f3', setAt: '2026-03-01T10:00:00.000Z' };

test('says so when none is set, then adds one by its username', async () => {
  const apiFetch = vi.fn()
    .mockReturnValueOnce(reply({ accounts: [], lost: 0 }))
    .mockReturnValueOnce(reply({ accounts: [BAIT], lost: 0 }));
  render(<TripwiresPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('No tripwire account is set')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledWith('/api/admin/security/tripwires');

  fireEvent.change(screen.getByLabelText('Username of the account'), { target: { value: ' ops-backup-7f3 ' } });
  fireEvent.click(screen.getByText('Add'));

  expect(await screen.findByText('ops-backup-7f3')).toBeInTheDocument();
  expect(screen.getByText('2026-03-01 10:00:00')).toBeInTheDocument();
  expect(screen.getByText('1 set')).toBeInTheDocument();
  expect(screen.getByText(/Sign in to it once to see the email arrive/)).toBeInTheDocument();
  const [url, init] = apiFetch.mock.calls[1];
  expect(url).toBe('/api/admin/security/tripwires');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body)).toEqual({ username: 'ops-backup-7f3' });
  expect(screen.getByLabelText('Username of the account')).toHaveValue('');
});

test('a refused account says why and keeps what was typed', async () => {
  const apiFetch = vi.fn()
    .mockReturnValueOnce(reply({ accounts: [], lost: 0 }))
    .mockReturnValueOnce(reply({ error: 'An account that holds a role cannot be a tripwire: bait must have no power' }, false));
  render(<TripwiresPanel apiFetch={apiFetch} />);

  fireEvent.change(await screen.findByLabelText('Username of the account'), { target: { value: 'anna' } });
  fireEvent.click(screen.getByText('Add'));

  expect(await screen.findByText(/bait must have no power/)).toBeInTheDocument();
  expect(screen.getByLabelText('Username of the account')).toHaveValue('anna');
  expect(screen.getByText('No tripwire account is set')).toBeInTheDocument();
});

test('removes an account from the list', async () => {
  const apiFetch = vi.fn()
    .mockReturnValueOnce(reply({ accounts: [BAIT], lost: 0 }))
    .mockReturnValueOnce(reply({ accounts: [], lost: 0 }));
  render(<TripwiresPanel apiFetch={apiFetch} />);

  fireEvent.click(await screen.findByText('Remove'));

  expect(await screen.findByText('No tripwire account is set')).toBeInTheDocument();
  expect(apiFetch.mock.calls[1]).toEqual([`/api/admin/security/tripwires/${BAIT.id}`, { method: 'DELETE' }]);
});

test('says when a tripwire account no longer exists', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ accounts: [], lost: 1 }));
  render(<TripwiresPanel apiFetch={apiFetch} />);

  expect(await screen.findByText(/One tripwire account no longer exists/)).toBeInTheDocument();
});

test('a failed load shows the error and no form', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ error: 'Admin access required' }, false));
  render(<TripwiresPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Admin access required')).toBeInTheDocument();
  expect(screen.queryByText('Add')).not.toBeInTheDocument();
});
