const ALLOWED_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// Reasoning-capable vision models (Mistral Large 4, Magistral, …) can spend a
// small token budget almost entirely on thinking and return an empty text
// part, which the caller reads as "unreadable label". The budget is therefore
// configurable via LABEL_SCAN_MAX_TOKENS, clamped to [600, 16384] so a typo
// ("16k" parses as 16, "-5", …) cannot starve or blow up the scan. The
// ceiling stays below what the Anthropic SDK accepts without streaming
// (it refuses a non-streaming call from about 21,300 tokens), so the same
// setting can never break scans on an Anthropic install. The
// default 600 keeps the historical behaviour (fine for non-reasoning vision
// models and for Anthropic).
const LABEL_SCAN_MIN_TOKENS = 600;
const LABEL_SCAN_MAX_TOKENS_CAP = 16384;
const labelScanMaxTokens = () => {
  const v = parseInt(process.env.LABEL_SCAN_MAX_TOKENS || '', 10);
  if (!Number.isFinite(v)) return LABEL_SCAN_MIN_TOKENS;
  return Math.min(Math.max(v, LABEL_SCAN_MIN_TOKENS), LABEL_SCAN_MAX_TOKENS_CAP);
};
const aiConfig = require('../config/aiConfig');
const { extractFirstJsonObject } = require('../utils/jsonExtract');
const { textFromResponse, thinkingOff } = require('../utils/aiResponse');
const { languageDirective, LOCALIZED_EXTRA_TOKENS } = require('../utils/profileLanguage');

const aiProvider = require('./aiProvider');

function getClient(feature) {
  // maxRetries lets the provider transparently wait out 429 / 529 (overloaded)
  // / 5xx with exponential backoff that honors the `retry-after` header,
  // instead of failing the call. This is what keeps a large bottle import
  // (1000+) going when the AI backend briefly rate-limits us — each AI call
  // waits and continues rather than aborting. The per-call wait stays bounded
  // so a single import chunk request can't hang indefinitely.
  // Throws a 503-shaped error when the active provider is not configured
  // (callers map that to their 'no_api_key' degrade path).
  // `feature` labels the call in the AI spend ledger (services/aiCostLedger).
  return aiProvider.getChatClient({ maxRetries: 4, feature });
}

/**
 * Prompt caching.
 *
 * A label scan and an import lookup each resend ~1,500–2,000 tokens of fixed
 * instructions on every call — about two thirds of what a scan costs. Anthropic
 * caches a stable request PREFIX: marked for the cache, a repeat within the
 * cache lifetime pays 5-10% for that part (the first write pays 125% for a
 * 5-minute lifetime, 200% for an hour). Most label scans follow another scan
 * within the hour, many within 5 minutes, and import rows arrive 25 per
 * request, five at a time, so the cached prefix is usually still warm.
 *
 * ONE layout on the Anthropic provider: the fixed instructions ride as the
 * system block, the per-call part (the photo, or the import row closed by
 * IMPORT_ROW_REMINDER) as the message. The SuperAdmin switch
 * aiConfig.promptCaching only decides whether that block carries the cache
 * marker — a pure cost switch that can never change what the model reads. A
 * block under the model's cache minimum (1,024 tokens on Sonnet 5, 4,096 on
 * Haiku 4.5) is simply not cached; the marker costs nothing then. An
 * OpenAI-compatible provider keeps the single-message layout.
 */
function instructionsAsSystem() {
  return aiProvider.providerName() === 'anthropic';
}

/** The system param for fixed instructions — cache-marked while the switch is on. */
function systemBlock(text, ttl) {
  const block = { type: 'text', text };
  if (aiConfig.get().promptCaching !== false) {
    block.cache_control = ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
  }
  return [block];
}

/**
 * Split an admin-editable template at the end of the line holding its LAST
 * {{placeholder}}. Everything after that line is identical on every call (the
 * rules) and can be cached; everything up to it carries the per-call values.
 * Returns { head, tail }, or null when there is no fixed tail.
 */
function splitTemplateForCache(template) {
  const text = String(template ?? '');
  let end = -1;
  for (const m of text.matchAll(/\{\{[a-zA-Z]+\}\}/g)) end = m.index + m[0].length;
  let cut = 0;
  if (end !== -1) {
    const newline = text.indexOf('\n', end);
    cut = newline === -1 ? text.length : newline + 1;
  }
  const tail = text.slice(cut).trim();
  return tail ? { head: text.slice(0, cut), tail } : null;
}

// Anthropic caches a prefix only at or above the model's minimum length (see
// Prompt caching above). The import rules tail is ~1,200–1,400 tokens — near the
// line: a trimmed template silently loses caching, visible only as "Cached
// 0 %" in the cost panel. Say so in the log, once per template.
const CACHE_MIN_TAIL_CHARS = 4800; // ≈ 1,200 tokens at ~4 characters per token
let shortTailWarnedFor = null;
function warnIfTailTooShortToCache(tail, what) {
  if (!tail || tail.length >= CACHE_MIN_TAIL_CHARS || shortTailWarnedFor === tail) return;
  shortTailWarnedFor = tail;
  console.warn(`[ai] the ${what} rules are ${tail.length} characters — below the ~${CACHE_MIN_TAIL_CHARS} the prompt cache needs; each call will be billed in full`);
}

