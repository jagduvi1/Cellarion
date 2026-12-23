/**
 * AI provider layer — provider selection, config assertions, and the
 * OpenAI-compatible adapter (message translation, retries, streaming).
 *
 * The adapter must accept Anthropic-shaped params and return Anthropic-shaped
 * responses, because aiChat.js / labelScan.js are written against that shape.
 */

jest.mock('./aiCostLedger', () => ({ recordAiUsage: jest.fn() }));

const aiProvider = require('./aiProvider');
const { recordAiUsage } = require('./aiCostLedger');

const ENV_KEYS = [
  'AI_PROVIDER', 'ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_API_KEY',
  'AI_MODEL', 'AI_VISION_MODEL', 'OPENAI_TIMEOUT_MS', 'AI_REASONING_EFFORT',
];
const savedEnv = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  aiProvider._resetForTests();
  global.fetch = jest.fn();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  jest.restoreAllMocks();
});

function okJson(body) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => body,
  };
}

function errorRes(status, headers = {}) {
  return {
    ok: false,
    status,
    headers: new Headers(headers),
    text: async () => 'boom',
  };
}

/** Build a mock streaming response whose body async-iterates SSE chunks. */
function streamRes(sseLines) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: (async function* () {
      for (const line of sseLines) {
        yield Buffer.from(line);
      }
    })(),
  };
}

// ── Provider selection & configuration ──────────────────────────────────────

describe('provider selection', () => {
  test('defaults to anthropic', () => {
    expect(aiProvider.providerName()).toBe('anthropic');
  });

  test('assertConfigured throws 503 when ANTHROPIC_API_KEY is missing (anthropic mode)', () => {
    expect(() => aiProvider.assertConfigured()).toThrow(expect.objectContaining({ status: 503 }));
  });

  test('assertConfigured passes in anthropic mode with a key', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect(() => aiProvider.assertConfigured()).not.toThrow();
  });

  test('openai mode requires OPENAI_BASE_URL and AI_MODEL', () => {
    process.env.AI_PROVIDER = 'openai';
    expect(() => aiProvider.assertConfigured()).toThrow(/OPENAI_BASE_URL/);

    process.env.OPENAI_BASE_URL = 'http://localhost:11434/v1';
    expect(() => aiProvider.assertConfigured()).toThrow(/AI_MODEL/);

    process.env.AI_MODEL = 'llama3.1';
    expect(() => aiProvider.assertConfigured()).not.toThrow();
  });

  test('unknown provider throws 503', () => {
    process.env.AI_PROVIDER = 'bedrock';
    expect(() => aiProvider.assertConfigured()).toThrow(/Unknown AI_PROVIDER/);
  });

  test('isConfigured never throws', () => {
    expect(aiProvider.isConfigured()).toBe(false);
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect(aiProvider.isConfigured()).toBe(true);
  });

  test('effectiveModels is null in anthropic mode and env-derived in openai mode', () => {
    expect(aiProvider.effectiveModels()).toBeNull();
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_MODEL = 'llama3.1';
    expect(aiProvider.effectiveModels()).toEqual({ text: 'llama3.1', vision: 'llama3.1' });
    process.env.AI_VISION_MODEL = 'qwen2.5-vl';
    expect(aiProvider.effectiveModels()).toEqual({ text: 'llama3.1', vision: 'qwen2.5-vl' });
  });

  test('getChatClient returns a cached Anthropic client in anthropic mode', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const client = aiProvider.getChatClient();
    // The SDK client behind the spend-ledger wrapper — messages surface, cached
    expect(typeof client.messages.create).toBe('function');
    expect(typeof client.messages.stream).toBe('function');
    expect(aiProvider.getChatClient()).toBe(client);
    // Distinct retry budgets get distinct clients
    expect(aiProvider.getChatClient({ maxRetries: 4 })).not.toBe(client);
    // …and so do distinct ledger features
    expect(aiProvider.getChatClient({ feature: 'label_scan' })).not.toBe(client);
    expect(aiProvider.getChatClient({ feature: 'label_scan' })).toBe(aiProvider.getChatClient({ feature: 'label_scan' }));
  });
});

// ── Spend ledger wrapper ────────────────────────────────────────────────────

