// Declarative MCP tool registry.
//
// Each tool is a plain object: { name, title, description, scope, inputSchema,
// annotations, handler }. One registry drives (a) the tools advertised to a
// client — filtered to the token's scopes, so a `read`-only token never even
// sees write tools — and (b) which handler runs. Adding a tool is declarative;
// no route wiring, no per-endpoint scope check to forget.
//
// `scope` is the token scope a tool requires: 'public' (any authenticated
// token), or one of the SCOPE_ALLOWLIST scopes ('read' | 'consume' | 'write' |
// …). This mirrors the default-deny philosophy of middleware/apiTokenAuth.js —
// the tool surface a caller sees is exactly the powers they granted.

const featureFlags = require('../config/featureFlags');
const { isOpenFor } = require('../services/featureAccess');

const tools = [];

// A tool may belong to a flagged feature (`feature: '<key>'`, config/
// featureFlags). While that flag is off the tool is left out of the set a
// caller is given (toolsForScopes), like a tool the token's scopes do not
// reach, and its handler refuses to run (whileOpen). From beta on it is there
// for every caller; who sees the feature's screens is the app's question, and
// an assistant acts for the member either way. While only the super admin has
// the feature, that account alone is given its tools (services/featureAccess).
//
// The set is built once for each server, so a stateful session keeps the list
// it was given at initialize until it ends, as it keeps its roles. A flag
// that goes back to off therefore stops the tools at their next call, on
// that session too, while the tools of a flag that turns on are listed only
// to sessions that start after it: a session opened before needs to be
// opened again.
const switchedOff = (key) => {
  const message = `The feature "${featureFlags.get(key).title}" is switched off on this server, so this tool does not run. `
    + 'Tell the user; calling it again does not help until the server\'s administrator switches the feature on.';
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code: 'unavailable', message } }) }] };
};

// The handler of a flagged tool: it asks on every call whether the feature is
// open to the caller, and where it is not answers `unavailable` (mcp/toolUtil
// fail) without running.
const whileOpen = (key, handler) => async (args, ctx) => (
  await isOpenFor(key, ctx?.user?.id) ? handler(args, ctx) : switchedOff(key));

/**
 * Deprecation marker (docs/mcp-versioning.md): a deprecated tool/resource/
 * prompt STAYS registered and callable through its sunset window, but its
 * description — the text driving model tool-selection — leads with the
 * deprecation and the migration path, so calling models steer themselves to
 * the replacement without any client-side support.
 */
function applyDeprecation(def) {
  if (!def.deprecated) return def;
  if (typeof def.deprecated !== 'string' || !def.deprecated.trim()) {
    throw new Error(`register(${def.name}): deprecated must be a non-empty migration message (e.g. "use search_bottles instead; removed after v1.90")`);
  }
  return { ...def, description: `[DEPRECATED — ${def.deprecated.trim()}] ${def.description || ''}`.trim() };
}

/**
 * Register an MCP tool. Throws on a duplicate name (a programming error).
 * @param {object} def
 * @param {string}   def.name          unique snake_case tool name
 * @param {string}   def.title         short human-readable title
 * @param {string}   def.description   when + what — drives model tool-selection
 * @param {string}   def.scope         required token scope ('public' | 'read' | …)
 * @param {object}   [def.inputSchema] zod raw shape ({} = no params)
 * @param {object}   [def.annotations] MCP hints (readOnlyHint, destructiveHint, …)
 * @param {string}   [def.deprecated]  migration message — see docs/mcp-versioning.md
 * @param {string}   [def.feature]     feature flag key; while that flag is off the tool is not listed and does not run
 * @param {object}   [def.featureText] { [flag key]: sentences } added to the description while that flag is on (describedNow)
 * @param {Function} def.handler       async (args, ctx) => ({ content: [...] })
 */
