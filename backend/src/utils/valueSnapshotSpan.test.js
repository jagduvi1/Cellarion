/**
 * Which two dates of the weekly value snapshots a change is measured between
 * (utils/valueSnapshotSpan): a snapshot stored in the member's currency and
 * one converted from USD differ with no bottle changing.
 */
const { storedIn, sameKindSpan } = require('./valueSnapshotSpan');

describe('storedIn', () => {
  test('a snapshot holds the currency when its paid figure is stored in it, zero included', () => {
    expect(storedIn({ paidIn: { USD: 50, NOK: 450 } }, 'NOK')).toBe(true);
    expect(storedIn({ paidIn: { USD: 0, NOK: 0 } }, 'NOK')).toBe(true);
  });

  test('a USD-only snapshot, or one without that currency, does not', () => {
    expect(storedIn({ totalValue: 50 }, 'NOK')).toBe(false);
    expect(storedIn({ paidIn: { USD: 50 } }, 'PLN')).toBe(false);
  });
});

describe('sameKindSpan', () => {
  test('when the newest date is stored in the currency, the span starts at the oldest date that is', () => {
    expect(sameKindSpan([false, false, true, true])).toEqual({ from: 2, to: 3 });
    expect(sameKindSpan([true, true, true])).toEqual({ from: 0, to: 2 });
  });

  test('one such date after older ones has nothing to compare with yet', () => {
    expect(sameKindSpan([false, false, true])).toEqual({ from: 2, to: 2 });
  });

  test('when the newest date is not stored in the currency, the span is the whole series', () => {
    expect(sameKindSpan([false, false, false])).toEqual({ from: 0, to: 2 });
  });

  test('no dates: nothing to compare', () => {
    expect(sameKindSpan([])).toEqual({ from: 0, to: 0 });
  });
});
