import { render, screen, fireEvent, act } from '@testing-library/react';
import { vi } from 'vitest';

// The texts there are already, translated by the server's own AI: how many are
// left, the button, how far it is, and what came of it.
vi.mock('react-i18next', () => {
  const t = (key, english, values) => (typeof english === 'string' ? english.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name])) : key);
  return { useTranslation: () => ({ t }) };
});
const { default: TextTranslationJob } = await import('./TextTranslationJob');

const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const idle = { status: 'idle' };
const serving = (...answers) => vi.fn(async () => (answers.length > 1 ? answers.shift() : answers[0]));

test('says how many are missing and who pays, and the button starts it', async () => {
  const api = serving(ok({ job: idle, missing: 312 }), ok({ job: { status: 'running', done: 0, total: 312 } }, 202));
  render(<TextTranslationJob apiFetch={api} />);
  expect(await screen.findByText('312 texts have no translation in this language yet.')).toBeTruthy();
  expect(screen.getByText(/costs what your provider takes/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Translate the texts you have already' }));
  expect(await screen.findByText(/0 of 312 done/)).toBeTruthy();
  expect(api.mock.calls.map(([url, options]) => [url, options?.method])).toEqual([
    ['/api/superadmin/ai/text-translation', undefined], ['/api/superadmin/ai/text-translation/start', 'POST'],
  ]);
});

test('while it runs it looks again by itself, and says what came of it', async () => {
  vi.useFakeTimers();
  try {
    const api = serving(ok({ job: { status: 'running', done: 10, total: 20 }, missing: 10 }), ok({ job: { status: 'completed', saved: 18, failed: 2 }, missing: 2 }));
    render(<TextTranslationJob apiFetch={api} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/10 of 20 done/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText('18 texts translated.')).toBeTruthy();
    expect(screen.getByText(/2 could not be translated/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(api).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

test('it can be stopped, and a job that broke off says why', async () => {
  const api = serving(ok({ job: { status: 'running', done: 1, total: 9 }, missing: 8 }), ok({ job: { status: 'stopping', done: 1, total: 9 } }));
  const { unmount } = render(<TextTranslationJob apiFetch={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
  expect((await screen.findByRole('button', { name: 'Stopping…' })).disabled).toBe(true);
  unmount();
  render(<TextTranslationJob apiFetch={serving(ok({ job: { status: 'error', saved: 3, failed: 0, lastError: 'rate_limit_exceeded' }, missing: 5 }))} />);
  expect(await screen.findByText('Stopped: rate_limit_exceeded')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Translate the texts you have already' })).toBeTruthy();
});

test('with nothing missing there is no button, and a refusal shows the server\'s words', async () => {
  const { unmount } = render(<TextTranslationJob apiFetch={serving(ok({ job: idle, missing: 0 }))} />);
  expect(await screen.findByText('Every text has a translation in this language.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  unmount();
  render(<TextTranslationJob apiFetch={serving(ok({ error: 'No AI provider is set up on this server', code: 'x' }, 409))} />);
  expect(await screen.findByText('No AI provider is set up on this server')).toBeTruthy();
});
