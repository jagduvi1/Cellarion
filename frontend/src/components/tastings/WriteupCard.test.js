import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView, answer, memoryStorage, deferred } from './__fixtures__/tasting';

// The host's write-up on the page of a closed tasting: nothing goes public
// before they said yes to it, what they typed is theirs until the server has it,
// and who was there finds its link in the results.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));
vi.mock('./TastingShare', () => ({ default: () => null }));

const { default: TastingRoom } = await import('./TastingRoom');
const { countUnsent, forgetAccountsUnsent, readUnsent } = await import('../../utils/tastingStore');
const { announceSignOut } = await import('../../utils/signedOut');

const LINK = 'LINKLINKLINKLINKLINKLI';
const PAGE = {
  name: 'Friday flight', date: '2026-11-20T19:00:00.000Z', mode: 'blind', method: 'score', scale: '100', text: '',
  wines: [{ letter: 'A', flight: null, name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', wineId: 'w1', rank: 1, average: 88, count: 3, mostDivisive: false }],
};
const DRAFT = { text: '', published: false, token: null, publishedAt: null, editedAt: null, takenDown: false, page: PAGE };
const PUBLISHED = { ...DRAFT, text: 'What an evening', published: true, token: LINK, publishedAt: '2026-11-22T10:00:00.000Z', page: { ...PAGE, text: 'What an evening' } };
const closed = (writeup, over = {}) => tastingView({
  status: 'closed',
  me: { tasterId: 't-host', role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true },
  can: { delete: true, writeup: true, publish: !writeup?.published && !writeup?.takenDown },
  flight: [], glasses: tastingView().glasses.map((g) => ({ ...tastingView().glasses[0], letter: g.letter })),
  writeup, ...over,
});

const [WRITTEN, LATER] = ['2026-11-22T09:00:00.000Z', '2026-11-23T09:00:00.000Z'];
const CHANGED = 'The tasting changed while you were working. Look again, then try once more.';
const changedMeanwhile = async () => answer({ error: CHANGED, code: 'tasting_changed' }, 409);

// The server: it holds the tasting, and does what a PUT asks for. A text is
// replaced by who knows which one is there, and it is another one from then on.
let view;
let sent;
let refuse;
const put = async (options) => {
  const body = JSON.parse(options.body);
  sent.push(body);
  if (refuse) return refuse();
  const text = body.text === undefined ? view.writeup.text : body.text.trim();
  const published = body.published ?? view.writeup.published;
  const isAnother = text !== view.writeup.text;
  if (isAnother && body.shown.editedAt !== view.writeup.editedAt) return changedMeanwhile();
  view = closed({
    ...view.writeup, text, editedAt: isAnother ? new Date(Date.parse(view.writeup.editedAt || WRITTEN) + 1000).toISOString() : view.writeup.editedAt, published, token: published ? LINK : null, publishedAt: published ? PUBLISHED.publishedAt : null, takenDown: view.writeup.takenDown && !published, page: { ...PAGE, text },
  }, { version: view.version + 1 });
  return answer({ tasting: view, changed: [] });
};

let session;
const renderRoom = () => render(
  <MemoryRouter><TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} /></MemoryRouter>,
);
// The room opens on the results, which is settled once it is drawn.
const openHostTab = async () => {
  await screen.findByRole('tab', { name: 'Host' });
  await act(async () => {});
  // Opening the tab asks for the tasting, as it is by then.
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); });
};
/** The room with the host's tab open. */
const openCard = async (writeup, over) => {
  view = closed(writeup, over);
  const rendered = renderRoom();
  await openHostTab();
  return rendered;
};
const field = () => screen.getByRole('textbox', { name: /^How the evening went/ });
const type = (text) => fireEvent.change(field(), { target: { value: text } });
const press = async (name, within_ = screen) => { await act(async () => { fireEvent.click(within_.getByRole('button', { name })); }); };
const dialog = () => screen.queryByRole('dialog');

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  sent = [];
  refuse = null;
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async (url, options = {}) => (options.method === 'PUT' && url === '/api/tastings/tasting1/writeup' ? put(options) : answer({}))) };
  session = { by: 'u1', guest: false, load: vi.fn(async () => answer({ tasting: view })), saveEntry: vi.fn(), leave: vi.fn() };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('Publish asks first, by the tasting\'s name and with what goes public, and sends what is in the field', async () => {
  await openCard({ ...DRAFT, text: 'An older draft' });
  type('What an evening');
  await press('Publish');
  expect(sent).toEqual([]);
  const question = dialog();
  expect(within(question).getByRole('heading', { name: 'Friday flight' })).toBeTruthy();
  expect(question.textContent).toMatch(/Anyone who has the link can read it\..*Name a person in your text only if they said yes\./);

  await press('Publish', within(question));
  expect(sent).toEqual([{ text: 'What an evening', published: true, shown: { published: false, editedAt: null } }]);
  expect(dialog()).toBeNull();
  const link = screen.getByRole('link', { name: `${window.location.origin}/tastings/writeup/${LINK}` });
  expect([link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['_blank', 'noopener']);
  expect(screen.getByText(/^Published on .*What you save shows on the page at once\.$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
});

test('no taster\'s name is promised to be off the page where the tasting is called after one, as a group\'s evening may be', async () => {
  await openCard(DRAFT, { name: 'Eva Lindqvist wine club 1', group: { id: 'g1', name: 'Eva Lindqvist wine club' } });
  type('What an evening');
  await press('Publish');
  const question = within(dialog());
  expect(question.getByRole('heading', { name: 'Eva Lindqvist wine club 1' })).toBeTruthy();
  expect(question.getByText(/No taster's name, score or note is on it, unless the tasting's name or the host's text has one\./)).toBeTruthy();
});

test('a no to that question publishes nothing and keeps what was typed', async () => {
  await openCard(DRAFT);
  type('What an evening');
  await press('Publish');
  await press('common.cancel', within(dialog()));
  expect(dialog()).toBeNull();
  expect(sent).toEqual([]);
  expect(field().value).toBe('What an evening');
});

test('the preview shows what is typed, as text, beside the wines as the page has them', async () => {
  await openCard(DRAFT);
  const preview = () => within(screen.getByRole('region', { name: 'Preview' }));
  type('First <b>line</b>\nsecond line\n\nAnother part https://example.com');
  expect(preview().getByText(/^First/).textContent).toBe('First <b>line</b>\nsecond line');
  expect(preview().getByText('Another part https://example.com').tagName).toBe('P');
  expect(preview().getAllByRole('link').map((a) => a.textContent)).toEqual(['Brovia — Barolo Cannubi 2016']);
  // The host's own page keeps its one heading.
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Friday flight']);
  expect(screen.getByText(`${field().value.length} / 4,000`)).toBeTruthy();
});

test('Save sends the text and says so; there is nothing to save while the field is as the server has it', async () => {
  await openCard({ ...DRAFT, text: 'What an evening' });
  expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(true);
  type('What an evening it was ');
  await press('Save');
  // Whether the page was there as the host saw it goes along, and which text they typed it over: a draft is
  // never put on a page they have not heard of, nor over a text they have not read.
  expect(sent).toEqual([{ text: 'What an evening it was ', shown: { published: false, editedAt: null } }]);
  expect(await screen.findByRole('button', { name: 'Saved' })).toBeTruthy();
  // The field shows what the server made of it, and nothing waits on this phone.
  expect(field().value).toBe('What an evening it was');
  expect(countUnsent()).toBe(0);
});

test('Unpublish asks first; then the link is gone and the text is still there', async () => {
  await openCard(PUBLISHED);
  await press('Unpublish');
  expect(sent).toEqual([]);
  expect(dialog().textContent).toMatch(/The link stops working at once\. Your text stays here/);
  await press('Unpublish', within(dialog()));
  expect(sent).toEqual([{ published: false }]);
  expect(screen.queryByRole('link', { name: /tastings\/writeup/ })).toBeNull();
  expect(field().value).toBe('What an evening');
  expect(screen.getByRole('button', { name: 'Publish' }).disabled).toBe(false);
});

test('a page a moderator took down says so, and is published again once the text is another one', async () => {
  await openCard({ ...DRAFT, text: 'A nasty word', takenDown: true });
  expect(screen.getByText(/^A moderator took this page down\. Change your text to publish it again/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Publish' }).disabled).toBe(true);
  type('A kind word');
  expect(screen.getByRole('button', { name: 'Publish' }).disabled).toBe(false);
  type('A nasty word');
  expect(screen.getByRole('button', { name: 'Publish' }).disabled).toBe(true);
});

describe('what is typed', () => {
  test('is there after a look at the results, a reload and a send that did not get through, and goes nowhere by itself', async () => {
    const { unmount } = await openCard(DRAFT);
    type('Half a sentence');
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    expect(field().value).toBe('Half a sentence');
    unmount();
    renderRoom();
    await openHostTab();
    expect(field().value).toBe('Half a sentence');
    expect(sent).toEqual([]);

    refuse = () => { throw new TypeError('Failed to fetch'); };
    await press('Save');
    expect(await screen.findByText(/could not be reached/)).toBeTruthy();
    expect(field().value).toBe('Half a sentence');
    expect(screen.queryByRole('button', { name: 'Saved' })).toBeNull();
    refuse = null;
    await press('Save');
    expect(sent.map((body) => body.text)).toEqual(['Half a sentence', 'Half a sentence']);
    expect(countUnsent()).toBe(0);
  });

  test('while a save is on its way stays in the field, and is still to be saved', async () => {
    await openCard(DRAFT);
    const slow = deferred();
    refuse = () => slow.promise;
    type('One');
    await press('Save');
    type('One, two');
    refuse = null;
    await act(async () => { view = closed({ ...DRAFT, text: 'One', editedAt: WRITTEN }, { version: 6 }); slow.resolve(answer({ tasting: view })); });
    expect(field().value).toBe('One, two');
    expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(false);
    // Typed over what was just saved, and not over what was there before.
    expect(readUnsent('u1', 'tasting1', 'writeup')).toEqual({ text: { text: 'One, two', over: WRITTEN } });
    await press('Save');
    expect(sent.at(-1)).toEqual({ text: 'One, two', shown: { published: false, editedAt: WRITTEN } });
    expect(countUnsent()).toBe(0);
  });

  test('is not kept for ever where the server took it and only the answer was lost', async () => {
    await openCard(DRAFT);
    type('What an evening');
    refuse = () => { view = closed({ ...DRAFT, text: 'What an evening', editedAt: WRITTEN }, { version: 6 }); throw new TypeError('Failed to fetch'); };
    await press('Save');
    expect(countUnsent()).toBe(1);
    refuse = null;
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); });
    expect(field().value).toBe('What an evening');
    expect(countUnsent()).toBe(0);
    // It is the stored text from here on: what is typed now is typed over it.
    type('What an evening!');
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull();
    await press('Save');
    expect(sent.at(-1)).toEqual({ text: 'What an evening!', shown: { published: false, editedAt: WRITTEN } });
  });

  test.each([
    ['ends with a line break', 'A lovely evening.\nThe Barolo won.\n', 'A lovely evening.\nThe Barolo won.'],
    ['has a letter on either side of a "<"', 'By score A<B', 'By score A < B'],
  ])('leaves no question where the server took it, the answer was lost, and the text %s', async (_, typed, stored) => {
    await openCard({ ...DRAFT, text: 'Before', editedAt: WRITTEN });
    type(typed);
    refuse = () => { view = closed({ ...DRAFT, text: stored, editedAt: LATER }, { version: 6 }); throw new TypeError('Failed to fetch'); };
    await press('Save');
    refuse = null;
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); });
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull();
    expect(countUnsent()).toBe(0);
    // Nothing is left to save, and what is typed now is typed over the text the server has.
    expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(true);
    type('Another text');
    await press('Save');
    expect(sent.at(-1)).toEqual({ text: 'Another text', shown: { published: false, editedAt: LATER } });
  });

  test('stays as it is typed where the server would keep it as it was, and is no text of its own that another one has to be chosen over', async () => {
    await openCard({ ...DRAFT, text: 'What an evening', editedAt: WRITTEN });
    // On the way to the next word.
    type('What an evening ');
    expect(field().value).toBe('What an evening ');
    expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(true);
    expect(countUnsent()).toBe(0);
    view = closed({ ...DRAFT, text: 'From the laptop', editedAt: LATER }, { version: 9 });
    await press('Publish');
    await waitFor(() => expect(field().value).toBe('From the laptop'));
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull();
  });

  test('on the way to the next word when a save is answered keeps the space before it', async () => {
    await openCard(DRAFT);
    const slow = deferred();
    refuse = () => slow.promise;
    type('One');
    await press('Save');
    type('One ');
    refuse = null;
    await act(async () => { view = closed({ ...DRAFT, text: 'One', editedAt: WRITTEN }, { version: 6 }); slow.resolve(answer({ tasting: view })); });
    expect(field().value).toBe('One ');
    type('One two');
    expect(readUnsent('u1', 'tasting1', 'writeup')).toEqual({ text: { text: 'One two', over: WRITTEN } });
  });

  test('leaves this device at sign-out, also when a page that is still open is typed in after it', async () => {
    await openCard(DRAFT);
    type('My words');
    expect(countUnsent()).toBe(1);
    await act(async () => { forgetAccountsUnsent(); announceSignOut(); });
    expect(field().value).toBe('');
    type('More words');
    expect(countUnsent()).toBe(0);
  });
});

describe('a card that is behind', () => {
  test('a question asks for the tasting as it opens, and closes where its page was published meanwhile', async () => {
    await openCard(DRAFT);
    const before = session.load.mock.calls.length;
    view = closed(PUBLISHED, { version: 9 });
    await press('Publish');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(session.load.mock.calls.length).toBe(before + 1);
    expect(sent).toEqual([]);
    expect(screen.getByRole('link', { name: /tastings\/writeup/ })).toBeTruthy();
  });

  test('nor does it become one about another text: written on another screen meanwhile, that is read first', async () => {
    await openCard({ ...DRAFT, text: 'From the phone' });
    view = closed({ ...DRAFT, text: 'From the laptop' }, { version: 9 });
    await press('Publish');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(field().value).toBe('From the laptop');
    expect(sent).toEqual([]);
  });

  test('a draft that would have landed on a published page is refused, and the card then shows the page there is', async () => {
    await openCard(DRAFT);
    type('Half a sentence');
    view = closed(PUBLISHED, { version: 9 });
    refuse = async () => answer({ error: 'The tasting changed while you were working. Look again, then try once more.', code: 'tasting_changed' }, 409);
    await press('Save');
    expect(await screen.findByText(/^The tasting changed while you were working/)).toBeTruthy();
    expect(await screen.findByRole('link', { name: /tastings\/writeup/ })).toBeTruthy();
    expect(field().value).toBe('Half a sentence');
  });
});

describe('a text that was written on another device since', () => {
  const button = (name) => screen.queryByRole('button', { name });
  const theirs = () => within(screen.getByRole('region', { name: /^Saved: / }));
  /** Half a sentence was typed here over an empty field; then the whole text was written and published elsewhere, and this page is opened again. */
  const comeBack = async (over = {}) => {
    const { unmount } = await openCard(DRAFT);
    type('Half a sentence');
    unmount();
    return openCard({ ...PUBLISHED, text: 'Three thousand characters', editedAt: LATER, ...over });
  };

  test('is shown beside what was typed here, and nothing is saved or published before the host chose', async () => {
    await comeBack();
    expect(theirs().getByText('Three thousand characters')).toBeTruthy();
    expect(screen.getByText(CHANGED)).toBeTruthy();
    expect(field().value).toBe('Half a sentence');
    type('Half a sentence more');
    expect(button('Save').disabled).toBe(true);
    // The page can still be taken down.
    expect(button('Unpublish')).toBeTruthy();

    await press('Keep mine');
    expect(screen.queryByRole('region', { name: /^Saved: / })).toBeNull();
    await press('Save');
    expect(sent).toEqual([{ text: 'Half a sentence more', shown: { published: true, editedAt: LATER } }]);
    expect(countUnsent()).toBe(0);
  });

  test('takes the place of what was typed where the host takes it', async () => {
    await comeBack({ published: false, token: null, publishedAt: null });
    expect(button('Publish').disabled).toBe(true);
    await press('Use this');
    expect(field().value).toBe('Three thousand characters');
    expect(button('Save').disabled).toBe(true);
    expect(button('Publish').disabled).toBe(false);
    expect(countUnsent()).toBe(0);
    expect(sent).toEqual([]);
  });

  test('is not lost to a page that has been open since before it: the save is refused, and the text is there to read', async () => {
    await openCard({ ...PUBLISHED, text: 'With a tpyo', editedAt: WRITTEN });
    view = closed({ ...PUBLISHED, text: 'Three thousand characters', editedAt: LATER }, { version: 9 });
    type('With a typo');
    await press('Save');
    expect(sent).toEqual([{ text: 'With a typo', shown: { published: true, editedAt: WRITTEN } }]);
    expect(await screen.findByRole('region', { name: /^Saved: / })).toBeTruthy();
    expect(theirs().getByText('Three thousand characters')).toBeTruthy();
    expect(field().value).toBe('With a typo');
    expect(view.writeup.text).toBe('Three thousand characters');
  });

  test('is there when the host opens their tab, which a closed tasting is not asked about otherwise', async () => {
    await openCard({ ...DRAFT, text: 'From the phone', editedAt: WRITTEN });
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    view = closed({ ...DRAFT, text: 'From the laptop', editedAt: LATER }, { version: 9 });
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); });
    expect(field().value).toBe('From the laptop');
  });

  test('closes the question about publishing what was typed here', async () => {
    await openCard({ ...DRAFT, text: 'Before', editedAt: WRITTEN });
    type('What I typed');
    view = closed({ ...DRAFT, text: 'From the laptop', editedAt: LATER }, { version: 9 });
    await press('Publish');
    await waitFor(() => expect(dialog()).toBeNull());
    expect(theirs().getByText('From the laptop')).toBeTruthy();
    expect(field().value).toBe('What I typed');
    expect(sent).toEqual([]);
  });
});