// The message that rides with the photo when the scan instructions are the
// system block.
const SCAN_LABEL_REQUEST = 'Identify the wine in this photo, following your instructions exactly.';

// Closes the import row's message in the system-block layout. The
// single-message layout puts the rules AFTER the row, and instructions read
// last are followed most closely; with the rules up in the system block, this
// line keeps the one rule that protects the shared registry at the end. On
// curated registry wines it gives fewer confidently WRONG type/region/grape
// answers than either layout alone, at a fraction of the cost once cached.
const IMPORT_ROW_REMINDER = 'Return the JSON object exactly as your instructions specify. Give region, appellation, type and grapes only where you actually know them for THIS wine — otherwise null (and [] for grapes).';

/**
 * Prompt-substitution helpers shared by EVERY prompt builder in this file.
 *
 * field(): user- or registry-authored text on its way into a prompt — control
 * characters out (a newline is what lets injected text pose as a new
 * instruction), whitespace collapsed, length bounded. 200 chars by default: no
 * real wine field comes close, and the import parser caps rows at the same
 * bound. Free-text search queries get the route's own 300-char cap.
 *
 * put(): substitute one placeholder with a replacer FUNCTION. Not cosmetic:
 * with a string replacement, String.prototype.replace honours `$&`, `` $` ``,
 * `$'` and `$$` inside it even for a plain-string pattern, so a wine named
 * `$'` expands to the whole remainder of the template — a well-formed prompt
 * followed by the attacker's own trailing instruction, and each occurrence
 * re-inserts the template again (~30-100x the token bill per call, billed to
 * the operator's key and invisible to the per-CALL AI budget). A replacer
 * function is inserted literally and honours nothing. replaceAll, not
 * replace, because the templates are superadmin-overridable via SiteConfig
 * and a custom one may use a placeholder twice.
 *
 * fill(): apply [token, value] pairs in order through put().
 *
 * Every builder goes through fill() or put(), never .replace(token, string) —
 * and callClaudeJson refuses an assembled prompt over MAX_PROMPT_CHARS as the
 * backstop for a customised template or a future builder that bypasses it.
 */
const PROMPT_FIELD_MAX = 200;
const QUERY_FIELD_MAX = 300; // mirrors MAX_AI_QUERY_LEN in routes/wines.js
const field = (v, max = PROMPT_FIELD_MAX) =>
  String(v ?? '')
    .replace(/\p{C}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const put = (template, token, value) => String(template ?? '').replaceAll(token, () => value);
const fill = (template, pairs) => pairs.reduce((acc, [token, value]) => put(acc, token, value), String(template ?? ''));

// Largest default template is the 8.3 KB enrichment prompt; with every field
// capped at 200 chars no legitimate prompt reaches half of this. A prompt
// that does was amplified or hand-edited into something we should not pay
// for — refuse before the request is made (the reason is refundable).
const MAX_PROMPT_CHARS = 24 * 1024;

/**
 * Derive a quality tier from the wine name and appellation.
 * Used by the maturity suggest prompt to give the AI a baseline signal.
 */
const PRESTIGE_KEYWORDS = /grand\s*cru|1er\s*cru|premier\s*cru|cru\s*class[eé]|gran\s*reserva|riserva|grosses?\s*gew[aä]chs|erste\s*lage/i;
const MID_TIER_KEYWORDS = /cru\s*bourgeois|village|communale?|reserva|classico|sup[eé]rieur|old\s*vine/i;
const ENTRY_KEYWORDS = /g[eé]n[eé]rique|vin\s*de\s*(pays|france|table)|igp|igt|landwein|tafelwein|joven|crianza/i;

function classifyQualityTier({ name, appellation } = {}) {
  const combined = [name, appellation].filter(Boolean).join(' ');
  if (!combined) return 'unclassified';
  if (PRESTIGE_KEYWORDS.test(combined)) return 'prestige';
  if (MID_TIER_KEYWORDS.test(combined)) return 'mid-tier';
  if (ENTRY_KEYWORDS.test(combined)) return 'entry-level';
  return 'unclassified';
}

function validateMediaType(mediaType) {
  if (!ALLOWED_MEDIA_TYPES.includes(mediaType)) {
    const err = new Error('Unsupported image type');
    err.status = 400;
    throw err;
  }
}

/**
 * Extract full structured wine data from a label image using Claude vision.
 *
 * Returns an object with: name, producer, vintage, country, region,
 * appellation, type, grapes[].
 * The vintage is part of the bottle (not the wine definition) and is
 * returned separately so the caller can pre-fill the bottle form.
 *
 * @param {string} image     Base64-encoded image data
 * @param {string} mediaType MIME type (default 'image/jpeg')
 * @param {object} [opts]
 * @param {boolean} [opts.allowPartial=false] — return a HALF-READ label instead
 *   of throwing 422. A worn, angled or half-obscured front label routinely
 *   yields a producer and no name (or the reverse), and throwing there threw
 *   away the photo with it: the user fell back to manual entry, the wine minted
 *   pending, and the curator got a broken string and NO evidence — the exact
 *   case the pending queue exists to serve. With allowPartial the caller keeps
 *   the frame, prefills what was read, and can offer the back-label rescue.
 *   `partial: true` rides on the returned object so no caller can mistake a
 *   half-read for a clean extraction.
 * @returns {Promise<Object>} Extracted wine data
 */
async function scanLabelFull(image, mediaType = 'image/jpeg', { allowPartial = false } = {}) {
  validateMediaType(mediaType);
  const client = getClient('label_scan');
  const { labelScanModel, labelScanPrompt } = aiConfig.get();

  // The instructions as the system block on Anthropic (see systemBlock).
  // One-hour cache lifetime: scans come in bursts, but a user can pause
  // between bottles, and an hour catches clearly more of the scans that
  // follow another one than five minutes does.
  const system = instructionsAsSystem() && labelScanPrompt ? systemBlock(labelScanPrompt, '1h') : null;

  const response = await client.messages.create({
    model: labelScanModel,
    max_tokens: labelScanMaxTokens(),
    ...thinkingOff(labelScanModel),
    ...(system ? { system } : {}),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: mediaType, data: image }
          },
          {
            type: 'text',
            text: system ? SCAN_LABEL_REQUEST : labelScanPrompt
          }
        ]
      }
    ]
  });

  const raw = textFromResponse(response);

  // Strip any accidental markdown fences, then extract only the first
  // balanced {...} — local vision models (openai mode) often wrap the JSON
  // in prose, and parsing the raw text would fail the scan AND burn a
  // non-refundable budget unit even when the label was read correctly.
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  let data;
  try {
    data = JSON.parse(extractFirstJsonObject(stripped));
  } catch {
    console.error('labelScan JSON parse failed, raw response:', raw);
    const err = new Error('Could not read label');
    err.status = 422;
    // Debug raw logged server-side only
    console.error('[labelScan] raw AI response:', raw);
    throw err;
  }

  if (data.error) {
    const err = new Error('Could not read label');
    err.status = 422;
    // Debug raw logged server-side only
    console.error('[labelScan] raw AI response:', raw);
    throw err;
  }

  // A NON-EMPTY STRING in at least one of the two identity fields is the bar
  // for "partial". `typeof`, not truthiness alone: a model returning
  // `"name": 42` would otherwise pass here and blow up downstream in .trim().
  const usable = (v) => typeof v === 'string' && v.trim() !== '';
  const hasName = usable(data.name);
  const hasProducer = usable(data.producer);

  if (!hasName && !hasProducer) {
    // NEITHER field readable — nothing to prefill and nothing to merge a back
    // label into. A 422 with the stable message clients read, allowPartial or not.
    const err = new Error('Could not identify wine from label');
    err.status = 422;
    // Debug raw logged server-side only
    console.error('[labelScan] raw AI response:', raw);
    throw err;
  }

  if (!hasName || !hasProducer) {
    if (!allowPartial) {
      const err = new Error('Could not identify wine from label');
      err.status = 422;
      // Debug raw logged server-side only
      console.error('[labelScan] raw AI response:', raw);
      throw err;
    }
    data.partial = true;
  }

  // Ensure grapes is always an array
  if (!Array.isArray(data.grapes)) data.grapes = [];

  return data;
}