describe('spend ledger', () => {
  beforeEach(() => {
    recordAiUsage.mockClear();
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_BASE_URL = 'http://llm.local/v1';
    process.env.AI_MODEL = 'llama3.1';
  });

  test('a completed create is recorded under its feature and the requested model', async () => {
    global.fetch.mockResolvedValueOnce(okJson({
      model: 'llama3.1',
      choices: [{ message: { content: 'hi' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    }));
    await aiProvider.getChatClient({ feature: 'label_scan' }).messages.create({
      model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: 'x' }],
    });
    expect(recordAiUsage).toHaveBeenCalledWith({
      feature: 'label_scan', model: 'claude-sonnet-5', usage: { input_tokens: 12, output_tokens: 3 },
    });
  });

  test('an untagged call is recorded as "other"', async () => {
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'hi' } }] }));
    await aiProvider.getChatClient().messages.create({ max_tokens: 10, messages: [{ role: 'user', content: 'x' }] });
    expect(recordAiUsage.mock.calls[0][0].feature).toBe('other');
  });

  test('a failed call records nothing', async () => {
    global.fetch.mockResolvedValueOnce(errorRes(400));
    await expect(aiProvider.getChatClient({ feature: 'chat' }).messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'x' }],
    })).rejects.toThrow();
    expect(recordAiUsage).not.toHaveBeenCalled();
  });

  test('a stream is recorded when its final message arrives', async () => {
    global.fetch.mockResolvedValueOnce(streamRes([
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n',
    ]));
    const stream = aiProvider.getChatClient({ feature: 'chat' }).messages.stream({
      model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    await new Promise((resolve, reject) => {
      stream.on('finalMessage', resolve);
      stream.on('error', reject);
    });
    expect(recordAiUsage).toHaveBeenCalledWith({
      feature: 'chat', model: 'claude-sonnet-5', usage: { input_tokens: 7, output_tokens: 2 },
    });
  });
});

// ── Message translation ─────────────────────────────────────────────────────

describe('toOpenAiMessages', () => {
  test('maps system param and string content', () => {
    const { messages, hasImage } = aiProvider.toOpenAiMessages({
      system: 'be brief',
      messages: [{ role: 'user', content: 'hello' }],
    });
    expect(messages).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hello' },
    ]);
    expect(hasImage).toBe(false);
  });

  test('a cached system block is flattened to plain text, without the cache markers', () => {
    const { messages } = aiProvider.toOpenAiMessages({
      system: [
        { type: 'text', text: 'Rules part one.', cache_control: { type: 'ephemeral', ttl: '1h' } },
        { type: 'text', text: 'Rules part two.' },
      ],
      messages: [{ role: 'user', content: 'identify' }],
    });
    expect(messages).toEqual([
      { role: 'system', content: 'Rules part one.\n\nRules part two.' },
      { role: 'user', content: 'identify' },
    ]);
  });

  test('maps base64 image blocks to data-URL image_url parts', () => {
    const { messages, hasImage } = aiProvider.toOpenAiMessages({
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
          { type: 'text', text: 'read this label' },
        ],
      }],
    });
    expect(hasImage).toBe(true);
    expect(messages[0].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
      { type: 'text', text: 'read this label' },
    ]);
  });
});

// ── Non-streaming create ────────────────────────────────────────────────────

