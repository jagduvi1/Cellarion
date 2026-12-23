import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '../locales/en/translation.json';
import { answer } from '../components/tastings/__fixtures__/tasting';

// The reports on a tasting's write-up in the moderators' queue: what is reported
// is read here with its host, and its page is taken down from here. What the
// queue does with the forum's reports is as it was.

const text = (key, values = {}) => {
  const said = key.split('.').reduce((node, part) => node?.[part], en) ?? en.moderationReports[`${key.split('.').at(-1)}_other`] ?? key;
  return String(said).replace(/\{\{(\w+)\}\}/g, (match, name) => values[name] ?? match);
};
vi.mock('react-i18next', () => {
  const t = (key, second) => text(key, typeof second === 'object' ? second : {});
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: AdminModerationReports } = await import('./AdminModerationReports');

const REPORTED = '2026-11-23T10:00:00.000Z';
const report = (over = {}) => ({
  _id: 'r1', user: null, discussion: null, reply: null, reason: 'harassment', details: 'It is about me', status: 'pending', createdAt: REPORTED,
  tasting: { _id: 't1', name: 'Barolo night', host: { _id: 'u9', username: 'hanna', displayName: 'Hanna' }, writeup: { text: 'He fell asleep.', token: 'LINKLINKLINKLINKLINKLI', editedAt: '2026-11-22T10:00:00.000Z' } },
  ...over,
});
let queue;
let takeDown;
// What a report is once it is dealt with, as the server answers it: with ids where the queue has what they stand for.
const dealtWith = (status) => ({ ...queue[0], status, resolvedAt: '2026-11-25T10:00:00.000Z', resolvedBy: 'm1', tasting: 't1' });
const open = async () => {
  const rendered = render(<MemoryRouter><AdminModerationReports /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Harassment/ }));
  return rendered;
};
const pressTakeDown = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Take down' })); });
};
const calls = () => auth.apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST');

beforeEach(() => {
  queue = [report()];
  takeDown = async () => { queue = []; return answer({ takenDown: true, reports: 1 }); };
  auth = { apiFetch: vi.fn(async (url, options) => {
    if (options?.method === 'POST') return takeDown();
    if (options?.method === 'PATCH') { const body = { report: dealtWith(JSON.parse(options.body).status) }; queue = []; return answer(body); }
    return answer({ reports: queue, total: queue.length, pages: 1 });
  }) };
});

test('a reported write-up shows its text, its host and its page, and that nobody signed the report', async () => {
  await open();
  expect(screen.getAllByText('Tasting write-up')).toHaveLength(2);
  expect(screen.getAllByText('He fell asleep.')).toHaveLength(2);
  expect(screen.getByText('Hanna')).toBeTruthy();
  expect(screen.getAllByText('Unknown')).toHaveLength(2);
  const page = screen.getByRole('link', { name: 'Barolo night →' });
  expect([page.getAttribute('href'), page.getAttribute('target')]).toEqual(['/tastings/writeup/LINKLINKLINKLINKLINKLI', '_blank']);
  expect(screen.queryByText(en.moderationReports.editedSince)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete content' })).toBeNull();
});

test('a text its host changed after the report says so', async () => {
  queue = [report({ tasting: { ...report().tasting, writeup: { ...report().tasting.writeup, editedAt: '2026-11-24T10:00:00.000Z' } } })];
  await open();
  expect(screen.getByText('The text was changed after this report.')).toBeTruthy();
});

test('Take down asks first, sends which text was read, and says that it was done', async () => {
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
  expect(calls()).toEqual([]);
  expect(screen.getByRole('dialog').textContent).toMatch(/Its link stops working at once\. The host keeps the text/);
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Take down' })); });
  const [[url, options]] = calls();
  expect([url, JSON.parse(options.body)]).toEqual(['/api/tastings/t1/writeup/takedown', { shown: { editedAt: '2026-11-22T10:00:00.000Z' } }]);
  expect(await screen.findByText('Taken down. Its open reports are marked resolved.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
});

test('a text that was changed meanwhile is not taken down: the new one is there to read', async () => {
  takeDown = async () => {
    queue = [report({ tasting: { ...report().tasting, writeup: { ...report().tasting.writeup, text: 'He was tired.', editedAt: '2026-11-24T10:00:00.000Z' } } })];
    return answer({ error: 'The tasting changed while you were working. Look again, then try once more.', code: 'tasting_changed' }, 409);
  };
  await open();
  await pressTakeDown();
  expect(await screen.findByText(/^The tasting changed while you were working/)).toBeTruthy();
  expect(screen.getAllByText('He was tired.')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Take down' })).toBeTruthy();
});

test.each([['Dismiss', 'Report dismissed'], ['Mark Resolved', 'Report marked as resolved']])('%s leaves the report readable, whether the write-up is still published or not', async (name, said) => {
  for (const tasting of [report().tasting, null]) {
    queue = [report({ tasting })];
    const { unmount } = await open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    expect(screen.getByText(new RegExp(said))).toBeTruthy();
    expect(screen.getByText(tasting ? 'He fell asleep.' : 'This content has been removed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name })).toBeNull();
    unmount();
  }
});

test('a write-up that is published no more is content that was removed, and called nothing else', async () => {
  queue = [report({ tasting: null })];
  await open();
  expect(screen.getAllByText('This content has been removed.')).toHaveLength(2);
  expect(screen.queryByText('Discussion')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
});
