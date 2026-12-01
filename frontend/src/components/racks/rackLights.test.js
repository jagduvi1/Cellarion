import { renderHook, waitFor } from '@testing-library/react';

// Which racks the Racks page offers "Set up lights" for, and the person's
// controllers placed in the cellar. The rack rule mirrors the server's
// (backend utils/rackLightRows.js), which has the last word.

let lightsOn = true;
vi.mock('../../utils/featureFlags', () => ({ useFeature: (key) => key === 'cellarLights' && lightsOn }));
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { rackTakesLights, useLightControllersHere } = await import('./rackLights');

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('rackTakesLights', () => {
  test.each([
    ['a grid', { type: 'grid', rows: 4, cols: 8 }, true],
    ['a rack saved before type existed', { rows: 4, cols: 8 }, true],
    ['a shelf of single bottles', { type: 'shelf', typeConfig: {} }, true],
    ['a shelf with a back row', { type: 'shelf', typeConfig: { backCols: 3, bottlesPerCell: 1 } }, true],
    ['a shelf with two bottles to a cell', { type: 'shelf', typeConfig: { bottlesPerCell: 2 } }, false],
    ['a modular grid', { type: 'grid', isModular: true }, false],
    ['a wall', { type: 'wall' }, false],
    ['a hex rack', { type: 'hex' }, false],
    ['a cabinet', { type: 'cabinet' }, false],
    ['no rack', null, false],
  ])('%s → %s', (_, rack, expected) => {
    expect(rackTakesLights(rack)).toBe(expected);
  });
});

describe('useLightControllersHere', () => {
  beforeEach(() => { lightsOn = true; });

  test('the person\'s controllers placed in this cellar, none from elsewhere', async () => {
    const apiFetch = vi.fn(async () => answer(200, { controllers: [
      { id: 'lc1', cellar: { id: 'c1' } }, { id: 'lc2', cellar: { id: 'c2' } }, { id: 'lc3', cellar: null },
    ] }));
    auth = { apiFetch };
    const { result } = renderHook(() => useLightControllersHere('c1'));
    await waitFor(() => expect(result.current.map((c) => c.id)).toEqual(['lc1']));
    expect(apiFetch).toHaveBeenCalledWith('/api/lights/controllers');
  });

  test('without the early-access flag nothing is asked and the list is empty', () => {
    lightsOn = false;
    const apiFetch = vi.fn();
    auth = { apiFetch };
    const { result } = renderHook(() => useLightControllersHere('c1'));
    expect(result.current).toEqual([]);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test('a list that cannot be read leaves it empty', async () => {
    const apiFetch = vi.fn(async () => answer(503, { error: 'Starting up' }));
    auth = { apiFetch };
    const { result } = renderHook(() => useLightControllersHere('c1'));
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(result.current).toEqual([]);
  });
});