describe('openai create', () => {
  beforeEach(() => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_BASE_URL = 'http://llm.local/v1/'; // trailing slash on purpose
    process.env.AI_MODEL = 'llama3.1';
  });

  test('returns an Anthropic-shaped response and posts the right body', async () => {
    global.fetch.mockResolvedValueOnce(okJson({
      model: 'llama3.1',
      choices: [{ message: { content: '{"answer":42}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));

    const client = aiProvider.getChatClient();
    const res = await client.messages.create({
      model: 'claude-sonnet-5', // Claude name from aiConfig — must be ignored
      max_tokens: 600,
      thinking: { type: 'disabled' }, // Anthropic-only — must be dropped
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
    });

    expect(res.content).toEqual([{ type: 'text', text: '{"answer":42}' }]);
    expect(res.usage).toEqual({ input_tokens: 10, output_tokens: 5 });

    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe('http://llm.local/v1/chat/completions');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('llama3.1');
    expect(body.max_tokens).toBe(600);
    expect(body.max_completion_tokens).toBeUndefined();
    expect(body.thinking).toBeUndefined();
    expect(body.stream).toBeUndefined();
    expect(init.headers.Authorization).toBeUndefined(); // no key set
  });

  test.each([
    ['api.openai.com', 'text-model', 'read this'],
    ['eu.api.openai.com', 'text-model', 'read this'],
    ['api.openai.com', 'vision-model', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BB' } }]],
  ])('uses the completion token limit on %s for %s', async (host, model, content) => {
    process.env.OPENAI_BASE_URL = `https://${host}/v1/`;
    process.env.AI_MODEL = 'text-model';
    process.env.AI_VISION_MODEL = 'vision-model';
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'ok' } }] }));
    await aiProvider.getChatClient().messages.create({
      max_tokens: 600, messages: [{ role: 'user', content }],
    });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.model).toBe(model);
    expect(body.max_completion_tokens).toBe(600);
    expect(body.max_tokens).toBeUndefined();
  });

  test.each(['proxyapi.openai.com', 'api.openai.com.example.org'])('keeps max_tokens on %s', async host => {
    process.env.OPENAI_BASE_URL = `https://${host}/v1`;
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'ok' } }] }));
    await aiProvider.getChatClient().messages.create({
      max_tokens: 600, messages: [{ role: 'user', content: 'read this' }],
    });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.max_tokens).toBe(600);
    expect(body.max_completion_tokens).toBeUndefined();
  });

  test('sends Authorization header when OPENAI_API_KEY is set and picks the vision model for images', async () => {
    process.env.OPENAI_API_KEY = 'secret';
    process.env.AI_VISION_MODEL = 'qwen2.5-vl';
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'ok' } }] }));

    await aiProvider.getChatClient().messages.create({
      max_tokens: 100,
      messages: [{
        role: 'user',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BB' } }],
      }],
    });

    const [, init] = global.fetch.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer secret');
    expect(JSON.parse(init.body).model).toBe('qwen2.5-vl');
  });

  test('missing usage in the response degrades to zero tokens', async () => {
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'hi' } }] }));
    const res = await aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    expect(res.usage).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  test('reasoning_effort is sent when AI_REASONING_EFFORT is set and omitted when unset', async () => {
    global.fetch.mockResolvedValue(okJson({ choices: [{ message: { content: 'ok' } }] }));
    await aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).reasoning_effort).toBeUndefined();

    process.env.AI_REASONING_EFFORT = 'low';
    global.fetch.mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'ok' } }] }));
    await aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    expect(JSON.parse(global.fetch.mock.calls[1][1].body).reasoning_effort).toBe('low');
    delete process.env.AI_REASONING_EFFORT;
  });

  test('content returned as a part list (Mistral thinking/text) yields only the text', async () => {
    global.fetch.mockResolvedValueOnce(okJson({
      choices: [{
        message: {
          content: [
            { type: 'thinking', thinking: [{ type: 'text', text: 'hmm' }], closed: true },
            { type: 'text', text: '{"answer":42}' },
          ],
        },
      }],
    }));
    const res = await aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    expect(res.content).toEqual([{ type: 'text', text: '{"answer":42}' }]);
  });

  test('retries 429 honouring retry-after, then succeeds', async () => {
    global.fetch
      .mockResolvedValueOnce(errorRes(429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(okJson({ choices: [{ message: { content: 'after retry' } }] }));

    const res = await aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    expect(res.content[0].text).toBe('after retry');
    expect(global.fetch).toHaveBeenCalledTimes(2);
  }, 10000);

  test('non-retryable 400 throws with status and no retry', async () => {
    global.fetch.mockResolvedValueOnce(errorRes(400));
    await expect(aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    })).rejects.toMatchObject({ status: 400 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('429 with retries exhausted throws the provider error (labelScan maps it to rate_limit)', async () => {
    global.fetch.mockResolvedValue(errorRes(429, { 'retry-after': '1' }));
    await expect(aiProvider.getChatClient({ maxRetries: 1 }).messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    })).rejects.toMatchObject({ status: 429 });
    expect(global.fetch).toHaveBeenCalledTimes(2); // initial + 1 retry
  }, 10000);

  test('timeout abort surfaces as a 504-shaped error', async () => {
    const err = new Error('aborted');
    err.name = 'TimeoutError';
    global.fetch.mockRejectedValueOnce(err);
    await expect(aiProvider.getChatClient().messages.create({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    })).rejects.toMatchObject({ status: 504 });
  });
});

// ── Streaming ───────────────────────────────────────────────────────────────

