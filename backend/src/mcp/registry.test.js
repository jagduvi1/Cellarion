const z = require('zod');
const { registerTool, toolsForScopes, describedNow, scopeSatisfies, allTools } = require('./registry');
require('./tools'); // register the real tools (get_source_info, …)

describe('MCP registry — scope gating (the security-relevant logic)', () => {
  test('public tools are reachable by any authenticated token', () => {
    expect(scopeSatisfies([], 'public')).toBe(true);
    expect(scopeSatisfies(undefined, 'public')).toBe(true);
    expect(scopeSatisfies(['read'], 'public')).toBe(true);
  });

  test('non-public tools require the token to carry that exact scope', () => {
    expect(scopeSatisfies(['read'], 'read')).toBe(true);
    expect(scopeSatisfies(['read'], 'write')).toBe(false);
    expect(scopeSatisfies([], 'read')).toBe(false);
    expect(scopeSatisfies(undefined, 'read')).toBe(false);
  });

  test('get_source_info (public) is visible even to a zero-scope token', () => {
    expect(toolsForScopes([]).map((t) => t.name)).toContain('get_source_info');
    expect(toolsForScopes(['read']).map((t) => t.name)).toContain('get_source_info');
  });

  test('a write-scoped tool is invisible to a read-only token, visible to write', () => {
    registerTool({ name: 'unit_test_write_tool', title: 't', description: 'd', scope: 'write', handler: async () => ({ content: [] }) });
    expect(toolsForScopes(['read']).map((t) => t.name)).not.toContain('unit_test_write_tool');
    expect(toolsForScopes(['write']).map((t) => t.name)).toContain('unit_test_write_tool');
  });

  test('registerTool rejects missing fields and duplicate names', () => {
    expect(() => registerTool({ name: 'no_handler', scope: 'read' })).toThrow();
    expect(() => registerTool({ name: 'no_scope', handler: async () => ({}) })).toThrow(/scope/i);
    expect(() => registerTool({ name: 'get_source_info', scope: 'public', handler: async () => ({}) })).toThrow(/duplicate/i);
  });

  test('a role gate that is named but undefined, empty or not a string list is refused, never read as "no role needed"', () => {
    const def = (requireRole) => ({ name: 'unit_test_gated_tool', scope: 'write', requireRole, handler: async () => ({}) });
    for (const bad of [undefined, null, [], 'somm', [null]]) {
      expect(() => registerTool(def(bad))).toThrow(/requireRole/);
    }
    expect(allTools().some((t) => t.name === 'unit_test_gated_tool')).toBe(false);

    const roles = Object.freeze(['somm', 'admin']);
    registerTool(def(roles));
    expect(toolsForScopes(['write'], ['user']).map((t) => t.name)).not.toContain('unit_test_gated_tool');
    expect(toolsForScopes(['write'], ['admin']).map((t) => t.name)).toContain('unit_test_gated_tool');
  });

  test('a feature flag that is named but is not one the code knows is refused, never read as "no flag"', () => {
    const featureFlags = require('../config/featureFlags');
    const def = (feature) => ({ name: 'unit_test_flagged_tool', scope: 'read', feature, handler: async () => ({}) });
    for (const bad of [undefined, null, '', 'tasting', 'no_such_flag']) {
      expect(() => registerTool(def(bad))).toThrow(/feature/);
    }
    expect(allTools().some((t) => t.name === 'unit_test_flagged_tool')).toBe(false);

    // A flag the code knows hides the tool while it is off and shows it from beta on.
    const before = featureFlags.get('tastings').state;
    registerTool(def('tastings'));
    try {
      featureFlags.set({});
      expect(toolsForScopes(['read']).map((t) => t.name)).not.toContain('unit_test_flagged_tool');
      featureFlags.set({ tastings: { state: 'beta' } });
      expect(toolsForScopes(['read']).map((t) => t.name)).toContain('unit_test_flagged_tool');
    } finally {
      featureFlags.set(before === 'off' ? {} : { tastings: { state: before } });
    }
  });

  test('what a tool says about a flagged feature is told only while that is on', () => {
    const featureFlags = require('../config/featureFlags');
    const def = (featureText) => ({ name: 'unit_test_feature_text', description: 'Always.', scope: 'read', featureText, handler: async () => ({}) });
    expect(() => registerTool(def({ tasting: 'No such flag.' }))).toThrow(/featureText/);
    registerTool(def({ tastings: 'With tastings.' }));
    const told = () => describedNow(allTools().find((t) => t.name === 'unit_test_feature_text'));
    const before = featureFlags.get('tastings').state;
    try {
      featureFlags.set({});
      expect(told()).toBe('Always.');
      featureFlags.set({ tastings: { state: 'beta' } });
      expect(told()).toBe('Always. With tastings.');
    } finally {
      featureFlags.set(before === 'off' ? {} : { tastings: { state: before } });
    }
  });

  test('with every flag off no listed tool tells of tastings or add-ons', () => {
    const featureFlags = require('../config/featureFlags');
    const before = featureFlags.get('tastings').state;
    try {
      featureFlags.set({});
      const listed = toolsForScopes(['read', 'consume', 'write'], ['somm', 'admin'])
        // capture_tasting_note is a member's own note on a wine they tasted, not the feature.
        .filter((t) => !t.name.startsWith('unit_test') && t.name !== 'capture_tasting_note');
      expect(listed.length).toBeGreaterThan(100);
      // The schema goes out as well: a list of values there would name them just the same.
      const outward = (t) => `${describedNow(t)} ${JSON.stringify(z.toJSONSchema(z.object(t.inputSchema)))}`;
      const telling = listed.filter((t) => /\b(?:a|the|this) tasting\b(?! (?:note|journal|profile))|\btastings\b|\badd-?ons?\b/i.test(outward(t)));
      expect(telling.map((t) => t.name)).toEqual([]);
    } finally {
      featureFlags.set(before === 'off' ? {} : { tastings: { state: before } });
    }
  });

  test('a tool of a flagged feature refuses to run while its flag is off, also on a session that listed it earlier', async () => {
    const featureFlags = require('../config/featureFlags');
    const ran = jest.fn(async () => ({ content: [{ type: 'text', text: '{"summary":"ran"}' }] }));
    const before = featureFlags.get('tastings').state;
    registerTool({ name: 'unit_test_flagged_run', scope: 'read', feature: 'tastings', handler: ran });
    const ctx = { user: { id: 'u1' }, scopes: ['read'] };
    try {
      featureFlags.set({ tastings: { state: 'beta' } });
      // The list a session was given at initialize, and keeps.
      const listed = toolsForScopes(['read']).find((t) => t.name === 'unit_test_flagged_run');
      await listed.handler({ a: 1 }, ctx);
      expect(ran).toHaveBeenCalledWith({ a: 1 }, ctx);

      featureFlags.set({});
      const refused = await listed.handler({ a: 1 }, ctx);
      expect(refused.isError).toBe(true);
      const { error } = JSON.parse(refused.content[0].text);
      expect(error.code).toBe('unavailable');
      expect(error.message).toMatch(/Tastings.*switched off on this server/);
      expect(ran).toHaveBeenCalledTimes(1);

      // Switched on again, the same session's tool runs again.
      featureFlags.set({ tastings: { state: 'everyone' } });
      await listed.handler({}, ctx);
      expect(ran).toHaveBeenCalledTimes(2);
    } finally {
      featureFlags.set(before === 'off' ? {} : { tastings: { state: before } });
    }
  });

  test('what is open to the caller decides, where the server says so: the tools of a feature and the words about it', () => {
    registerTool({ name: 'unit_test_for_one', description: 'Always.', scope: 'read', feature: 'tastings', featureText: { addOns: 'With add-ons.' }, handler: async () => ({}) });
    const toldTo = (...isOpen) => toolsForScopes(['read'], [], ...isOpen).filter((t) => t.name === 'unit_test_for_one').map((t) => describedNow(t, ...isOpen));
    expect(toldTo()).toEqual([]);
    expect(toldTo((key) => key === 'tastings')).toEqual(['Always.']);
    expect(toldTo(() => true)).toEqual(['Always. With add-ons.']);
  });

  test('a tool without a flag keeps the handler it was registered with', () => {
    const handler = async () => ({ content: [] });
    registerTool({ name: 'unit_test_unflagged_tool', scope: 'read', handler });
    expect(allTools().find((t) => t.name === 'unit_test_unflagged_tool').handler).toBe(handler);
  });
});