/**
 * The back-label RESCUE scan: read the back label of a bottle whose front scan
 * came back incomplete, and report ONLY what the back label itself states.
 *
 * Both frames are sent when the caller still has the front one, because the two
 * labels are one artefact: an importer's back label saying "Produced and
 * bottled by …" only resolves the front's cuvée line when the model can see
 * both. The front EXTRACTION rides along as context so the model knows which
 * gaps matter — and is explicitly told not to echo it back.
 *
 * Returns the raw parsed object (nulls for everything the back label is silent
 * about). It is NEVER the merged identity: mergeBackScan below does that
 * deterministically, server-side, because "which of two contradicting labels
 * wins" is a policy decision and a model is the wrong place to keep policy.
 *
 * @param {object} opts
 * @param {string} opts.backImage      base64 back-label frame (required)
 * @param {string} [opts.backMediaType]
 * @param {string} [opts.frontImage]   base64 front-label frame, when still held
 * @param {string} [opts.frontMediaType]
 * @param {object} [opts.frontExtracted] what the front scan produced
 * @returns {Promise<Object>} { name, producer, vintage, country, region,
 *   appellation, type, grapes[] } — any of them null
 */
async function scanLabelBack({ backImage, backMediaType = 'image/jpeg', frontImage, frontMediaType = 'image/jpeg', frontExtracted = {} } = {}) {
  validateMediaType(backMediaType);
  if (frontImage) validateMediaType(frontMediaType);
  // Single-message layout, unchanged: the back-label prompt's fixed part is
  // ~500 tokens, under the size the API caches at all.
  const client = getClient('label_scan_back');

  // EVERY value below is client-supplied text on its way into a prompt — the
  // client sends back the front extraction it was handed, and nothing stops it
  // sending something else. field() (top of this file) sanitises each one.

  // Per NAME, not on a joined string — capping a join can cut a varietal
  // mid-word (suggestProfile carries the same note for the same reason).
  const grapes = (Array.isArray(frontExtracted.grapes) ? frontExtracted.grapes : [])
    .map((g) => field(g))
    .filter(Boolean)
    .slice(0, 20);

  // JSON.stringify, not a hand-rolled "key: value" list: the model is being
  // handed untrusted strings, and JSON escaping is what keeps a quote or brace
  // inside a value from restructuring the surrounding document.
  const frontData = JSON.stringify({
    name: field(frontExtracted.name) || null,
    producer: field(frontExtracted.producer) || null,
    vintage: field(frontExtracted.vintage) || null,
    country: field(frontExtracted.country) || null,
    region: field(frontExtracted.region) || null,
    appellation: field(frontExtracted.appellation) || null,
    type: field(frontExtracted.type) || null,
    grapes,
  });

  // put() inserts literally — see the shared helpers at the top of this file.
  const prompt = put(aiConfig.get().labelScanBackPrompt, '{{frontData}}', frontData);

  // Image ORDER is the contract the prompt states (front first, back second).
  const content = [];
  if (frontImage) {
    content.push({ type: 'text', text: 'Image 1 — the FRONT label of the bottle:' });
    content.push({ type: 'image', source: { type: 'base64', media_type: frontMediaType, data: frontImage } });
  }
  content.push({ type: 'text', text: frontImage ? 'Image 2 — the BACK label of the SAME bottle:' : 'The BACK label of the bottle:' });
  content.push({ type: 'image', source: { type: 'base64', media_type: backMediaType, data: backImage } });
  content.push({ type: 'text', text: prompt });

  const response = await client.messages.create({
    model: aiConfig.get().labelScanModel,
    max_tokens: labelScanMaxTokens(),
    ...thinkingOff(aiConfig.get().labelScanModel),
    messages: [{ role: 'user', content }],
  });

  const raw = textFromResponse(response);

  // Same fence-strip + first-balanced-object extraction as scanLabelFull: local
  // vision models wrap their JSON in prose, and failing there would burn a
  // non-refundable budget unit on a scan that had actually been read.
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  let data;
  try {
    data = JSON.parse(extractFirstJsonObject(stripped));
  } catch {
    const err = new Error('Could not read back label');
    err.status = 422;
    console.error('[labelScan] raw back-label AI response:', raw);
    throw err;
  }

  if (data.error) {
    const err = new Error('Could not read back label');
    err.status = 422;
    console.error('[labelScan] raw back-label AI response:', raw);
    throw err;
  }

  if (!Array.isArray(data.grapes)) data.grapes = [];
  return data;
}