describe('openai stream', () => {
  beforeEach(() => {
    process.env.AI_PROVIDER = 'openai';
    process.env.OPENAI_BASE_URL = 'http://llm.local/v1';
    process.env.AI_MODEL = 'llama3.1';
  });

  function collect(stream) {
    return new Promise((resolve, reject) => {
      const deltas = [];
      stream.on('text', (t) => deltas.push(t));
      stream.on('finalMessage', (msg) => resolve({ deltas, msg }));
      stream.on('error', reject);
    });
  }

  test('emits text deltas and a finalMessage with usage', async () => {
    global.fetch.mockResolvedValueOnce(streamRes([
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      // split across chunks mid-line to exercise buffering
      'data: {"choices":[{"delta":{"con',
      'tent":"lo"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n',
      'data: [DONE]\n\n',
    ]));

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    const { deltas, msg } = await collect(stream);

    expect(deltas).toEqual(['Hel', 'lo']);
    expect(msg.content[0].text).toBe('Hello');
    expect(msg.usage).toEqual({ input_tokens: 7, output_tokens: 3 });

    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  test('delta content as a part list (Mistral) is flattened to text only', async () => {
    global.fetch.mockResolvedValueOnce(streamRes([
      'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":"hmm"}]}}]}\n\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"Hel"},{"type":"text","text":"lo"}]}}]}\n\n',
      'data: [DONE]\n\n',
    ]));

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    const { deltas, msg } = await collect(stream);
    // one SSE frame carrying two text parts flattens to a single text delta
    expect(deltas).toEqual(['Hello']);
    expect(msg.content[0].text).toBe('Hello');
  });

  test('non-retryable non-ok response emits an error with status', async () => {
    // 400 is non-retryable; 429/5xx are transparently retried pre-first-token
    global.fetch.mockResolvedValueOnce(errorRes(400));
    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    await expect(collect(stream)).rejects.toMatchObject({ status: 400 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('retries a transient 429 before the first token, then streams normally', async () => {
    global.fetch
      .mockResolvedValueOnce(errorRes(429, { 'retry-after': '1' }))
      .mockResolvedValueOnce(streamRes([
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
        'data: [DONE]\n\n',
      ]));

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    const { deltas } = await collect(stream);
    expect(deltas).toEqual(['ok']);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  }, 10000);

  test('[DONE] ends the stream even when the server keeps the connection open', async () => {
    let releasedAfterDone = false;
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: (async function* () {
        yield Buffer.from('data: {"choices":[{"delta":{"content":"done-test"}}]}\n\n');
        yield Buffer.from('data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n');
        // keep-alive: the server never closes — [DONE] alone must finish it
        await new Promise(() => {});
        releasedAfterDone = true; // unreachable
      })(),
    });

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    const { deltas, msg } = await collect(stream);
    expect(deltas).toEqual(['done-test']);
    expect(msg.usage).toEqual({ input_tokens: 3, output_tokens: 1 });
    expect(releasedAfterDone).toBe(false);
  });

  test('an in-stream error frame emits error instead of a success-shaped finalMessage', async () => {
    global.fetch.mockResolvedValueOnce(streamRes([
      'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      'data: {"error":{"message":"engine crashed"}}\n\n',
    ]));

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    await expect(collect(stream)).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/engine crashed/),
    });
  });

  test('first-token watchdog errors when headers arrive but no data ever flows', async () => {
    process.env.OPENAI_TIMEOUT_MS = '100';
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: (async function* () {
        await new Promise(() => {}); // model "loading" forever, no chunks
        yield Buffer.from('');       // unreachable
      })(),
    });

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    await expect(collect(stream)).rejects.toMatchObject({
      status: 504,
      message: expect.stringMatching(/no data within/),
    });
  });

  test('flushes an unterminated final SSE line (usage frame without trailing newline)', async () => {
    global.fetch.mockResolvedValueOnce(streamRes([
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
      // stream ends mid-line: no trailing \n after the usage frame
      'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":2}}',
    ]));

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });
    const { deltas, msg } = await collect(stream);
    expect(deltas).toEqual(['Hi']);
    expect(msg.usage).toEqual({ input_tokens: 9, output_tokens: 2 });
  });

  test('abort() emits abort and suppresses finalMessage/error', async () => {
    let releaseBody;
    const gate = new Promise((r) => { releaseBody = r; });
    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: (async function* () {
        yield Buffer.from('data: {"choices":[{"delta":{"content":"a"}}]}\n\n');
        await gate; // hold the stream open until the test aborts
        yield Buffer.from('data: {"choices":[{"delta":{"content":"b"}}]}\n\n');
      })(),
    });

    const stream = aiProvider.getChatClient().messages.stream({
      max_tokens: 10, messages: [{ role: 'user', content: 'q' }],
    });

    const events = [];
    stream.on('text', (t) => events.push(['text', t]));
    stream.on('finalMessage', () => events.push(['finalMessage']));
    stream.on('error', () => events.push(['error']));
    const aborted = new Promise((r) => stream.on('abort', () => { events.push(['abort']); r(); }));

    // Wait for the first delta, then abort mid-stream
    await new Promise((r) => stream.once('text', r));
    stream.abort();
    releaseBody();
    await aborted;
    // Give the loop a tick to (not) emit anything further
    await new Promise((r) => setImmediate(r));

    expect(events).toContainEqual(['abort']);
    expect(events).not.toContainEqual(['finalMessage']);
    expect(events).not.toContainEqual(['error']);
  });
});
