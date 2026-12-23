import { listAddOns, registerAddOn, updateAddOn, replaceAddOnSecret, removeAddOn } from './addOns';

// The addresses and bodies of /api/add-ons, which only this module knows.
describe('api/addOns', () => {
  const apiFetch = vi.fn();
  beforeEach(() => apiFetch.mockClear());
  const sent = () => {
    const [url, opts] = apiFetch.mock.calls[0];
    expect(opts.headers).toEqual({ 'Content-Type': 'application/json' });
    return { url, method: opts.method, body: JSON.parse(opts.body) };
  };

  test('listAddOns GETs the list', () => {
    listAddOns(apiFetch);
    expect(apiFetch).toHaveBeenCalledWith('/api/add-ons');
  });

  test('registerAddOn POSTs the form as it is', () => {
    const body = { name: 'Label printer', rights: ['identity'], acceptRules: true, password: 'pw' };
    registerAddOn(apiFetch, body);
    expect(sent()).toEqual({ url: '/api/add-ons', method: 'POST', body });
  });

  test('updateAddOn PATCHes the add-on', () => {
    updateAddOn(apiFetch, 'a1', { name: 'Label printer', password: 'pw' });
    expect(sent()).toEqual({ url: '/api/add-ons/a1', method: 'PATCH', body: { name: 'Label printer', password: 'pw' } });
  });

  test('replaceAddOnSecret POSTs the password alone', () => {
    replaceAddOnSecret(apiFetch, 'a1', { password: 'pw' });
    expect(sent()).toEqual({ url: '/api/add-ons/a1/secret', method: 'POST', body: { password: 'pw' } });
  });

  test('removeAddOn DELETEs with the password in the body, never in the address', () => {
    removeAddOn(apiFetch, 'a1', { password: 'pw' });
    expect(sent()).toEqual({ url: '/api/add-ons/a1', method: 'DELETE', body: { password: 'pw' } });
  });
});
