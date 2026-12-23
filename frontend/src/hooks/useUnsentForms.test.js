import { renderHook, act } from '@testing-library/react';
import { deferred, memoryStorage } from '../components/tastings/__fixtures__/tasting';
import { useUnsentForms } from './useUnsentForms';
import { readUnsent } from '../utils/tastingStore';

// What a form saved is on the phone until the server has answered, for the
// person who saved it, whatever other page is open on the same tasting. How it
// looks on the page: components/tastings/TastingRoom.offline.test.js.

const open = (by = 'u1') => renderHook(() => useUnsentForms(by, 't1'));
const onPhone = (by = 'u1') => readUnsent(by, 't1', 'forms');
const noAnswer = async () => false;
const put = async (page, value, send) => { await act(async () => { page.result.current.put('setting.name', value, send); }); };

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

test('a value another page on this seat has changed or sent since is not sent from here as it was', async () => {
  const one = open();
  await put(one, 'Barolo', noAnswer);
  const [two, three] = [open(), open()];
  expect(two.result.current.of('setting.name')).toEqual({ value: 'Barolo', waiting: true });
  await put(one, 'Barolo night', noAnswer);

  const send = vi.fn(async () => ({}));
  await act(async () => { two.result.current.takeUp('setting.name', send); });
  expect(send.mock.calls).toEqual([['Barolo night', true]]);
  expect(onPhone()).toEqual({});
  await act(async () => { three.result.current.takeUp('setting.name', send); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(three.result.current.of('setting.name')).toBeNull();
});

test('an answer to an older value leaves the newer one another page keeps on the phone', async () => {
  const onItsWay = deferred();
  const left = open();
  await put(left, 'Barolo', () => onItsWay.promise);
  left.unmount();
  await put(open(), 'Barolo night', noAnswer);
  await act(async () => { onItsWay.resolve({}); });
  expect(onPhone()).toEqual({ 'setting.name': 'Barolo night' });
});

test('one account does not see another\'s, and without anybody\'s name nothing is written', async () => {
  await put(open(), 'Barolo', noAnswer);
  expect(open('u2').result.current.of('setting.name')).toBeNull();
  localStorage.clear();
  const own = open(null);
  await put(own, 'Chablis', noAnswer);
  expect(own.result.current.of('setting.name')).toEqual({ value: 'Chablis', waiting: true });
  expect(localStorage.size).toBe(0);
});

test('once discarded it keeps nothing more', async () => {
  const page = open();
  await put(page, 'Barolo', noAnswer);
  await act(async () => { page.result.current.discard(); });
  await put(page, 'Barolo night', noAnswer);
  expect([onPhone(), page.result.current.of('setting.name')]).toEqual([{}, null]);
});

test('the one form that is left out of it goes on, until that one is discarded too', async () => {
  const page = open();
  const discard = async (...args) => { await act(async () => { page.result.current.discard(...args); }); };
  const total = async (value) => { await act(async () => { page.result.current.put('cost', { total: value }, noAnswer); }); };
  await put(page, 'Barolo', noAnswer);
  await total(1000);
  await discard({ except: 'cost' });
  expect(onPhone()).toEqual({ cost: { total: 1000 } });
  await put(page, 'Barolo night', noAnswer);
  await total(2000);
  expect(onPhone()).toEqual({ cost: { total: 2000 } });
  await discard();
  await discard({ except: 'cost' });
  await total(3000);
  expect([onPhone(), page.result.current.of('cost')]).toEqual([{}, null]);
});