function registerTool(def) {
  if (!def || typeof def.name !== 'string' || typeof def.handler !== 'function') {
    throw new Error('registerTool: name and handler are required');
  }
  // scope is a single scope string, or an array of accepted scopes.
  const scopeOk = typeof def.scope === 'string'
    || (Array.isArray(def.scope) && def.scope.length > 0 && def.scope.every((s) => typeof s === 'string'));
  if (!scopeOk) {
    throw new Error(`registerTool(${def.name}): scope (string or non-empty string[]) is required`);
  }
  // A role gate that is named must be a real list. toolsForScopes reads a
  // missing requireRole as "no role needed", so a list that failed to load
  // (requireRole: undefined) would advertise the tool to every caller.
  if ('requireRole' in def) {
    const rolesOk = Array.isArray(def.requireRole) && def.requireRole.length > 0
      && def.requireRole.every((r) => typeof r === 'string');
    if (!rolesOk) {
      throw new Error(`registerTool(${def.name}): requireRole, when given, is a non-empty string[]`);
    }
  }
  // A flag that is named must be one the code knows: a typo would hide the
  // tool for good, or (read as "no flag") show it before its feature is on.
  if ('feature' in def && !featureFlags.FEATURE_KEYS.includes(def.feature)) {
    throw new Error(`registerTool(${def.name}): feature "${def.feature}" is not a flag in config/featureFlags`);
  }
  for (const key of Object.keys(def.featureText || {})) {
    if (!featureFlags.FEATURE_KEYS.includes(key)) {
      throw new Error(`registerTool(${def.name}): featureText "${key}" is not a flag in config/featureFlags`);
    }
  }
  if (tools.some((t) => t.name === def.name)) {
    throw new Error(`registerTool: duplicate tool name "${def.name}"`);
  }
  const handler = 'feature' in def ? whileOpen(def.feature, def.handler) : def.handler;
  tools.push(applyDeprecation({ inputSchema: {}, annotations: {}, ...def, handler }));
}

/**
 * True when a token carrying `tokenScopes` may reach a tool requiring `required`.
 * 'public' tools are reachable by any authenticated token; every other tool
 * requires the token to carry that exact scope.
 */
function scopeSatisfies(tokenScopes, required) {
  if (required === 'public') return true;
  // A tool may accept ANY of several scopes (e.g. undo_last, reachable by a
  // consume OR a write token — it reverses both kinds of mutation).
  const accepted = Array.isArray(required) ? required : [required];
  return Array.isArray(tokenScopes) && accepted.some((r) => tokenScopes.includes(r));
}

/**
 * The subset of registered tools a caller may see and call. Filtered by token
 * scope AND, when a tool declares `requireRole: ['somm', 'admin']`, by the
 * caller's roles — role-gated tools are structurally INVISIBLE to callers
 * without the role, not merely rejected. A tool of a flagged feature is
 * invisible the same way while its flag is off, and refuses to run where a
 * session still lists it (whileOpen). Roles come from the auth layer:
 * fresh from the User document on every `cel_` token request; from the JWT
 * claims for browser sessions (bounded by the 15-minute access-token
 * lifetime, same as REST). Stateful MCP sessions freeze the role set at
 * initialize — which is why the admin role-change route calls
 * eventBus.dropUser to tear live sessions down; without that event a role
 * change would only apply at the session's TTL (≤2h).
 *
 * `isOpen` says which flagged features are open to the caller: mcp/server passes
 * what it learned about them (services/featureAccess openFeaturesFor). Left out,
 * it is what is open to anybody.
 */
function toolsForScopes(tokenScopes, roles = [], isOpen = featureFlags.isOpen) {
  return tools.filter((t) => {
    if (!scopeSatisfies(tokenScopes, t.scope)) return false;
    if (t.requireRole && !t.requireRole.some((r) => roles.includes(r))) return false;
    if (t.feature && !isOpen(t.feature)) return false;
    return true;
  });
}

/**
 * What a client is told about a tool now: its description, and what it has to
 * say about a flagged feature only while that is open to the caller (`isOpen`
 * as in toolsForScopes). For mcp/server.js.
 */
function describedNow(tool, isOpen = featureFlags.isOpen) {
  const more = Object.entries(tool.featureText || {}).filter(([key]) => isOpen(key)).map(([, text]) => text);
  return [tool.description, ...more].join(' ');
}

