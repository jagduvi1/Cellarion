import { render, screen, fireEvent } from '@testing-library/react';
import TicketEmailsPanel from './TicketEmailsPanel';

// The switch for the email the contact address gets when a support ticket
// needs an answer (backend services/supportTicketNotice): on until turned off,
// and the panel names what is missing when nothing can be sent.
const reply = (body, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) });

const ON = { enabled: true, mailConfigured: true, contactEmailSet: true };

test('shows that it is on and what the email holds, then turns it off', async () => {
  const apiFetch = vi.fn()
    .mockReturnValueOnce(reply(ON))
    .mockReturnValueOnce(reply({ enabled: false }));
  render(<TicketEmailsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('On')).toBeInTheDocument();
  expect(screen.getByText(/what they wrote stays\s+in the app/)).toBeInTheDocument();
  expect(screen.queryByText(/nothing is sent/)).not.toBeInTheDocument();

  fireEvent.click(screen.getByText('Turn off'));

  expect(await screen.findByText('Turned off')).toBeInTheDocument();
  expect(screen.getByText('Off')).toBeInTheDocument();
  const [url, init] = apiFetch.mock.calls[1];
  expect(url).toBe('/api/admin/settings/ticket-emails');
  expect(init.method).toBe('PATCH');
  expect(JSON.parse(init.body)).toEqual({ enabled: false });
});

test('says which of the two is missing when nothing can be sent', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ enabled: true, mailConfigured: false, contactEmailSet: false }));
  render(<TicketEmailsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Not configured: nothing is sent')).toBeInTheDocument();
  expect(screen.getByText('Not set: nothing is sent')).toBeInTheDocument();
});

test('a refused change says why and keeps the state', async () => {
  const apiFetch = vi.fn()
    .mockReturnValueOnce(reply(ON))
    .mockReturnValueOnce(reply({ error: 'enabled must be true or false' }, false));
  render(<TicketEmailsPanel apiFetch={apiFetch} />);

  fireEvent.click(await screen.findByText('Turn off'));

  expect(await screen.findByText('enabled must be true or false')).toBeInTheDocument();
  expect(screen.getByText('On')).toBeInTheDocument();
});

test('a failed load shows the error and no switch', async () => {
  const apiFetch = vi.fn().mockReturnValueOnce(reply({ error: 'Admin access required' }, false));
  render(<TicketEmailsPanel apiFetch={apiFetch} />);

  expect(await screen.findByText('Admin access required')).toBeInTheDocument();
  expect(screen.queryByText('Turn off')).not.toBeInTheDocument();
});
