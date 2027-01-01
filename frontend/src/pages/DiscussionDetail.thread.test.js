/**
 * Finding the way in a long thread: where it opens, what loads by itself and
 * what stays still meanwhile, the jumps (slider, quote, link), and the place
 * that is kept for the next visit.
 */
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { createApiFetch } from '../utils/apiFetch';
import { layOutPage, REPLY, LINE, GAP, LONG_TEXT } from '../components/thread/__fixtures__/page';

vi.mock('../api/discussions', () => ({
  getDiscussion: vi.fn(), getDiscussionReplies: vi.fn(), getThreadTimeline: vi.fn(), saveThreadPlace: vi.fn(),
  createReply: vi.fn(), updateReply: vi.fn(), deleteReply: vi.fn(), toggleReaction: vi.fn(),
}));
const { auth } = vi.hoisted(() => ({ auth: { apiFetch: () => {}, user: null } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('react-i18next', async () => {
  const en = (await import('../locales/en/translation.json')).default;
  const t = (key, a, b) => {
    const vars = (typeof a === 'object' && a) || b || {};
    const named = vars.count === undefined ? key : `${key}_${vars.count === 1 ? 'one' : 'other'}`;
    const at = (path) => path.split('.').reduce((o, k) => o?.[k], en);
    return String(at(named) ?? at(key) ?? (typeof a === 'string' ? a : key)).replace(/{{(\w+)}}/g, (m, name) => vars[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../utils/timeAgo', () => ({ default: () => '1 day ago' }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../components/DiscussionComposer', () => ({
  default: ({ value, onChange, onTextLengthChange }) => (
    <textarea aria-label="composer" value={value} onChange={(e) => { onChange(e.target.value); onTextLengthChange(e.target.value.length); }} />
  ),
}));
vi.mock('../components/WatchThreadButton', () => ({ default: () => null }));
vi.mock('../components/ParticipantStack', () => ({ default: () => null }));
vi.mock('../components/CommunityCTA', () => ({ default: () => null }));
vi.mock('../components/WineSearchPicker', () => ({ default: () => null }));

const api = await import('../api/discussions');
const DiscussionDetail = (await import('./DiscussionDetail')).default;
const { PAUSE_MS, AT_MOST_EVERY_MS } = await import('../hooks/useThreadReading');

const ME = { id: 'me', roles: ['user'] };
const WRITER = { _id: 'w1', username: 'writer', displayName: 'A Writer' };
const idOf = (number) => String(number).padStart(24, '0');
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });

// ── A server that pages as backend/src/services/threadReplies does ──
let thread;    // the replies it has
let place;     // what it says about the member's place
const reply = (number, more = {}) => ({
  _id: idOf(number), number, body: `<p>Words of ${number}</p>`, author: WRITER,
  createdAt: new Date(Date.UTC(2026, 9, 1 + number)).toISOString(), updatedAt: new Date(Date.UTC(2026, 9, 1 + number)).toISOString(), ...more,
});
const fill = (count, each = () => ({})) => { thread = Array.from({ length: count }, (_, i) => reply(i + 1, each(i + 1))); };
function serve(_fetch, _id, query) {
  const q = new URLSearchParams(query);
  const limit = Number(q.get('limit'));
  const total = thread.length;
  let number = q.get('reply') ? thread.find((r) => r._id === q.get('reply'))?.number : Number(q.get('number')) || null;
  if (q.get('reply') && !number) return Promise.resolve(answer({ error: 'Reply not found' }, 404));
  if (q.get('resume')) number ??= place?.firstNew ?? 1;
  const offset = number ? Math.max(0, Math.min(Math.min(number, total) - 1 - Math.floor(limit / 3), total - limit)) : Number(q.get('offset'));
  return Promise.resolve(answer({ replies: thread.slice(offset, offset + limit), total, ...(q.get('resume') ? { place } : {}) }));
}

let page;
beforeEach(() => {
  vi.clearAllMocks();
  auth.user = ME;
  auth.apiFetch = () => {};
  place = null;
  page = layOutPage();
  api.getDiscussion.mockResolvedValue(answer({ discussion: {
    _id: 'd1', slug: 'd1', title: 'Which fridge?', body: '<p>Well?</p>', category: 'general', replyCount: 3, author: { _id: 'op', username: 'op' },
    createdAt: '2026-10-01T10:00:00Z', updatedAt: '2026-10-01T10:00:00Z',
  } }));
  api.getDiscussionReplies.mockImplementation(serve);
  api.getThreadTimeline.mockImplementation(async () => answer({
    total: thread.length, writers: [WRITER], points: thread.map((r) => ({ number: r.number, at: r.createdAt, by: 0 })),
  }));
  api.saveThreadPlace.mockResolvedValue(answer(null, 204));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { page.restore(); vi.useRealTimers(); delete Element.prototype.scrollIntoView; window.location.hash = ''; });

async function openThread(address = '/community/discussions/d1') {
  const view = render(
    <MemoryRouter initialEntries={[address]}>
      <Link to={`/community/discussions/d1#reply-${idOf(3)}`}>a notice</Link>
      <Link to="/community/discussions/d2">another thread</Link>
      <Routes><Route path="/community/discussions/:idOrSlug" element={<DiscussionDetail />} /></Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect(document.querySelector('.thread, .discussion-detail__replies')).not.toBeNull());
  return view;
}
const shown = () => [...document.querySelectorAll('[data-reply-number]')].map((el) => Number(el.dataset.replyNumber));
const range = () => { const all = shown(); expect(all).toEqual(all.map((_, i) => all[0] + i)); return [all[0], all.at(-1)]; };
const asked = () => api.getDiscussionReplies.mock.calls.map((c) => c[2]);
const counter = () => document.querySelector('.thread-dock__place')?.textContent ?? null;
const card = (number) => document.getElementById(`reply-${idOf(number)}`);
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const scrollTo = (y) => act(async () => { page.scrollTo(y); await new Promise((r) => setTimeout(r, 40)); });
const LONG_POST = { body: `<p>${LONG_TEXT}</p>` };

describe('where a thread opens', () => {
  test('at the first reply the member has not read, under a line that says how many there are', async () => {
    fill(40);
    place = { read: 36, newCount: 4, firstNew: 37 };
    await openThread();
    expect(screen.getByText('4 new replies')).toBeInTheDocument();
    expect(page.top(37)).toBe(GAP + LINE);
    expect(asked()).toEqual(['limit=30&resume=1']);
    expect([36, 37, 40].map((n) => card(n).classList.contains('reply-card--new'))).toEqual([false, true, true]);
    await waitFor(() => expect(counter()).toBe('37 of 40'));
  });

  test('one new reply is "1 new reply", also in a short thread, and a reply of their own is not marked', async () => {
    fill(5, (n) => (n === 5 ? { author: { _id: 'me', username: 'me' } } : {}));
    place = { read: 3, newCount: 1, firstNew: 4 };
    await openThread();
    expect(screen.getByText('1 new reply')).toBeInTheDocument();
    expect(page.y).toBe(page.height() - 800);
    expect(card(4).className).toContain('reply-card--new');
    expect(card(5).className).not.toContain('reply-card--new');
  });

  test.each([
    ['on a first visit', ME, null],
    ['with nothing new', ME, { read: 40, newCount: 0, firstNew: null }],
    ['signed out', null, null],
  ])('at the top %s, without a line', async (_, user, where) => {
    auth.user = user;
    fill(40);
    place = where;
    await openThread();
    expect(page.y).toBe(0);
    expect(range()[0]).toBe(1);
    expect(screen.queryByText(/new repl/)).toBeNull();
  });

  test('and stays there while the page above it still grows, until the reader takes over', async () => {
    let grown;
    vi.stubGlobal('ResizeObserver', class { constructor(fn) { this.fn = fn; } observe(el) { if (el === document.body) grown = this.fn; } disconnect() {} });
    fill(60);
    place = { read: 36, newCount: 24, firstNew: 37 };
    await openThread();
    const late = (px) => act(async () => { page.growHeader(px); grown(); await new Promise((r) => setTimeout(r, 40)); });
    await late(150);
    expect(page.top(37)).toBe(GAP + LINE);
    await scrollTo(page.y + 300);
    await late(150);
    expect(page.top(37)).toBe(GAP + LINE - 300 + 150);
    vi.unstubAllGlobals();
  });

  test('at that reply too where long posts above it are folded, and none counts as read that was not on the screen', async () => {
    fill(60, (n) => (n % 3 === 0 ? LONG_POST : {}));
    place = { read: 36, newCount: 24, firstNew: 37 };
    const { unmount } = await openThread();
    expect(card(36).querySelector('.folded-text')).not.toBeNull();
    expect(page.top(37)).toBe(GAP + LINE);
    await settled();
    expect(page.top(37)).toBe(GAP + LINE);
    unmount();
    // 37 begins at 56, so 40 begins at 656 and 41 is below the screen.
    expect(api.saveThreadPlace.mock.calls.map((c) => Number(c[2]))).toEqual([40]);
  });

  test('and stays there when a scroll is told of before the change of the page, until the reader scrolls without a hand on the page', async () => {
    fill(60);
    place = { read: 36, newCount: 24, firstNew: 37 };
    await openThread();
    const late = (px) => act(async () => { page.growHeader(px); window.dispatchEvent(new Event('scroll')); });
    await late(150);
    await settled();
    expect(page.top(37)).toBe(GAP + LINE);
    // The scrollbar: the page only hears that it was scrolled.
    await act(async () => { window.scrollBy({ top: 300 }); });
    await settled();
    await late(150);
    await settled();
    expect(page.top(37)).toBe(GAP + LINE - 300 + 150);
  });

  test("and the browser's own search may leave it for a word in a folded post", async () => {
    fill(60, (n) => (n === 39 ? LONG_POST : {}));
    place = { read: 36, newCount: 24, firstNew: 37 };
    await openThread();
    await settled();
    const box = card(39).querySelector('.folded-text');
    const before = page.y;
    await act(async () => { box.scrollTop = 500; fireEvent.scroll(box); });
    await settled();
    expect(card(39).querySelector('.folded-text')).toBeNull();
    expect(page.y).toBe(before + 500);
  });

  test('a member whose token has run out gets a new one and lands there, not at the top as a visitor', async () => {
    fill(40);
    place = { read: 36, newCount: 4, firstNew: 37 };
    const { getDiscussionReplies } = await vi.importActual('../api/discussions');
    api.getDiscussionReplies.mockImplementation(getDiscussionReplies);
    let token = 'old';
    const signOut = vi.fn();
    auth.apiFetch = createApiFetch(() => token, async () => { token = 'new'; return token; }, signOut);
    // As the route answers: an old token is refused only where the place is asked for.
    const sent = [];
    vi.stubGlobal('fetch', async (url, { headers }) => {
      sent.push(headers.Authorization);
      return url.includes('resume=1') && headers.Authorization !== 'Bearer new'
        ? answer({ error: 'Token expired' }, 401) : serve(null, null, url.split('?')[1]);
    });
    await openThread();
    expect(page.top(37)).toBe(GAP + LINE);
    expect(sent).toEqual(['Bearer old', 'Bearer new']);
    expect(signOut).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  test('another thread opens at its own top, not at the reply this one was opened at', async () => {
    fill(60);
    place = { read: 36, newCount: 24, firstNew: 37 };
    await openThread();
    let arrive;
    api.getDiscussionReplies.mockImplementation(() => new Promise((done) => { arrive = () => done(serve(null, null, 'limit=60&offset=0')); }));
    await act(async () => { fireEvent.click(screen.getByText('another thread')); });
    await act(async () => { window.scrollBy({ top: -page.y }); arrive(); });
    expect(range()).toEqual([1, 60]);
    await settled();
    expect(page.y).toBe(0);
  });
});

describe('a link to one reply', () => {
  test('opens the thread at it, lit up, and keeps the hash when the address becomes the slug', async () => {
    fill(100);
    const replace = vi.spyOn(window.history, 'replaceState');
    window.location.hash = `#reply-${idOf(70)}`;
    api.getDiscussion.mockResolvedValue(answer({ discussion: { _id: 'd1', slug: 'which-fridge', title: 'Which fridge?', body: '', category: 'general', author: {} } }));
    await openThread(`/community/discussions/d1#reply-${idOf(70)}`);
    expect(page.top(70)).toBe(GAP);
    expect(asked()).toEqual([`limit=30&resume=1&reply=${idOf(70)}`]);
    expect(card(70).querySelector('.reply-card__light')).not.toBeNull();
    expect(document.querySelectorAll('.reply-card__light')).toHaveLength(1);
    expect(replace.mock.calls.map((c) => c[2])).toContain(`/community/discussions/which-fridge#reply-${idOf(70)}`);
    replace.mockRestore();
  });

  test('to a reply that is not in the thread opens it as without', async () => {
    fill(40);
    place = { read: 36, newCount: 4, firstNew: 37 };
    await openThread(`/community/discussions/d1#reply-${'f'.repeat(24)}`);
    expect(page.top(37)).toBe(GAP + LINE);
    expect(asked().at(-1)).toBe('limit=30&resume=1');
  });

  test('from a notice while the thread is open goes there, near or far, and so does a push that changes the hash', async () => {
    fill(100);
    place = { read: 69, newCount: 31, firstNew: 70 };
    await openThread();
    await act(async () => { fireEvent.click(screen.getByText('a notice')); });
    await waitFor(() => expect(page.top(3)).toBe(GAP));
    expect(range()[0]).toBe(1);
    expect(document.activeElement).toBe(card(3));
    await act(async () => { window.location.hash = `#reply-${idOf(8)}`; window.dispatchEvent(new Event('hashchange')); });
    await waitFor(() => expect(page.top(8)).toBe(GAP));
  });

  test('every reply has its number as a link to itself', async () => {
    fill(3);
    await openThread();
    expect(within(card(2)).getByRole('link', { name: 'Link to reply 2' })).toHaveAttribute('href', `/community/discussions/d1#reply-${idOf(2)}`);
  });
});

describe('more replies', () => {
  test('come by themselves near the lower end, each once', async () => {
    fill(100);
    await openThread();
    expect(range()).toEqual([1, 30]);
    await scrollTo(3000);
    expect(range()).toEqual([1, 30]);
    await scrollTo(5000);
    await waitFor(() => expect(range()).toEqual([1, 60]));
    expect(asked()).toEqual(['limit=30&resume=1', 'limit=30&offset=30']);
  });

  test('come in above without moving what is being read', async () => {
    fill(100);
    place = { read: 69, newCount: 31, firstNew: 70 };
    await openThread();
    expect(range()).toEqual([60, 89]);
    // What is at the top of the screen now, and where.
    await act(async () => { page.scrollTo(page.y - 6 * REPLY); });
    const [reading, top] = [64, page.top(64)];
    expect(top).toBeLessThan(800);
    await waitFor(() => expect(range()[0]).toBe(30));
    expect(page.top(reading)).toBe(top);
    expect(asked()).toContain('limit=30&offset=29');
  });

  test('that did not come say so, and wait for the button', async () => {
    fill(100);
    await openThread();
    api.getDiscussionReplies.mockResolvedValue(answer({ error: 'no' }, 503));
    await scrollTo(5000);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cellarion could not answer just now. Try again in a moment.');
    const before = asked().length;
    await scrollTo(5200);
    await scrollTo(5600);
    expect(asked()).toHaveLength(before);
    api.getDiscussionReplies.mockImplementation(serve);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load More Replies' })); });
    expect(range()).toEqual([1, 60]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('do not push the composer away from somebody who writes', async () => {
    fill(100);
    await openThread();
    await act(async () => { screen.getByLabelText('composer').focus(); });
    await scrollTo(page.height());
    expect(range()).toEqual([1, 30]);
  });

  test('a thread that could not be opened says so, and can be tried again', async () => {
    fill(3);
    api.getDiscussionReplies.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openThread();
    expect(screen.getByRole('alert')).toHaveTextContent('Cellarion could not be reached.');
    expect(screen.queryByText(/No replies yet/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(shown()).toEqual([1, 2, 3]));
  });
});

describe('the slider', () => {
  test('is there from 15 replies, and only then is its list asked for', async () => {
    fill(14);
    const { unmount } = await openThread();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(counter()).toBeNull();
    expect(api.getThreadTimeline).not.toHaveBeenCalled();
    unmount();
    fill(15);
    await openThread();
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuemax', '15');
    expect(counter()).toBe('1 of 15');
    expect(api.getThreadTimeline).toHaveBeenCalledTimes(1);
  });

  test('goes to a reply that is not on the page: what was there makes place for what is around it', async () => {
    fill(1000);
    await openThread();
    const slider = screen.getByRole('slider');
    await waitFor(() => expect(api.getThreadTimeline).toHaveBeenCalled());
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringMatching(/^Reply 1000 of 1000, .*2029.*, A Writer$/));
    expect(asked()).toHaveLength(1);
    await act(async () => { fireEvent.keyUp(slider, { key: 'End' }); });
    expect(range()).toEqual([971, 1000]);
    expect(asked().at(-1)).toBe('limit=30&number=1000');
    // The last reply cannot get to the top of the screen, and is the one the reader is at.
    expect(counter()).toBe('1000 of 1000');
  });

  test('a jump that fails leaves the reader where they are and says so', async () => {
    fill(1000);
    await openThread();
    api.getDiscussionReplies.mockResolvedValue(answer({}, 503));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Latest reply/ })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in a moment.');
    expect(page.y).toBe(0);
    expect(counter()).toBe('1 of 1000');
    api.getDiscussionReplies.mockImplementation(serve);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    expect(range()).toEqual([971, 1000]);
  });

  test('on a phone its button opens it, and a jump, Escape or a tap beside it closes it', async () => {
    fill(20);
    await openThread();
    const button = screen.getByRole('button', { name: '1 of 20' });
    const open = () => button.getAttribute('aria-expanded') === 'true' && document.querySelector('.thread-side--open') !== null;
    for (const close of [
      () => fireEvent.click(screen.getByRole('button', { name: /^Latest reply/ })),
      () => fireEvent.keyDown(screen.getByRole('slider'), { key: 'Escape' }),
      () => fireEvent.click(document.querySelector('.thread-side__veil')),
    ]) {
      expect(open()).toBe(false);
      fireEvent.click(button);
      expect(open()).toBe(true);
      expect(document.activeElement).toBe(screen.getByRole('slider'));
      await act(async () => { close(); });
      expect(document.activeElement).toBe(button);
    }
  });
});

describe('a quote', () => {
  const quote = (number) => ({ quote: { replyId: idOf(number), authorName: 'A Writer', body: 'Words of it', number } });

  test('leads to the post it came from, and a button back', async () => {
    fill(100, (n) => (n === 80 ? quote(5) : {}));
    place = { read: 79, newCount: 21, firstNew: 80 };
    await openThread();
    await act(async () => { fireEvent.click(within(card(80)).getByRole('button', { name: /wrote:/ })); });
    expect(page.top(5)).toBe(GAP);
    expect(range()).toEqual([1, 30]);
    expect(card(5).querySelector('.reply-card__light')).not.toBeNull();
    expect(document.activeElement).toBe(card(5));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to 80' })); });
    expect(page.top(80)).toBe(GAP + LINE);
    expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
  });

  test('of a post that is removed or gone is no button, and stops being one when the post is removed here', async () => {
    auth.user = { id: 'me', roles: ['moderator'] };
    fill(4, (n) => ({ 3: { quote: { replyId: idOf(1), authorName: 'A Writer', body: 'Words of it' } }, 4: quote(2) }[n] || {}));
    await openThread();
    const quoteIn = (n) => within(card(n)).queryByRole('button', { name: /wrote:/ });
    expect(within(card(3)).getByText('Words of it')).toBeInTheDocument();
    expect(quoteIn(3)).toBeNull();
    expect(quoteIn(4)).not.toBeNull();
    api.deleteReply.mockResolvedValue(answer({ reply: {} }));
    fireEvent.click(within(card(2)).getByRole('button', { name: 'Delete' }));
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' })); });
    expect(card(2)).toHaveTextContent('[This reply has been removed]');
    expect(quoteIn(4)).toBeNull();
    expect(shown()).toEqual([1, 2, 3, 4]);
  });

  test('survives an edit of the reply it stands in', async () => {
    fill(4, (n) => (n === 4 ? { ...quote(2), author: { _id: 'me', username: 'me' } } : {}));
    await openThread();
    api.updateReply.mockResolvedValue(answer({ reply: { _id: idOf(4), body: '<p>Better words</p>', updatedAt: '2026-12-01T00:00:00Z', quote: { replyId: idOf(2), body: 'Words of it' } } }));
    fireEvent.click(within(card(4)).getByRole('button', { name: 'Edit' }));
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })); });
    expect(card(4)).toHaveTextContent('Better words');
    expect(within(card(4)).getByRole('button', { name: /wrote:/ })).toBeInTheDocument();
  });
});

describe('a new reply', () => {
  async function post() {
    const own = () => reply(thread.length + 1, { _id: 'a'.repeat(24), body: '<p>My own words</p>', author: { _id: 'me', username: 'me' } });
    api.createReply.mockImplementation(async () => { thread.push(own()); return answer({ reply: thread.at(-1) }, 201); });
    fireEvent.change(screen.getByLabelText('composer'), { target: { value: 'My own words' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post Reply' })); });
  }

  test('is shown once, at the end, when the end was not on the page', async () => {
    fill(100);
    await openThread();
    await post();
    await waitFor(() => expect(range()).toEqual([72, 101]));
    expect(screen.getAllByText('My own words').filter((el) => el.tagName === 'P')).toHaveLength(1);
    expect(screen.getByLabelText('composer')).toHaveValue('');
    expect(counter()).toBe('101 of 101');
  });

  test('comes under the others when the end is here, and the page stays', async () => {
    fill(20);
    await openThread();
    await scrollTo(2000);
    await post();
    expect(range()).toEqual([1, 21]);
    expect(page.y).toBe(2000);
    expect(asked()).toHaveLength(1);
  });

  test.each([[7, [1, 7]], [40, [1, 30]]])('does not come into another thread, of %i replies, that was opened before it was stored', async (count, whole) => {
    fill(7);
    await openThread();
    let stored;
    api.createReply.mockImplementation(() => new Promise((done) => { stored = () => done(answer({ reply: reply(8, { _id: 'a'.repeat(24), body: '<p>My own words</p>' }) }, 201)); }));
    fireEvent.change(screen.getByLabelText('composer'), { target: { value: 'My own words' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post Reply' })); });

    fill(count, (n) => ({ body: `<p>Another thread ${n}</p>` }));
    await act(async () => { fireEvent.click(screen.getByText('another thread')); });
    await waitFor(() => expect(screen.getByText('Another thread 1')).toBeInTheDocument());
    const before = api.getDiscussionReplies.mock.calls.length;
    await act(async () => { stored(); });
    expect(range()).toEqual(whole);
    expect(card(whole[1])).toHaveTextContent(`Another thread ${whole[1]}`);
    expect(api.getDiscussionReplies.mock.calls).toHaveLength(before);
  });
});

describe('the place that is kept', () => {
  const sent = () => api.saveThreadPlace.mock.calls.map((c) => Number(c[2]));
  const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  test('is the furthest reply on the screen, sent when the reading pauses, and seldom', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fill(28);
    await openThread();
    // The screen ends at 800: reply 2 begins at 600, reply 3 at 800.
    await wait(PAUSE_MS - 500);
    expect(sent()).toEqual([]);
    await wait(600);
    expect(sent()).toEqual([2]);
    await scrollTo(1000);
    await scrollTo(200);
    await wait(PAUSE_MS + 1000);
    expect(sent()).toEqual([2]);
    await wait(AT_MOST_EVERY_MS);
    expect(sent()).toEqual([2, 7]);
    await wait(AT_MOST_EVERY_MS * 2);
    expect(sent()).toEqual([2, 7]);
  });

  test('goes at once when the page is left, and only if there is something new to tell', async () => {
    fill(28);
    place = { read: 4, newCount: 24, firstNew: 5 };
    const { unmount } = await openThread();
    await scrollTo(0);
    await scrollTo(3000);
    fireEvent(window, new Event('pagehide'));
    expect(sent()).toEqual([17]);
    await scrollTo(0);
    fireEvent(window, new Event('pagehide'));
    unmount();
    expect(sent()).toEqual([17]);
  });

  test('waits for a tab that was opened in the background to be looked at, and goes when it is hidden again', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const turn = (to) => act(async () => { visibility.mockReturnValue(to); document.dispatchEvent(new Event('visibilitychange')); });
    fill(28);
    await openThread();
    await turn('hidden');
    expect(sent()).toEqual([]);
    await turn('visible');
    await turn('hidden');
    expect(sent()).toEqual([2]);
    visibility.mockRestore();
  });

  test('is not what was read already', async () => {
    fill(28);
    place = { read: 28, newCount: 0, firstNew: null };
    const { unmount } = await openThread();
    await scrollTo(1000);
    unmount();
    expect(sent()).toEqual([]);
  });

  test('a post that fills the screen alone is not a reply that was read', async () => {
    fill(28);
    const { unmount } = await openThread();
    unmount();
    expect(sent()).toEqual([2]);
  });

  test.each([['a visitor', null], ['a demo account', { ...ME, isDemo: true }]])('%s has none', async (_, user) => {
    auth.user = user;
    fill(28);
    const { unmount } = await openThread();
    await scrollTo(2000);
    unmount();
    expect(sent()).toEqual([]);
  });
});