/** All registered tools (for tests / introspection). */
function allTools() {
  return tools.slice();
}

// ── Resources ────────────────────────────────────────────────────────────────
// MCP resources are read-only context a client can attach (cellar://snapshot,
// cellarion://about, …). Same declarative registry + scope model as tools: a
// resource is only registered on a request's server when the caller's scopes
// satisfy it, so a read-scoped surface stays read-scoped.

const resources = [];

/**
 * Register an MCP resource.
 * @param {object} def
 * @param {string}   def.name          unique name
 * @param {string}   [def.uri]         static URI (exactly one of uri/uriTemplate)
 * @param {string}   [def.uriTemplate] RFC 6570 template, e.g. 'cellar://bottle/{id}'
 * @param {string}   def.title
 * @param {string}   def.description
 * @param {string}   [def.mimeType]    default application/json
 * @param {string}   def.scope         'public' | 'read' | …
 * @param {Function} def.handler       async (uri, params, ctx) => ({ contents: [...] })
 */
function registerResource(def) {
  if (!def || typeof def.name !== 'string' || typeof def.handler !== 'function') {
    throw new Error('registerResource: name and handler are required');
  }
  if (typeof def.scope !== 'string') {
    throw new Error(`registerResource(${def.name}): scope is required`);
  }
  if (!def.uri === !def.uriTemplate) {
    throw new Error(`registerResource(${def.name}): exactly one of uri / uriTemplate is required`);
  }
  if (resources.some((r) => r.name === def.name)) {
    throw new Error(`registerResource: duplicate resource name "${def.name}"`);
  }
  resources.push(applyDeprecation({ mimeType: 'application/json', ...def }));
}

/** The subset of registered resources a token with `tokenScopes` may read. */
function resourcesForScopes(tokenScopes) {
  return resources.filter((r) => scopeSatisfies(tokenScopes, r.scope));
}

/** All registered resources (for tests / introspection). */
function allResources() {
  return resources.slice();
}

// ── Prompts ──────────────────────────────────────────────────────────────────
// MCP prompts are user-invokable workflow templates (slash-commands in most
// clients): parameterized messages that teach the calling model HOW to run a
// multi-tool Cellarion workflow well. Static templates only — a prompt handler
// interpolates its arguments into text and never touches the DB (the tools it
// directs the model to are where data comes from), so prompts/get is ~free.
// Same declarative registry + structural scope gate as tools and resources: a
// prompt is only registered on a request's server when the caller's scopes
// satisfy it, so a read-only token never sees a write-workflow prompt whose
// tools it could not call.

const prompts = [];

/**
 * Register an MCP prompt.
 * @param {object} def
 * @param {string}   def.name         unique snake_case name
 * @param {string}   def.title        short human-readable title
 * @param {string}   def.description  when to use — shown in client prompt pickers
 * @param {string}   def.scope        'public' | 'read' | 'write' | …
 * @param {object}   [def.argsSchema] zod raw shape; MCP prompt args are strings
 * @param {Function} def.handler      (args) => ({ messages: [...] }) — must be pure
 */
function registerPrompt(def) {
  if (!def || typeof def.name !== 'string' || typeof def.handler !== 'function') {
    throw new Error('registerPrompt: name and handler are required');
  }
  if (typeof def.scope !== 'string') {
    throw new Error(`registerPrompt(${def.name}): scope is required`);
  }
  if (prompts.some((p) => p.name === def.name)) {
    throw new Error(`registerPrompt: duplicate prompt name "${def.name}"`);
  }
  prompts.push(applyDeprecation({ argsSchema: {}, ...def }));
}

/** The subset of registered prompts a token with `tokenScopes` may use. */
function promptsForScopes(tokenScopes) {
  return prompts.filter((p) => scopeSatisfies(tokenScopes, p.scope));
}

/** All registered prompts (for tests / introspection). */
function allPrompts() {
  return prompts.slice();
}

module.exports = {
  registerTool, toolsForScopes, describedNow, scopeSatisfies, allTools,
  registerResource, resourcesForScopes, allResources,
  registerPrompt, promptsForScopes, allPrompts,
};
