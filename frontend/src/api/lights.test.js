import {
  listLightControllers,
  createLightController,
  updateLightController,
  deleteLightController,
  testLightController,
  getRackLightMap,
  saveRackLightMap,
  deleteRackLightMap,
  suggestRackLightRows,
  probeRackLights,
  getCellarLights,
  setLightScene,
} from './lights';

// The api/ modules are the single place URLs and payload shapes live — pages
// never write raw fetch calls. These tests pin the contract each function
// sends so a route rename can't silently drift from the backend.
describe('api/lights', () => {
  const apiFetch = vi.fn();
  beforeEach(() => apiFetch.mockClear());

  test('listLightControllers GETs the controllers', () => {
    listLightControllers(apiFetch);
    expect(apiFetch).toHaveBeenCalledWith('/api/lights/controllers');
  });

  test('createLightController POSTs name, cellar and password', () => {
    createLightController(apiFetch, { name: 'Cellar rack', cellarId: 'c1', password: 'pw' });
    const [url, opts] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/lights/controllers');
    expect(opts.method).toBe('POST');
    expect(opts.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(opts.body)).toEqual({ name: 'Cellar rack', cellarId: 'c1', password: 'pw' });
  });

  test('createLightController leaves out a cellar that was not chosen', () => {
    createLightController(apiFetch, { name: 'Cellar rack', cellarId: '', password: 'pw' });
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({ name: 'Cellar rack', password: 'pw' });
  });

  test('updateLightController PUTs to the controller id; a null cellar is sent as null', () => {
    updateLightController(apiFetch, 'lc1', { name: 'Hall rack', cellarId: null });
    const [url, opts] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/lights/controllers/lc1');
    expect(opts.method).toBe('PUT');
    expect(JSON.parse(opts.body)).toEqual({ name: 'Hall rack', cellarId: null });
  });

  test('deleteLightController DELETEs the controller id', () => {
    deleteLightController(apiFetch, 'lc1');
    expect(apiFetch).toHaveBeenCalledWith('/api/lights/controllers/lc1', { method: 'DELETE' });
  });

  test('testLightController POSTs to the controller\'s test, with no body', () => {
    testLightController(apiFetch, 'lc1');
    expect(apiFetch).toHaveBeenCalledWith('/api/lights/controllers/lc1/test', { method: 'POST' });
  });

  describe('a rack\'s light map', () => {
    const draft = { controllerId: 'lc1', output: 0, rows: [{ row: 1, ledFirst: 125, ledLast: 143 }], ledsPerPlace: 1, nudges: [{ place: 3, by: -1 }] };
    const sent = (n = 0) => {
      const [url, opts = {}] = apiFetch.mock.calls[n];
      return { url, method: opts.method || 'GET', headers: opts.headers, body: opts.body === undefined ? undefined : JSON.parse(opts.body) };
    };

    test('getRackLightMap GETs the rack\'s map', () => {
      getRackLightMap(apiFetch, 'r1');
      expect(apiFetch).toHaveBeenCalledWith('/api/racks/r1/light-map');
    });

    test('saveRackLightMap PUTs the draft as it is', () => {
      saveRackLightMap(apiFetch, 'r1', draft);
      expect(sent()).toEqual({ url: '/api/racks/r1/light-map', method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: draft });
    });

    test('deleteRackLightMap DELETEs it', () => {
      deleteRackLightMap(apiFetch, 'r1');
      expect(apiFetch).toHaveBeenCalledWith('/api/racks/r1/light-map', { method: 'DELETE' });
    });

    test('suggestRackLightRows POSTs the controller, the strip and the marked rows', () => {
      suggestRackLightRows(apiFetch, 'r1', { controllerId: 'lc1', output: 0, marked: draft.rows, extra: 'dropped' });
      expect(sent()).toEqual({
        url: '/api/racks/r1/light-map/suggest', method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: { controllerId: 'lc1', output: 0, marked: draft.rows },
      });
    });

    test('probeRackLights POSTs one LED or one place of a draft', () => {
      probeRackLights(apiFetch, 'r1', { controllerId: 'lc1', output: 0, led: 42 });
      probeRackLights(apiFetch, 'r1', { draft, place: 8 });
      expect(sent(0)).toMatchObject({ url: '/api/racks/r1/light-map/probe', method: 'POST', body: { controllerId: 'lc1', output: 0, led: 42 } });
      expect(sent(1).body).toEqual({ draft, place: 8 });
    });
  });

  test('getCellarLights GETs what the lights of a cellar can do', () => {
    getCellarLights(apiFetch, 'c1');
    expect(apiFetch).toHaveBeenCalledWith('/api/cellars/c1/lights');
  });

  test('setLightScene POSTs the scene as it is', () => {
    setLightScene(apiFetch, 'c1', { scene: 'lens', lens: 'type', bottles: ['b1', 'b2'] });
    const [url, opts] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/cellars/c1/lights/scene');
    expect(opts.method).toBe('POST');
    expect(opts.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(opts.body)).toEqual({ scene: 'lens', lens: 'type', bottles: ['b1', 'b2'] });
    expect(opts.keepalive).toBeUndefined();
  });

  test('setLightScene can outlive the page, for the off sent when it closes', () => {
    setLightScene(apiFetch, 'c1', { scene: 'off', layer: 'base' }, { keepalive: true });
    expect(apiFetch.mock.calls[0][1].keepalive).toBe(true);
  });
});
