import { renderHook, act } from '@testing-library/react';
import { tastingView, answer, memoryStorage } from '../components/tastings/__fixtures__/tasting';

// The flavours of a glass among a taster's entries, local first like the rest:
// one field, sent whole, and only when it was touched. With it goes which words
// this screen has had for the glass, so that one it has not is not taken away.

const { default: useTastingEntries } = await import('./useTastingEntries');
const { readUnsent } = await import('../utils/tastingStore');

let saveEntry;
let onSaved;
const words = (...names) => names.map((name) => ({ name }));
const view = (my = {}, over = {}) => {
  const tasting = tastingView({ flavourMode: 'free', ...over });
  return { ...tasting, glasses: tasting.glasses.map((g) => (g.revealed ? g : { ...g, my: { score: null, scale: '100', note: '', flavours: [], ...my[g.letter] } })) };
};
const setup = (tasting = view()) => renderHook((props) => useTastingEntries({ session: { by: 'u1', guest: false, saveEntry }, tasting: props.tasting, onSaved }), { initialProps: { tasting } });
const kept = () => readUnsent('u1', 'tasting1', 't-me');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const sent = () => saveEntry.mock.calls.map(([, letter, fields]) => [letter, fields]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  onSaved = vi.fn();
  saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, note: '', scale: '100', ...fields, flavours: words(...(fields.flavours || [])) }, version: 6 }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the words are kept on the phone and sent as names, the whole list each time', async () => {
  const { result } = setup(view({ C: { flavours: words('tar') } }));
  expect([result.current.entryOf('C').flavours, result.current.stateOf('C'), result.current.stateOf('B')]).toEqual([words('tar'), 'saved', 'empty']);
  act(() => { result.current.edit('C', { flavours: words('tar', 'cherry') }); });
  expect(result.current.entryOf('C').flavours).toEqual(words('tar', 'cherry'));
  await tick(900);
  act(() => { result.current.edit('C', { flavours: [] }); });
  await tick(900);
  expect(sent()).toEqual([['C', { flavours: ['tar', 'cherry'], flavoursShown: ['tar', 'cherry'] }], ['C', { flavours: [], flavoursShown: ['tar'] }]]);
  expect(kept()).toEqual({});
});

test('a draft that only changes the flavours is not taken for sent', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const { result, rerender } = setup(view({ C: { score: 90 } }));
  act(() => { result.current.edit('C', { flavours: words('cherry') }); });
  await tick(900);
  expect(result.current.stateOf('C')).toBe('waiting');
  // The tasting comes again with the same score and note, and still no words.
  rerender({ tasting: view({ C: { score: 90 } }, { version: 6 }) });
  expect([kept().C.flavours, result.current.entryOf('C').flavours]).toEqual([words('cherry'), words('cherry')]);
  // Another order, or another spelling, is not them either.
  rerender({ tasting: view({ C: { score: 90, flavours: words('Cherry') } }, { version: 7 }) });
  expect(kept().C).toBeTruthy();
  // With them it has arrived after all.
  rerender({ tasting: view({ C: { score: 90, flavours: words('cherry') } }, { version: 8 }) });
  expect(kept()).toEqual({});
});

test('flavours never touched are not sent', async () => {
  const { result } = setup(view({ C: { flavours: words('tar') } }));
  act(() => { result.current.edit('C', { score: 91 }); });
  expect(result.current.entryOf('C')).toMatchObject({ score: 91, flavours: words('tar') });
  await tick(900);
  expect(sent()).toEqual([['C', { score: 91 }]]);
  // A tasting that does not name any has an empty list to show, and none to send.
  const plain = setup(tastingView());
  expect(plain.result.current.entryOf('C').flavours).toEqual([]);
});

test('words survive a reload offline', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const first = setup();
  act(() => { first.result.current.edit('C', { flavours: words('våt ull', 'tar') }); });
  await tick(900);
  first.unmount();
  await tick(0);
  const second = setup();
  expect(second.result.current.entryOf('C').flavours).toEqual(words('våt ull', 'tar'));
  saveEntry.mockReset();
  saveEntry.mockResolvedValue(answer({ entry: null, version: 6 }));
  await tick(0);
  expect(sent()).toEqual([['C', { flavours: ['våt ull', 'tar'], flavoursShown: ['våt ull', 'tar'] }]]);
});

test('a word that was given and taken back before it was sent is one this screen has had, and one that only the server has is not', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const { result, rerender } = setup(view({ C: { flavours: words('tar') } }));
  act(() => { result.current.edit('C', { flavours: words('tar', 'cherry') }); });
  await tick(900);
  // The tasting moved: an assistant has been told of oak. What was given here is shown, and it is not in that.
  rerender({ tasting: view({ C: { flavours: words('tar', 'oak') } }, { version: 7 }) });
  expect(result.current.entryOf('C')).toEqual(expect.objectContaining({ flavours: words('tar', 'cherry') }));
  expect(result.current.entryOf('C')).not.toHaveProperty('shown');
  act(() => { result.current.edit('C', { flavours: words('cherry') }); });
  act(() => { result.current.edit('C', { flavours: [] }); });
  saveEntry.mockClear();
  await tick(900);
  expect(sent()).toEqual([['C', { flavours: [], flavoursShown: ['tar', 'cherry'] }]]);
});

test('words given on two pages of one seat, neither sent, are all kept', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const [one, other] = [setup(), setup()];
  act(() => { one.result.current.edit('C', { flavours: words('tar') }); });
  act(() => { other.result.current.edit('C', { flavours: words('leather') }); });
  expect([other.result.current.entryOf('C').flavours, kept().C.flavours]).toEqual([words('tar', 'leather'), words('tar', 'leather')]);
  // The page has them both now, and takes one of them away.
  act(() => { other.result.current.edit('C', { flavours: words('leather') }); });
  expect(kept().C.flavours).toEqual(words('leather'));
});

test('what stands in a field and is no word is kept with the page for its glass, and goes with the seat', () => {
  const { result, rerender } = setup();
  act(() => { result.current.keepFlavourText('C', 'one two three four five'); });
  rerender({ tasting: view({}, { version: 7 }) });
  expect([result.current.flavourTextOf('C'), result.current.flavourTextOf('B'), kept(), saveEntry.mock.calls]).toEqual(['one two three four five', '', {}, []]);
  act(() => { result.current.discard(); });
  act(() => { result.current.keepFlavourText('B', 'typed on the way out'); });
  expect([result.current.flavourTextOf('C'), result.current.flavourTextOf('B')]).toEqual(['', '']);
});

test('words the reveal beat are named; ones that had arrived are not', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const revealing = (flavours) => {
    const tasting = view({ C: { flavours } }, { version: 8 });
    return { ...tasting, glasses: tasting.glasses.map((g) => (g.letter === 'C' ? { ...g, revealed: true } : g)) };
  };
  // The last: they had arrived, beside one an assistant had been told.
  for (const [stored, refused] of [[words('tar'), [{ letter: 'C', why: 'late' }]], [words('tar', 'cherry'), []], [words('oak', 'tar', 'cherry'), []]]) {
    const { result, rerender, unmount } = setup();
    act(() => { result.current.edit('C', { flavours: words('tar', 'cherry') }); });
    await tick(900);
    rerender({ tasting: revealing(stored) });
    expect([result.current.refused, kept()]).toEqual([refused, {}]);
    unmount();
  }
});
