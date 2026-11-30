import {
  listLightControllers,
  createLightController,
  updateLightController,
  deleteLightController,
  testLightController,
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
});