describe('get_source_info handler', () => {
  test('is public + read-only and returns repo/license/version with no secrets', async () => {
    const tool = allTools().find((t) => t.name === 'get_source_info');
    expect(tool.scope).toBe('public');
    expect(tool.annotations.readOnlyHint).toBe(true);

    const res = await tool.handler({}, { user: { id: 'u1' }, scopes: ['read'] });
    const info = JSON.parse(res.content[0].text);
    expect(info.repository).toContain('github.com/jagduvi1/Cellarion');
    expect(info.license).toBe('AGPL-3.0');
    expect(typeof info.version).toBe('string');
    // Data minimisation: the tool must never surface secrets/config.
    expect(JSON.stringify(info)).not.toMatch(/secret|password|token|api[_-]?key|process\.env/i);
  });
});

describe('deprecation marker (docs/mcp-versioning.md)', () => {
  test('a deprecated tool stays registered but its description LEADS with the migration path', () => {
    registerTool({
      name: 'zz_test_deprecated', title: 'Old tool', scope: 'read',
      description: 'Does the old thing.',
      deprecated: 'use zz_new_tool instead; removed after v1.99',
      handler: async () => ({}),
    });
    const t = allTools().find((x) => x.name === 'zz_test_deprecated');
    expect(t.description).toBe('[DEPRECATED — use zz_new_tool instead; removed after v1.99] Does the old thing.');
    expect(t.deprecated).toBeTruthy();
  });

  test('an empty deprecation message is a programming error (the marker must carry a migration path)', () => {
    expect(() => registerTool({
      name: 'zz_test_deprecated_bad', scope: 'read', description: 'x',
      deprecated: '   ', handler: async () => ({}),
    })).toThrow(/migration message/i);
  });

  test('no live tool ships deprecated right now (drift guard — clean the marker after each sunset)', () => {
    const live = allTools().filter((t) => t.deprecated && !t.name.startsWith('zz_test_'));
    expect(live).toEqual([]);
  });
});
