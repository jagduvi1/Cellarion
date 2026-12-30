import { wineRequestState } from './wineRequestState';

describe('wineRequestState', () => {
  test('a bottle whose request waits, or whose state is not known, is pending', () => {
    expect(wineRequestState({ pendingWineRequest: { wineName: 'X', status: 'pending' } })).toBe('pending');
    expect(wineRequestState({ pendingWineRequest: { wineName: 'X' } })).toBe('pending');
    expect(wineRequestState({ pendingWineRequest: 'r1' })).toBe('pending');
  });

  test('a declined request is not one that waits', () => {
    expect(wineRequestState({ pendingWineRequest: { wineName: 'X', status: 'rejected' } })).toBe('declined');
  });

  test('a bottle with its wine, without a request, or none at all has no state', () => {
    expect(wineRequestState({ wineDefinition: { _id: 'w1' }, pendingWineRequest: { status: 'rejected' } })).toBeNull();
    expect(wineRequestState({ wineDefinition: null, pendingWineRequest: null })).toBeNull();
    expect(wineRequestState(null)).toBeNull();
  });
});
