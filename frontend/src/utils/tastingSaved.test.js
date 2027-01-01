import { englishT as t, tastingView } from '../components/tastings/__fixtures__/tasting';
import { drunkPromise, notesPromise } from './tastingSaved';

// What the two questions after the evening promise is what the server then does
// (backend services/tastingEntryOps, services/tastingFaulty.mongo.test.js): the
// scores or the ranks and the notes, a grid and flavours where there are any, a
// score on one's own bottle, and of a faulty bottle nothing but the note.

const NOTE_ALONE = 'For a faulty bottle only your note is saved.';
const glass = (letter, my, over = {}) => ({ ...tastingView().glasses[0], letter, my, ...over });
const scored = (over = {}) => ({ score: 92, scale: '100', note: '', ...over });
const ranked = (over = {}) => ({ score: null, scale: '100', rank: 1, note: '', ...over });
const evening = (glasses, over = {}) => tastingView({ status: 'revealed', glasses, ...over });

describe('"Save your notes to your cellar?"', () => {
  test('names the scores and the bottles they go onto, and nothing the person did not give', () => {
    const said = notesPromise(t, evening([glass('A', scored())], { gridFields: ['nose'], flavourMode: 'free' }));
    expect(said).toBe('Your scores and notes go into your journal as one entry, and your score onto your own bottles from this flight. Nothing is saved unless you say so.');
  });

  test('where the wines were ranked it names the ranks, and promises a score to no bottle', () => {
    const said = notesPromise(t, evening([glass('A', ranked())], { method: 'rank' }));
    expect(said).toMatch(/^Your ranks and notes go into your journal/);
    expect(said).not.toMatch(/score|bottle/);
  });

  test.each([
    ['a grid', { grid: { nose: 'tar' } }, 'Tasting grid'], ['flavours', { flavours: [{ name: 'tar' }] }, 'Flavours'],
    ['both', { grid: { nose: 'tar' }, flavours: [{ name: 'tar' }] }, 'Tasting grid, Flavours'],
  ])('it names %s that go along, in a tasting that is scored and in one that is ranked', (_, given, named) => {
    for (const [my, over] of [[scored(given), {}], [ranked(given), { method: 'rank' }]]) {
      expect(notesPromise(t, evening([glass('A', my)], over))).toContain(`Also saved with them: ${named}.`);
    }
  });

  test('of a faulty bottle it says that only the note is saved, and names no grid that was filled in for that one alone', () => {
    const corked = glass('B', scored({ grid: { nose: 'cork' }, flavours: [{ name: 'cork' }] }), { faulty: true });
    const said = notesPromise(t, evening([glass('A', scored()), corked], { gridFields: ['nose'], flavourMode: 'free' }));
    expect(said).toContain(NOTE_ALONE);
    expect(said).not.toMatch(/Tasting grid|Flavours/);
    // Nothing of theirs is lost where they entered nothing for it.
    expect(notesPromise(t, evening([glass('A', scored()), { ...corked, my: null }]))).not.toContain(NOTE_ALONE);
  });
});

describe('"Mark your bottles as drunk?"', () => {
  test('promises the score and the note where the wines were scored', () => {
    const own = [glass('A', scored())];
    expect(drunkPromise(t, evening(own), own)).toMatch(/with your score and note where you gave them/);
  });

  test('and the note alone where they were ranked, or where every bottle asked about was faulty', () => {
    const asked = [[[glass('A', ranked())], { method: 'rank' }], [[glass('A', scored(), { faulty: true })], {}]];
    for (const [own, over] of asked) {
      const said = drunkPromise(t, evening(own, over), own);
      expect(said).toMatch(/with your note where you gave one\. “Keep” leaves it in your cellar\.$/);
      expect(said).not.toMatch(/score/);
    }
  });

  test('with one faulty among several it says so of that one', () => {
    const own = [glass('A', scored()), glass('B', scored(), { faulty: true })];
    expect(drunkPromise(t, evening(own), own)).toBe(`“Drunk” moves a bottle to your history on the day of the tasting, with your score and note where you gave them. “Keep” leaves it in your cellar. ${NOTE_ALONE}`);
  });
});