/** The scalar identity fields the back label may fill, in display order. */
const MERGE_SCALARS = ['name', 'producer', 'vintage', 'country', 'region', 'appellation', 'type', 'classification'];

/** A usable value is a non-empty string after trimming; everything else is a gap. */
const mergeValue = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');

/**
 * Merge a back-label reading into a front-label extraction — DETERMINISTIC,
 * server-side, and never delegated to the model.
 *
 * FILL BLANKS ONLY. The front label is the wine's own identity statement; the
 * back label is the importer's or bottler's description of it, and where they
 * differ the front is what a person reading the shelf sees. So a non-empty
 * front value always wins, the back fills only what the front left empty, and a
 * real disagreement is RECORDED rather than resolved — `conflicts` becomes
 * curation evidence on the pending wine (WineDefinition.scanFieldConflicts).
 *
 * Equality is judged with normalizeString (utils/normalize), the same fold the
 * dedup scorer uses: "Château Musar" vs "Chateau MUSAR" is one producer written
 * two ways, not a conflict, and flagging it would bury the real ones.
 *
 * Grapes are a UNION, not a contest: a back label listing the blend and a front
 * label naming the dominant variety are both true, and case is the only
 * difference that has to be collapsed.
 *
 * SUSPECT-PRODUCER EXCEPTION: front-wins is the right default because the
 * front label is the wine's own identity statement — but when the front's
 * producer was FLAGGED as not-a-producer (a place plus filler, an appellation
 * in the box), front-wins would make the rescue inert: the user is told to
 * photograph the back label "to fill the gaps", the back label's real producer
 * line would lose the merge to the flagged string, and the one remedy the flag
 * offers could never apply. With `suspectProducer`, a usable back producer
 * WINS that one field, and the displaced front string is recorded in
 * `conflicts` so nothing is silently thrown away.
 *
 * @returns {{merged: object, conflicts: Array<{field,front,back}>, filled: string[]}}
 *   `filled` names the fields the BACK label supplied — the client fills only
 *   those, and only into form fields the user has not typed into.
 */