describe('who was there', () => {
  const asTaster = (writeup, me = {}) => closed(writeup, {
    me: { tasterId: 't-me', role: 'taster', state: 'joined', guest: false, name: 'Me', scale: '100', holdsKey: false, ...me }, can: { leave: true, writeup: false, publish: false },
  });

  test.each([['a member', {}], ['a guest', { guest: true }]])('%s finds the published page in the results: what it is, its link in a tab of its own, and a way to copy it', async (who, me) => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...window.navigator, clipboard: { writeText }, share: vi.fn() });
    view = asTaster({ published: true, token: LINK, publishedAt: PUBLISHED.publishedAt, text: 'What an evening' }, me);
    session = { ...session, guest: Boolean(me.guest) };
    renderRoom();
    const link = await screen.findByRole('link', { name: `${window.location.origin}/tastings/writeup/${LINK}` });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByText(/^A page for people who were not there/)).toBeTruthy();
    await press('Copy link');
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/tastings/writeup/${LINK}`);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    // To write or publish it is the host's.
    expect(screen.queryByRole('button', { name: /Publish|Unpublish|Save$/ })).toBeNull();
  });

  test('nothing is said of one that is not published, and the host finds it on their own tab', async () => {
    view = asTaster(null);
    const { unmount } = renderRoom();
    await screen.findByText('Leave this tasting');
    expect(screen.queryByText('Write-up')).toBeNull();
    unmount();
    view = closed(PUBLISHED);
    renderRoom();
    await screen.findByRole('tab', { name: 'Host' });
    expect(screen.queryByText('Write-up')).toBeNull();
  });
});
