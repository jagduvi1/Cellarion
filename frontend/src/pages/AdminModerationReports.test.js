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
let dealWith;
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
  dealWith = async ({ status }) => { const body = { report: dealtWith(status) }; queue = []; return answer(body); };
  auth = { apiFetch: vi.fn(async (url, options) => {
    if (options?.method === 'POST') return takeDown();
    if (options?.method === 'PATCH') return dealWith(JSON.parse(options.body));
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

test.each(['Dismiss', 'Mark Resolved'])('%s says which report was read; one with new words is not dealt with, and is there to read', async (name) => {
  const done = dealWith;
  const sent = [];
  dealWith = async (body) => {
    sent.push(body);
    if (body.shown.createdAt === queue[0].createdAt) return done(body);
    return answer({ error: 'This report has new words. Look again, then decide.', code: 'report_changed' }, 409);
  };
  await open();
  // The member wrote more while the moderator was reading, and the report has come to the front of the queue.
  queue = [report({ createdAt: '2026-11-24T10:00:00.000Z', details: 'It names my daughter' })];
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  expect(await screen.findByText('This report has new words. Look again, then decide.')).toBeTruthy();
  expect(screen.getByText('It names my daughter')).toBeTruthy();
  expect(screen.queryByText('It is about me')).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  expect(screen.queryByRole('button', { name })).toBeNull();
  expect(sent.map((body) => body.shown)).toEqual([{ createdAt: REPORTED }, { createdAt: '2026-11-24T10:00:00.000Z' }]);
});

test('a report with new words is found though it was read on a later page: it is on the first one now', async () => {
  const other = report({ _id: 'r2', reason: 'spam', details: 'Somebody else', createdAt: '2026-11-20T10:00:00.000Z' });
  const pages = { 1: [report({ _id: 'r3', reason: 'other', details: 'Newest' })], 2: [report()] };
  auth.apiFetch = vi.fn(async (url, options) => {
    if (options?.method === 'PATCH') {
      pages[1] = [report({ createdAt: '2026-11-24T10:00:00.000Z', details: 'It names my daughter' })];
      pages[2] = [other];
      return answer({ error: 'This report has new words. Look again, then decide.', code: 'report_changed' }, 409);
    }
    const at = Number(new URL(url, 'https://x.test').searchParams.get('page'));
    return answer({ reports: pages[at], total: 21, pages: 2 });
  });
  render(<MemoryRouter><AdminModerationReports /></MemoryRouter>);
  await screen.findByRole('button', { name: /Other/ });
  fireEvent.click(screen.getByRole('button', { name: en.moderationReports.next }));
  fireEvent.click(await screen.findByRole('button', { name: /Harassment/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })); });
  expect(await screen.findByText('It names my daughter')).toBeTruthy();
  expect(screen.getByText('This report has new words. Look again, then decide.')).toBeTruthy();
  expect(screen.getByText('1 / 2')).toBeTruthy();
});

// Two pages of the queue with the report read on the second. What the moderator sends is answered by `act`, which may move the reports.
const openOnPageTwo = async (pages, act) => {
  auth.apiFetch = vi.fn(async (url, options) => {
    if (options?.method) return act(JSON.parse(options.body));
    const rows = pages[new URL(url, 'https://x.test').searchParams.get('page')];
    return rows ? answer({ reports: rows, total: 21, pages: 2 }) : answer({ error: 'Failed to list reports' }, 500);
  });
  render(<MemoryRouter><AdminModerationReports /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: en.moderationReports.next }));
  fireEvent.click(await screen.findByRole('button', { name: /Harassment/ }));
};
const newest = () => report({ _id: 'r3', reason: 'other', details: 'Newest', tasting: { ...report().tasting, _id: 't3', writeup: { text: 'All sound.', token: 'OTHEROTHEROTHEROTHEROT', editedAt: null } } });
const EDITED = '2026-11-24T09:00:00.000Z';
const edited = (over = {}) => report({ tasting: { ...report().tasting, writeup: { ...report().tasting.writeup, text: 'Eva fell asleep.', editedAt: EDITED } }, ...over });
const textChanged = () => answer({ error: 'The tasting changed while you were working. Look again, then try once more.', code: 'tasting_changed' }, 409);