function mergeBackScan(front = {}, back = {}, { suspectProducer = false } = {}) {
  const { normalizeString } = require('../utils/normalize');
  const merged = { ...(front || {}) };
  const conflicts = [];
  const filled = [];

  for (const key of MERGE_SCALARS) {
    const f = mergeValue(front?.[key]);
    const b = mergeValue(back?.[key]);
    if (!f && b) {
      merged[key] = b;
      filled.push(key);
      continue;
    }
    if (key === 'producer' && suspectProducer && b && f && normalizeString(f) !== normalizeString(b)) {
      // The flagged front producer loses; the truth it displaced stays visible.
      merged[key] = b;
      filled.push(key);
      conflicts.push({ field: key, front: f, back: b });
      continue;
    }
    if (f && b && normalizeString(f) !== normalizeString(b)) {
      conflicts.push({ field: key, front: f, back: b });
    }
    // Both empty, or agreeing, or front-only: the front value stands (it is
    // already in `merged` from the spread).
    if (f) merged[key] = f;
  }

  const frontGrapes = (Array.isArray(front?.grapes) ? front.grapes : []).map(mergeValue).filter(Boolean);
  const backGrapes = (Array.isArray(back?.grapes) ? back.grapes : []).map(mergeValue).filter(Boolean);
  if (frontGrapes.length === 0 && backGrapes.length > 0) {
    merged.grapes = backGrapes;
    filled.push('grapes');
  } else {
    // Case-insensitive union, front order first. Never a conflict: two labels
    // listing different varieties of one blend are describing the same wine.
    const seen = new Set(frontGrapes.map((g) => g.toLowerCase()));
    const added = backGrapes.filter((g) => {
      const k = g.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    merged.grapes = [...frontGrapes, ...added];
    if (added.length > 0) filled.push('grapes');
  }

  // `partial` is a statement about the CURRENT identity, and the back label may
  // just have completed it. Recomputed rather than inherited from the spread —
  // a stale `partial: true` would keep offering the rescue step the user has
  // already taken.
  if (mergeValue(merged.name) && mergeValue(merged.producer)) delete merged.partial;
  else merged.partial = true;

  return { merged, conflicts, filled };
}

/**
 * Shared engine for the JSON-returning Claude text helpers below
 * (identifyWineFromText / identifyWineFromQuery / suggestDrinkWindow /
 * suggestPrice / suggestProfile).
 *
 * Sends `prompt` as a single user message — after `system` when the caller
 * passes one (fixed instructions, see systemBlock) — and returns
 * { data, debugRaw, debugReason }:
 *   data        – parsed object, or null if not usable
 *   debugRaw    – raw string from the model (or error message)
 *   debugReason – short explanation when data is null
 *
 * `validate(parsed)` (optional) may normalise fields in place; it returns an
 * error-reason string to reject the payload, or null to accept it.
 * On 429 the call is retried once after waiting out the retry-after header.
 */
async function callClaudeJson({ client, model, maxTokens, prompt, system, validate, tools }) {
  // Backstop: every builder inserts fields literally, but a
  // superadmin-customised template or a future builder that bypasses
  // fill() must still not turn one call into a 100k-token request. Refused
  // before any request is made, so the reason is refundable. The system block
  // counts too — it is the same template, only split.
  const systemChars = Array.isArray(system)
    ? system.reduce((n, block) => n + String(block?.text ?? '').length, 0)
    : String(system ?? '').length;
  if (typeof prompt === 'string' && prompt.length + systemChars > MAX_PROMPT_CHARS) {
    return { data: null, debugRaw: null, debugReason: 'prompt_too_long' };
  }
  const apiParams = {
    model,
    max_tokens: maxTokens,
    ...thinkingOff(model),
    ...(system ? { system } : {}),
    // Server-side tools (Anthropic web_search): the API runs the searches and
    // the response still ends in text blocks — textFromResponse filters the
    // tool blocks out, so parsing is unchanged.
    ...(tools ? { tools } : {}),
    messages: [
      { role: 'user', content: prompt }
    ]
  };

  let raw = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    // Only the Anthropic call itself is inside the transport try: a failure
    // HERE never produced a billable completion, so its reason is refundable.
    let response;
    try {
      response = await client.messages.create(apiParams);
    } catch (err) {
      if (err.status === 429 && attempt === 1) {
        // Rate limited — wait for retry-after header (or 15 s) then retry once.
        // Both the Anthropic SDK and the OpenAI-compat adapter expose
        // err.headers as a fetch Headers instance, so read it via .get(); keep
        // the plain-object lookup as a fallback. The header value is
        // provider-controlled: a date-format value parses to NaN (fall back to
        // 15 s) and a hostile huge value must not park the import worker —
        // cap the wait at 60 s.
        const retryAfter = err.headers?.get?.('retry-after') ?? err.headers?.['retry-after'];
        const secs = parseInt(retryAfter ?? '', 10);
        const waitMs = Math.min((secs > 0 ? secs : 15) + 1, 60) * 1000;
        await new Promise(r => setTimeout(r, waitMs));
        continue;
      }
      const reason = err.status === 429 ? 'rate_limit_exceeded' : `exception: ${err.message}`;
      return { data: null, debugRaw: raw || err.message, debugReason: reason };
    }

    // The Claude call COMPLETED and is billed. Every failure from here on is
    // NON-refundable — a completed-but-unparseable/invalid response must stay
    // debited, exactly like ai_unknown, so a post-completion parse failure
    // never returns an `exception:` reason (that one is refunded).
    raw = textFromResponse(response);
    try {
      // Strip code fences, then extract only the first balanced {...} so any
      // trailing explanation text from the model doesn't break JSON.parse.
      const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(extractFirstJsonObject(stripped));
      if (parsed.error) return { data: null, debugRaw: raw, debugReason: `ai_unknown: ${parsed.error}` };
      const invalidReason = validate ? validate(parsed) : null;
      if (invalidReason) return { data: null, debugRaw: raw, debugReason: invalidReason };
      return { data: parsed, debugRaw: raw, debugReason: null };
    } catch (err) {
      // Parse of a billed completion failed → non-refundable `parse_error`
      // (isRefundableFailure only refunds no_api_key/rate_limit/exception).
      return { data: null, debugRaw: raw, debugReason: `parse_error: ${err.message}` };
    }
  }
}

/** Wine-identification responses must include both name and producer. */
function validateWineIdentity(parsed) {
  if (!parsed.name || !parsed.producer) return 'missing_name_or_producer_in_response';
  if (!Array.isArray(parsed.grapes)) parsed.grapes = [];
  return null;
}

// What the producer slot says when the import row has none. A CellarTracker
// export without a Producer column carries "Kim Crawford Pinot Gris" as the
// whole wine name, and guessing its first word mints a wrong producer into
// the registry. Inline in the slot rather than a template rule for the same
// reason as the hints below: importLookupPrompt is admin-editable, so the
// instruction must travel inside a placeholder the stored prompt is
// guaranteed to have.
const PRODUCER_EMBEDDED_IN_NAME =
  'not stated in the file — the wine name above is the full display name and almost certainly BEGINS with the producer; split the producer out and return the wine\'s own name without it';

/**
 * Identify a wine from text data (name, producer, etc.) using Claude.
 * Used by the bottle import flow (routes/import.js) when no match is found in
 * the library.
 *
 * Non-fatal: data is null when the API key is missing, the model can't
 * identify the wine, or the call fails — callers fall back to 'no_match'.
 *
 * @param {Object} opts
 * @param {string} opts.name     Wine name from the import row
 * @param {string} opts.producer Producer / winery name
 * @param {string} [opts.vintage]
 * @param {string} [opts.country] Optional country hint from the import data
 * @param {string} [opts.appellation] Appellation stated in the import file (a hint)
 * @param {string} [opts.region] Region stated in the import file (a hint)
 * @returns {Promise<Object>} { data, debugRaw, debugReason } — full visibility:
 *   data        – parsed wine object, or null if not identified
 *   debugRaw    – raw string from the model (or error message)
 *   debugReason – short explanation when data is null
 */
async function identifyWineFromText({ name, producer, vintage, country, appellation, region }) {
  // A name alone is enough to ask: the model splits an embedded producer out
  // (see PRODUCER_EMBEDDED_IN_NAME). A producer alone is not a wine.
  if (!name) return { data: null, debugRaw: null, debugReason: 'missing_fields' };

  let client;
  try { client = getClient('import_identify'); } catch { return { data: null, debugRaw: null, debugReason: 'no_api_key' }; }

  const vintageHint = vintage && vintage !== 'NV' ? `Vintage: ${field(vintage, 12)}\n` : '';

  // The user's own file already states the geography on most exports
  // (CellarTracker has Appellation and a Country/Region/SubRegion/Appellation
  // Locale path), and asking the model to identify a wine WITHOUT telling it
  // what the label says makes it infer what it has been handed. Passed as
  // hints, not answers: the caller decides precedence, and file geography wins
  // there — this only stops the model guessing blind.
  //
  // ⚠️ These ride in the {{country}} slot rather than new placeholders on
  // purpose. importLookupPrompt is admin-editable and prod may hold a
  // customised copy; a {{appellation}} placeholder that a stored prompt lacks
  // would make the substitution a silent no-op and the hint would vanish with
  // no error. For the same reason each hint carries its OWN instruction inline
  // instead of relying on a rule in the template.
  // Bounded before they touch the prompt. These come straight from a client
  // CSV column with no earlier length validation — the wine-field caps apply
  // at COMMIT, and this call runs at /validate. Unbounded, a pathological
  // column inflates every identify call's token count (billed to the user's
  // own AI budget) and widens the prompt-injection surface for no benefit:
  // no real appellation approaches 200 characters.
  const hint = (v) => field(v);
  const hints = [
    country ? `Country hint: ${hint(country)}` : '',
    appellation ? `Appellation stated in the user's import file (trust it unless it is clearly not a wine appellation): ${hint(appellation)}` : '',
    region ? `Region stated in the user's import file (trust it unless clearly wrong): ${hint(region)}` : '',
  ].filter(Boolean);
  const countryHint = hints.length ? `${hints.join('\n')}\n` : '';

  // name/producer come straight from the user's file: sanitised and inserted
  // literally (see put(): a `$'` producer must not re-insert the template).
  // The hint strings are built above from field() output; their newlines are
  // ours.
  const pairs = [
    ['{{name}}', field(name)],
    ['{{producer}}', field(producer) || PRODUCER_EMBEDDED_IN_NAME],
    ['{{vintage}}', vintageHint],
    ['{{country}}', countryHint],
  ];
  const { importLookupPrompt: template, importLookupModel: model } = aiConfig.get();

  // On Anthropic (see systemBlock): the rules after the template's last
  // placeholder line become the system block, and the filled head — intro plus
  // this row's values — is the message, closed by IMPORT_ROW_REMINDER.
  // Five-minute cache lifetime: rows arrive 25 per request, five at a time, so
  // after the first wave the rest of the run reads the cache. A template whose
  // values sit at the very end has no fixed tail and keeps the single-message
  // layout.
  const split = instructionsAsSystem() ? splitTemplateForCache(template) : null;
  if (split && split.head) warnIfTailTooShortToCache(split.tail, 'import lookup');
  const system = split && split.head ? systemBlock(split.tail, '5m') : null;

  return callClaudeJson({
    client,
    model,
    maxTokens: 800,
    ...(system
      ? { system, prompt: `${fill(split.head, pairs).trim()}\n\n${IMPORT_ROW_REMINDER}` }
      : { prompt: fill(template, pairs) }),
    validate: validateWineIdentity,
  });
}

/**
 * Identify a wine from a free-text user query (e.g. "Albert Bichot Fixin 2019").
 * Returns { data, debugRaw, debugReason } — same shape as identifyWineFromText.
 */
async function identifyWineFromQuery(query) {
  if (!query || !query.trim()) return { data: null, debugRaw: null, debugReason: 'missing_query' };

  let client;
  try { client = getClient('text_lookup'); } catch { return { data: null, debugRaw: null, debugReason: 'no_api_key' }; }

  const { DEFAULT_TEXT_SEARCH_PROMPT } = require('../config/aiConfig');
  // Free text typed by the user, inserted literally.
  const prompt = fill(DEFAULT_TEXT_SEARCH_PROMPT, [['{{query}}', field(query, QUERY_FIELD_MAX)]]);

  return callClaudeJson({
    client,
    model: aiConfig.get().importLookupModel,
    maxTokens: 800,
    prompt,
    validate: validateWineIdentity,
  });
}

/**
 * Suggest drink window / maturity phases for a wine+vintage using AI.
 * Returns { data, debugRaw, debugReason } — same shape as identifyWineFromText.
 *   data — { earlyFrom, earlyUntil, peakFrom, peakUntil, lateFrom, lateUntil, sommNotes, confidence }
 */
async function suggestDrinkWindow({ name, producer, vintage, country, region, appellation, type, grapes }) {
  if (!name || !vintage) return { data: null, debugRaw: null, debugReason: 'missing_fields' };

  let client;
  try { client = getClient('maturity_suggest'); } catch { return { data: null, debugRaw: null, debugReason: 'no_api_key' }; }

  const qualityTier = classifyQualityTier({ name, appellation });

  // NV wines have no vintage to anchor calendar years to — their window is
  // stored as offsets after each bottle's purchase year. Use the offset-based
  // prompt so the suggestion matches the NV form (years after purchase), not
  // absolute calendar years. The {{vintage}} token is absent from the NV
  // template, so leaving it in the replace chain is a harmless no-op.
  const isNv = vintage === 'NV';
  const template = isNv ? aiConfig.get().maturitySuggestPromptNv : aiConfig.get().maturitySuggestPrompt;

  // Registry text a user can author — sanitised and inserted literally.
  // Grapes are capped per NAME, not on the join.
  const prompt = fill(template, [
    ['{{name}}', field(name)],
    ['{{producer}}', field(producer)],
    ['{{vintage}}', field(vintage, 12)],
    ['{{country}}', field(country)],
    ['{{region}}', field(region)],
    ['{{appellation}}', field(appellation)],
    ['{{type}}', field(type)],
    ['{{grapes}}', (Array.isArray(grapes) ? grapes : [grapes]).map((g) => field(g)).filter(Boolean).slice(0, 20).join(', ')],
    ['{{qualityTier}}', qualityTier],
  ]);

  return callClaudeJson({
    client,
    model: aiConfig.get().maturitySuggestModel,
    maxTokens: 1200,
    prompt,
  });
}

/**
 * Suggest market price for a wine+vintage using AI.
 * Returns { data, debugRaw, debugReason }.
 *   data — { price (number|null), currency, source, reasoning, sommNotes, confidence }
 */
async function suggestPrice({ name, producer, vintage, country, region, appellation, classification, type, grapes }) {
  if (!name || !vintage) return { data: null, debugRaw: null, debugReason: 'missing_fields' };

  let client;
  try { client = getClient('price_suggest'); } catch { return { data: null, debugRaw: null, debugReason: 'no_api_key' }; }

  const qualityTier = classifyQualityTier({ name, appellation });

  // Same rule as suggestDrinkWindow: literal, sanitised, per-name grape cap.
  const prompt = fill(aiConfig.get().priceSuggestPrompt, [
    ['{{name}}', field(name)],
    ['{{producer}}', field(producer)],
    ['{{vintage}}', field(vintage, 12)],
    ['{{country}}', field(country)],
    ['{{region}}', field(region)],
    ['{{appellation}}', field(appellation)],
    ['{{classification}}', field(classification)],
    ['{{type}}', field(type)],
    ['{{grapes}}', (Array.isArray(grapes) ? grapes : [grapes]).map((g) => field(g)).filter(Boolean).slice(0, 20).join(', ')],
    ['{{qualityTier}}', qualityTier],
  ]);

  return callClaudeJson({
    client,
    model: aiConfig.get().priceSuggestModel,
    maxTokens: 800,
    prompt,
  });
}

/**
 * Generate an AI tasting/style profile for a wine (vintage-neutral character).
 * Returns { data, debugRaw, debugReason }.
 *   data — { body, tannin, acidity, sweetness, flavors[], foodPairings[],
 *            description, confidence }
 * Used by the enrichment job to populate WineDefinition.aiProfile, which then
 * feeds both the embedding text and the bottle-page display.
 *
 * `language` (a code from utils/profileLanguage, passed by enrichmentJob while
 * SuperAdmin → AI sets one) also asks for data.localized: the description,
 * flavors and foodPairings translated. Without one — off, English or an
 * unknown code — no translation is asked for.
 */
async function suggestProfile({ name, producer, vintage, country, region, appellation, classification, type, grapes, curatorContext, allowSearch, retryDirective, language }) {
  if (!name) return { data: null, debugRaw: null, debugReason: 'missing_fields' };

  let client;
  try { client = getClient('wine_profile'); } catch { return { data: null, debugRaw: null, debugReason: 'no_api_key' }; }

  // Every value below is registry text a user can author, and enrichment fires
  // automatically when a bottle is added — so these substitutions are the one
  // place user input reaches a prompt whose answer is written back to the SHARED
  // registry. Collapse whitespace (a newline is what lets injected text pose as
  // a new instruction), drop control characters, and bound the length. The mint
  // chokepoint normalises region and grape names too, but this has to hold
  // for older rows it never saw and for any caller that bypasses it. field()
  // and put() are the shared helpers at the top of this file.

  // Per NAME, not on the joined string: capping the join would truncate the
  // tail of a large blend and could cut a varietal mid-word before it reached
  // a prompt whose answer is written back to the shared registry.
  const grapeList = (Array.isArray(grapes) ? grapes : [grapes])
    .map((g) => field(g))
    .filter(Boolean)
    .slice(0, 20)
    .join(', ');

  let prompt = aiConfig.get().enrichmentPrompt;
  for (const [token, value] of [
    ['{{name}}', field(name)],
    ['{{producer}}', field(producer)],
    ['{{vintage}}', field(vintage) || 'NV'],
    ['{{country}}', field(country)],
    ['{{region}}', field(region)],
    ['{{appellation}}', field(appellation)],
    ['{{classification}}', field(classification)],
    ['{{type}}', field(type)],
    ['{{grapes}}', grapeList],
  ]) {
    prompt = put(prompt, token, value);
  }

  // Curator-supplied ground truth on a held-profile release: the dominant
  // hold reason is "the model couldn't place the producer", and that is
  // usually resolvable by a curator in one web search — these are the one or
  // two facts that would otherwise have nowhere to go.
  // Role-gated input (somm/admin only), but sanitised exactly like the
  // registry fields above, and appended AFTER template substitution so it
  // can never hit a {{token}}. Longer cap: facts lists need room.
  const ctxFacts = String(curatorContext ?? '')
    .replace(/\p{C}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000);
  if (ctxFacts) {
    prompt += '\n\nCurator-supplied facts about this wine (authoritative — a human sommelier researched them; trust them over your own recall, describe accordingly, and let them raise your confidence): ' + ctxFacts;
  }

  // Identity-starved records (see the generation gate in enrichmentJob): when
  // the record carries NO region and NO appellation, every geographic claim in
  // the prose is ungrounded by construction — and a curator can carry such a
  // claim ("from the Hunter Valley") onto a wine whose fruit nobody verified,
  // into published drink windows. The directive
  // asks for the disclosure shape (name what is unknown) or style-only prose.
  // Advisory, like every prompt line — the write-path grade check in
  // enrichmentJob is the guarantee; this exists to make the retry rare.
  if (!field(region) && !field(appellation)) {
    const grapesEmpty = !grapeList;
    prompt += '\n\nThis record carries no region and no appellation' + (grapesEmpty ? ', and no grape varieties' : '') +
      '. Do not state any region, appellation' + (grapesEmpty ? ' or grape variety' : '') + ' as a fact about THIS wine. ' +
      'Either write style-only prose with no geographic' + (grapesEmpty ? ' or varietal' : '') + ' claims, or name explicitly what is unknown ' +
      '("the region could not be identified") — naming places in order to say the answer is open is welcome; asserting one is not.';
  }

  // Corrective retry (generation gate): the first draft asserted ungrounded
  // facts; say exactly which, and ask again. Appended after template
  // substitution so it can never hit a {{token}}.
  if (retryDirective) {
    prompt += '\n\n' + String(retryDirective).replace(/\p{C}/gu, ' ').slice(0, 600);
  }

  // The translated copy of the prose (utils/profileLanguage): a fixed
  // paragraph naming the language from the code table, never text from the
  // setting. Before the search paragraph, whose "exactly as specified above"
  // then covers the extra key too. '' when no language is asked for.
  const translation = languageDirective(language);
  prompt += translation;

  // Web-search rescue: the retry path for would-hold rows.
  // The instruction keeps the output contract intact — searched or not, the
  // answer is the bare JSON object.
  if (allowSearch) {
    prompt += '\n\nYou may use web_search (at most 2 searches) to look up this producer and this wine before answering — the producer is likely a small estate; one search usually settles the region, style and grapes. Base the profile on what you find, cite nothing inside the JSON, raise confidence to match verified facts, and still return ONLY the raw JSON object exactly as specified above.';
  }

  return callClaudeJson({
    client,
    model: aiConfig.get().enrichmentModel,
    maxTokens: (allowSearch ? 2400 : 1400) + (translation ? LOCALIZED_EXTRA_TOKENS : 0),
    ...(allowSearch ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }] } : {}),
    prompt,
    validate: (parsed) => {
      // Normalise arrays so the caller can store them directly.
      if (!Array.isArray(parsed.flavors)) parsed.flavors = [];
      if (!Array.isArray(parsed.foodPairings)) parsed.foodPairings = [];
      return null;
    },
  });
}

module.exports = { callClaudeJson, getClient, scanLabelFull, scanLabelBack, mergeBackScan, identifyWineFromText, identifyWineFromQuery, suggestDrinkWindow, suggestPrice, suggestProfile };
