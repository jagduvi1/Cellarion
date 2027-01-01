import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// "Give feedback" on a feature in early access: the message goes out as a
// support ticket tagged with the feature, and a refusal keeps what was typed.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, a, b) => (typeof a === 'string' ? a : key) + (b ? `:${JSON.stringify(b)}` : '') }),
}));
const auth = { apiFetch: vi.fn(), user: { id: 'u1' } };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const submitSupportTicket = vi.fn();
vi.mock('../api/support', () => ({ submitSupportTicket: (...a) => submitSupportTicket(...a) }));

const BetaFeedbackModal = (await import('./BetaFeedbackModal')).default;

const renderForm = () => render(<MemoryRouter><BetaFeedbackModal feature="tableEdit" onClose={() => {}} /></MemoryRouter>);

beforeEach(() => { vi.clearAllMocks(); });

test('sends a ticket naming the feature, and thanks the sender', async () => {
  submitSupportTicket.mockResolvedValue({ ok: true, json: async () => ({ ticket: { _id: 't1' } }) });
  renderForm();
  const send = screen.getByRole('button', { name: 'Send feedback' });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Enter going down the column is great  ' } });
  fireEvent.click(send);
  await waitFor(() => expect(submitSupportTicket).toHaveBeenCalledWith(auth.apiFetch, {
    category: 'beta', feature: 'tableEdit', message: 'Enter going down the column is great',
  }));
  expect(await screen.findByText(/Your feedback is with the Cellarion team/)).toBeInTheDocument();
});

test('a refused ticket shows the server\'s reason and keeps the text', async () => {
  submitSupportTicket.mockResolvedValue({ ok: false, json: async () => ({ error: 'Too many tickets' }) });
  renderForm();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many tickets');
  expect(screen.getByRole('textbox')).toHaveValue('Hello');
});