test('a page is taken down from a later page of the queue too, once its new text and the new words about it have been read', async () => {
  const pages = { 1: [newest()], 2: [report()] };
  const sent = [];
  await openOnPageTwo(pages, ({ shown }) => {
    sent.push(shown.editedAt);
    if (shown.editedAt === EDITED) return answer({ takenDown: true, reports: 1 });
    // The host named somebody, and the member who reported the page wrote so: the report has come to the front.
    pages[1] = [edited({ createdAt: '2026-11-24T10:00:00.000Z', details: 'Now it names Eva' })];
    pages[2] = [newest()];
    return textChanged();
  });
  await pressTakeDown();
  expect(await screen.findByText(/^The tasting changed while you were working/)).toBeTruthy();
  expect(screen.getAllByText('Eva fell asleep.')).toHaveLength(2);
  expect(screen.getByText('Now it names Eva')).toBeTruthy();
  expect(screen.queryByText('He fell asleep.')).toBeNull();
  expect(screen.getByText('1 / 2')).toBeTruthy();
  await pressTakeDown();
  expect(await screen.findByText('Taken down. Its open reports are marked resolved.')).toBeTruthy();
  expect(sent).toEqual(['2026-11-22T10:00:00.000Z', EDITED]);
});

test('a report that is where it was is read again there: the queue does not go to its first page', async () => {
  const pages = { 1: [newest()], 2: [report()] };
  await openOnPageTwo(pages, () => { pages[2] = [edited()]; return textChanged(); });
  await pressTakeDown();
  expect(await screen.findAllByText('Eva fell asleep.')).toHaveLength(2);
  expect(screen.getByText('2 / 2')).toBeTruthy();
});

test('a report that waits no more is not left open with what it said: it closes, and why is still there to read', async () => {
  const pages = { 1: [newest()], 2: [report()] };
  await openOnPageTwo(pages, () => { pages[2] = []; return textChanged(); });
  await pressTakeDown();
  expect(await screen.findByText('Select a report to review')).toBeTruthy();
  expect(screen.getByText(/^The tasting changed while you were working/)).toBeTruthy();
  expect(screen.queryByText('He fell asleep.')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Dismissed' }));
  expect(screen.queryByText(/^The tasting changed while you were working/)).toBeNull();
});

test('a queue that cannot be read takes no report away from who is reading it', async () => {
  const pages = { 1: [newest()], 2: [report()] };
  await openOnPageTwo(pages, () => { pages[2] = null; return textChanged(); });
  await pressTakeDown();
  expect(await screen.findByText('Failed to list reports')).toBeTruthy();
  expect(screen.getByText('He fell asleep.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Take down' })).toBeTruthy();
});

test('content that is deleted says so, though its report closes with it', async () => {
  const thread = { _id: 'd1', title: 'Buy my wine', author: { _id: 'u8', username: 'sven' } };
  queue = [report({ tasting: null, discussion: thread })];
  auth.apiFetch.mockImplementation(async (url, options) => {
    if (options?.method === 'DELETE') { queue = []; return answer({ message: 'Discussion deleted' }); }
    return answer({ reports: queue, total: queue.length, pages: 1 });
  });
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Delete content' }));
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete content' })); });
  expect(auth.apiFetch).toHaveBeenCalledWith('/api/discussions/d1', expect.objectContaining({ method: 'DELETE' }));
  expect(await screen.findByText('Content deleted. The report was removed with it.')).toBeTruthy();
  expect(screen.queryByText('Buy my wine')).toBeNull();
});

test('a write-up that is published no more is content that was removed, and called nothing else', async () => {
  queue = [report({ tasting: null })];
  await open();
  expect(screen.getAllByText('This content has been removed.')).toHaveLength(2);
  expect(screen.queryByText('Discussion')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
});
