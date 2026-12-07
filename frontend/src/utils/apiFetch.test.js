import { createApiFetch, API_TIMEOUT_MS, UPLOAD_TIMEOUT_MS } from './apiFetch';

const okRes = { status: 200, ok: true, body: 'fine' };
const unauthorizedRes = { status: 401, ok: false };

describe('createApiFetch', () => {
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('injects Authorization header when a token is present', async () => {
    fetchMock.mockResolvedValue(okRes);
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

    await apiFetch('/api/cellars', { method: 'GET' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/cellars');
    expect(options.method).toBe('GET');
    expect(options.headers['Authorization']).toBe('Bearer tok-123');
  });

  test('sends no Authorization header when there is no token', async () => {
    fetchMock.mockResolvedValue(okRes);
    const apiFetch = createApiFetch(() => null, vi.fn(), vi.fn());

    await apiFetch('/api/wines');

    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers).not.toHaveProperty('Authorization');
  });

  test('preserves caller-supplied headers alongside the auth header', async () => {
    fetchMock.mockResolvedValue(okRes);
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

    await apiFetch('/api/bottles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });

    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-123',
    });
    expect(options.body).toBe('{}');
  });

  test("always sets credentials: 'include' so the refresh cookie is sent", async () => {
    fetchMock.mockResolvedValue(okRes);
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

    await apiFetch('/api/cellars');

    const [, options] = fetchMock.mock.calls[0];
    expect(options.credentials).toBe('include');
  });

  test('returns a successful response untouched without refreshing', async () => {
    fetchMock.mockResolvedValue(okRes);
    const onRefresh = vi.fn();
    const onLogout = vi.fn();
    const apiFetch = createApiFetch(() => 'tok-123', onRefresh, onLogout);

    const res = await apiFetch('/api/cellars');

    expect(res).toBe(okRes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
  });

  test('on 401, refreshes and retries exactly once with the new token', async () => {
    fetchMock
      .mockResolvedValueOnce(unauthorizedRes)
      .mockResolvedValueOnce(okRes);
    const onRefresh = vi.fn().mockResolvedValue('new-token');
    const onLogout = vi.fn();
    const apiFetch = createApiFetch(() => 'stale-token', onRefresh, onLogout);

    const res = await apiFetch('/api/cellars', { method: 'GET' });

    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [retryUrl, retryOptions] = fetchMock.mock.calls[1];
    expect(retryUrl).toBe('/api/cellars');
    expect(retryOptions.headers['Authorization']).toBe('Bearer new-token');
    expect(retryOptions.credentials).toBe('include');
    expect(res).toBe(okRes);
    expect(onLogout).not.toHaveBeenCalled();
  });

  test('retries only once: a 401 on the retry is returned without another refresh', async () => {
    fetchMock.mockResolvedValue(unauthorizedRes);
    const onRefresh = vi.fn().mockResolvedValue('new-token');
    const onLogout = vi.fn();
    const apiFetch = createApiFetch(() => 'stale-token', onRefresh, onLogout);

    const res = await apiFetch('/api/cellars');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(res).toBe(unauthorizedRes);
    expect(onLogout).not.toHaveBeenCalled();
  });

  test('calls onLogout and returns the 401 when the refresh fails', async () => {
    fetchMock.mockResolvedValue(unauthorizedRes);
    const onRefresh = vi.fn().mockResolvedValue(null);
    const onLogout = vi.fn();
    const apiFetch = createApiFetch(() => 'stale-token', onRefresh, onLogout);

    const res = await apiFetch('/api/cellars');

    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no retry without a new token
    expect(res).toBe(unauthorizedRes);
  });

  test('non-401 error responses pass through without refresh or logout', async () => {
    const serverError = { status: 500, ok: false };
    fetchMock.mockResolvedValue(serverError);
    const onRefresh = vi.fn();
    const onLogout = vi.fn();
    const apiFetch = createApiFetch(() => 'tok-123', onRefresh, onLogout);

    const res = await apiFetch('/api/cellars');

    expect(res).toBe(serverError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
  });

  test("a caller's own abort signal still aborts the request", async () => {
    fetchMock.mockImplementation((url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')));
    }));
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());
    const caller = new AbortController();

    const p = apiFetch('/api/cellars', { signal: caller.signal });
    caller.abort();
    await expect(p).rejects.toThrow();
  });

  test('the header-wait timer aborts a request that never answers', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((url, init) => new Promise((resolve) => {
        init.signal.addEventListener('abort', () => resolve(okRes)); // settle, we assert the signal
      }));
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

      const p = apiFetch('/api/cellars');
      const signal = fetchMock.mock.calls[0][1].signal;
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(120000);
      expect(signal.aborted).toBe(true);
      await p;
    } finally {
      vi.useRealTimers();
    }
  });

  test('a response that arrives in time is not aborted while its body is still read', async () => {
    vi.useFakeTimers();
    try {
      let resolveFetch;
      fetchMock.mockImplementation(() => new Promise((r) => { resolveFetch = r; }));
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

      const p = apiFetch('/api/export');
      const signal = fetchMock.mock.calls[0][1].signal;
      resolveFetch(okRes); // headers arrived → timer must be cleared
      await p;
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000); // long after the 120 s cap
      expect(signal.aborted).toBe(false); // body download never cut off
    } finally {
      vi.useRealTimers();
    }
  });

  test('the 401 retry goes through the same header-timeout path', async () => {
    fetchMock
      .mockResolvedValueOnce(unauthorizedRes)
      .mockResolvedValueOnce(okRes);
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(async () => 'tok-456'), vi.fn());

    await apiFetch('/api/cellars');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers['Authorization']).toBe('Bearer tok-456');
    expect(fetchMock.mock.calls[1][1].signal).toBeTruthy(); // timed fetch, not raw
  });

  test('multipart uploads get the long timeout, JSON calls the default cap', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((url, init) => new Promise((resolve) => {
        init.signal.addEventListener('abort', () => resolve(okRes)); // settle, we assert the signal
      }));
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

      const up = apiFetch('/api/images', { method: 'POST', body: new FormData() });
      const upSignal = fetchMock.mock.calls[0][1].signal;
      await vi.advanceTimersByTimeAsync(120000); // past the JSON cap: upload must NOT abort
      expect(upSignal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(300000); // past the upload cap: now it aborts
      expect(upSignal.aborted).toBe(true);
      await up;

      const json = apiFetch('/api/cellars', { method: 'POST', body: JSON.stringify({}) });
      const jsonSignal = fetchMock.mock.calls[1][1].signal;
      await vi.advanceTimersByTimeAsync(120000);
      expect(jsonSignal.aborted).toBe(true);
      await json;
    } finally {
      vi.useRealTimers();
    }
  });

  test('the header-wait timeout rejects with TimeoutError, not a plain AbortError', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((url, init) => new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      }));
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());

      const p = apiFetch('/api/cellars');
      const assertion = expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(120000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  test("a caller's abort surfaces the caller's own reason", async () => {
    const reason = new Error('user navigated away');
    fetchMock.mockImplementation((url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    }));
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());
    const caller = new AbortController();

    const p = apiFetch('/api/cellars', { signal: caller.signal });
    const assertion = expect(p).rejects.toBe(reason);
    caller.abort(reason);
    await assertion;
  });

  test("a caller's abort after the headers arrived still cancels the body read, with the caller's reason", async () => {
    const reason = new DOMException('stop', 'AbortError');
    fetchMock.mockImplementation((url, init) => Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: () => new Promise((_, reject) => {
        if (init.signal.aborted) reject(init.signal.reason);
        else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
    }));
    const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn());
    const caller = new AbortController();

    const res = await apiFetch('/api/export', { signal: caller.signal });
    caller.abort(reason); // mid-download cancel
    await expect(res.text()).rejects.toBe(reason);
  });

  // The app always passes the offline hooks (AuthContext), so its calls take
  // other branches than the hook-less ones above.
  describe('with the offline hooks the app passes', () => {
    const appHooks = (over = {}) => ({
      offlineFallback: vi.fn(async () => null),
      offlineWriteKey: vi.fn(() => null), // a write that cannot be queued
      offlineWrite: vi.fn(async () => null),
      ...over,
    });
    const rejectOnAbort = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    test('a write that cannot be queued is ended by the header-wait cap', async () => {
      fetchMock.mockImplementation(rejectOnAbort);
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn(), appHooks());

      const p = apiFetch('/api/wines/scan-label', { method: 'POST', body: '{}' });
      const assertion = expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
      await assertion;
    });

    test("the offline queue's own send (__direct) is ended by the header-wait cap", async () => {
      fetchMock.mockImplementation(rejectOnAbort);
      const hooks = appHooks({ offlineWriteKey: vi.fn(() => 'key-1') });
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn(), hooks);

      const p = apiFetch('/api/bottles/b1/consume', { method: 'POST', body: '{}', __direct: true });
      const assertion = expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
      await assertion;
      expect(hooks.offlineWrite).not.toHaveBeenCalled(); // never queued a second time
    });

    test("a call's own timeoutMs replaces the default cap and is not handed to fetch", async () => {
      fetchMock.mockImplementation((url, init) => new Promise((resolve) => {
        init.signal.addEventListener('abort', () => resolve(okRes)); // settle, we assert the signal
      }));
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn(), appHooks());

      const p = apiFetch('/api/wines/scan-label', { method: 'POST', body: '{}', timeoutMs: UPLOAD_TIMEOUT_MS });
      const init = fetchMock.mock.calls[0][1];
      expect(init).not.toHaveProperty('timeoutMs');
      await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS); // past the default cap
      expect(init.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS - API_TIMEOUT_MS);
      expect(init.signal.aborted).toBe(true);
      await p;
    });

    test('a GET and a queueable write keep the offline path: no header-wait cap', async () => {
      fetchMock.mockResolvedValue(okRes);
      const hooks = appHooks({ offlineWriteKey: vi.fn(() => 'key-1') });
      const apiFetch = createApiFetch(() => 'tok-123', vi.fn(), vi.fn(), hooks);

      await apiFetch('/api/cellars');
      await apiFetch('/api/bottles/b1/consume', { method: 'POST', body: '{}' });

      expect(fetchMock.mock.calls[0][1].signal).toBeUndefined();
      expect(fetchMock.mock.calls[1][1].signal).toBeUndefined();
      expect(fetchMock.mock.calls[1][1].headers['Idempotency-Key']).toBe('key-1');
    });
  });
});
