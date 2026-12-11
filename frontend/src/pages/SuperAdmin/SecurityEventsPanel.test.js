import { render, screen } from '@testing-library/react';
import SecurityEventsPanel from './SecurityEventsPanel';

// The list of what the security watch reported (backend
// services/securityWatch). The same lines are emailed to the contact address,
// so the panel must say when they cannot be.
const reply = (body, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) });

const EMAILED = { mailConfigured: true, contactEmailSet: true };
const EVENTS = [
  { kind: 'sign_in_new_address', at: '2026-03-02T08:15:30.000Z', title: 'staff sign-in from a new address', text: 'The admin account "anna" signed in from an address it has not signed in from before.' },
  { kind: 'roles_changed', at: '2026-03-01T10:04:00.000Z', title: 'account roles changed', text: 'The roles of "mia" changed from user to user, admin, by "anna".' },
];

test('lists what happened with its time, and how many there were', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ days: 30, events: EVENTS, emailed: EMAILED }));
  render(<SecurityEventsPanel apiFetch={apiFetch} />);

  const sentence = await screen.findByText('The roles of "mia" changed from user to user, admin, by "anna".');
  // A long sentence wraps inside the panel; the table's other cells stay on one line.
  expect(sentence).toHaveStyle({ whiteSpace: 'normal' });
  expect(screen.getByText('2026-03-02 08:15:30')).toBeInTheDocument();
  expect(screen.getByText('2 in the last 30 days')).toBeInTheDocument();
  expect(screen.queryByText(/Not emailed/)).not.toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledWith('/api/admin/security/events');
});

test('says so when nothing happened', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ days: 30, events: [], emailed: EMAILED }));
  render(<SecurityEventsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Nothing in the last 30 days')).toBeInTheDocument();
});

test('says which of the two is missing when the events cannot be emailed', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ days: 30, events: [], emailed: { mailConfigured: false, contactEmailSet: false } }));
  render(<SecurityEventsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Not emailed: no mail server is configured.')).toBeInTheDocument();
  expect(screen.getByText('Not emailed: no contact address is set (Settings).')).toBeInTheDocument();
});

test('a failed load shows the error and no list', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ error: 'Admin access required' }, false));
  render(<SecurityEventsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Admin access required')).toBeInTheDocument();
  expect(screen.queryByText(/Nothing in the last/)).not.toBeInTheDocument();
});
