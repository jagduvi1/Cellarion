/**
 * The server-rendered /developers and /developers/registry pages for crawlers
 * and link previews (routes/og/site.js → GET /api/og/developers and
 * /api/og/developers/registry; nginx sends bots there). People get the SPA
 * page, where Redoc renders the same OpenAPI document. Both read one source:
 * the guide is the document's info.description and the reference is its
 * operations, so the crawler copy cannot drift from the page.
 */
const { marked } = require('marked');
const { buildOpenApiDocument } = require('./document');
const { buildRegistryDocument } = require('./registryDocument');

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Our own Markdown (the guide and the operation descriptions) — trusted text,
// rendered as GitHub-flavoured Markdown with tables.
const md = (text) => marked.parse(String(text || ''), { gfm: true, async: false });

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// The credential an operation needs, from its own `security` or else the
// document's: a personal token's scope, the right of an add-on's key, or the
// Registry API's app key.
function scopeOf(op, doc) {
  const security = op.security || doc.security || [];
  if (security.some((s) => s.appKey)) return 'App key needed';
  const needs = (scheme, some, any) => {
    const entries = security.map((s) => s[scheme]).filter(Boolean);
    if (!entries.length) return [];
    const scopes = entries.flat();
    return [scopes.length ? `${some}: ${scopes.join(', ')}` : any];
  };
  const either = [...needs('apiToken', 'Token scope', 'Any personal API token'), ...needs('addOn', 'Add-on right', 'Any add-on\'s key')];
  return either.join('. ') || 'No token needed';
}

function exampleOf(op) {
  for (const status of ['200', '202']) {
    const { example, examples } = op.responses[status]?.content?.['application/json'] || {};
    const shown = examples ? Object.values(examples)[0].value : example;
    if (shown !== undefined) return JSON.stringify(shown, null, 2);
  }
  return null;
}

function operationsHtml(doc) {
  const byTag = new Map(doc.tags.map((t) => [t.name, { tag: t, ops: [] }]));
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op) byTag.get(op.tags[0]).ops.push({ method: method.toUpperCase(), path, op });
    }
  }
  return [...byTag.values()].filter((g) => g.ops.length).map(({ tag, ops }) => `
    <section>
      <h2>${esc(tag.name)}</h2>
      <p>${esc(tag.description)}</p>
      ${ops.map(({ method, path, op }) => {
    const example = exampleOf(op);
    const params = (op.parameters || []).map((p) => (p.$ref ? doc.components.parameters[p.$ref.split('/').pop()] : p));
    return `<article id="${esc(op.operationId)}">
        <h3><code>${esc(method)} ${esc(path)}</code> — ${esc(op.summary)}</h3>
        <p>${esc(scopeOf(op, doc))}</p>
        ${op.description ? md(op.description) : ''}
        ${params.length ? `<ul>${params.map((p) => `<li><code>${esc(p.name)}</code> (${esc(p.in)}${p.required ? ', required' : ''})${p.description ? `: ${esc(p.description)}` : ''}</li>`).join('')}</ul>` : ''}
        ${example ? `<pre><code>${esc(example)}</code></pre>` : ''}
      </article>`;
  }).join('\n      ')}
    </section>`).join('\n');
}

// The two pages: the public API for a person's own cellar, and the Registry
// API for other apps. Each names its document's address and its heading.
const PAGES = {
  api: {
    build: buildOpenApiDocument, path: '/developers', specPath: '/api/openapi.json', heading: 'Cellarion API', apiName: 'Cellarion API',
    title: 'Cellarion API: developer guide and reference',
    description: 'Build on your own Cellarion wine cellar data: a stable REST API with personal API tokens, a one-call inventory with ETag caching, live update events, and an OpenAPI 3.1 reference.',
    other: { path: '/developers/registry', text: 'Building an app that needs wine data? See the Registry API.' },
  },
  registry: {
    build: buildRegistryDocument, path: '/developers/registry', specPath: '/api/registry/openapi.json', heading: 'Cellarion Registry API', apiName: 'Cellarion Registry API',
    title: 'Cellarion Registry API: wine data for your app',
    description: 'Wine identities, descriptions and public values from the shared Cellarion registry, as open data under the ODbL, for your app: an app key, search, one wine at a time, and an OpenAPI 3.1 reference.',
    other: { path: '/developers', text: 'Your own cellar\'s data instead? See the Cellarion API.' },
  },
};

/** The /developers page for one server. `addOns`: the state of that feature's flag, as buildOpenApiDocument takes it. */
function developersPageHtml({ siteUrl, version, addOns }) {
  return pageHtml(PAGES.api, { siteUrl, version, addOns });
}

/** The /developers/registry page for one server. */
function registryPageHtml({ siteUrl, version }) {
  return pageHtml(PAGES.registry, { siteUrl, version });
}

function pageHtml(page, { siteUrl, version, addOns }) {
  const doc = page.build({ version, serverUrl: siteUrl, addOns });
  const pageUrl = `${siteUrl}${page.path}`;
  const specUrl = `${siteUrl}${page.specPath}`;
  const { title, description } = page;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'TechArticle',
        headline: title,
        description,
        url: pageUrl,
        inLanguage: 'en',
        about: { '@type': 'WebAPI', name: page.apiName, documentation: pageUrl, url: specUrl },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Cellarion', item: siteUrl },
          { '@type': 'ListItem', position: 2, name: 'Developers', item: pageUrl },
        ],
      },
    ],
  };
  // JSON-LD inside <script>: no "</" may end it early.
  const ld = JSON.stringify(jsonLd).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(title)} — Cellarion</title>
  <meta name="description" content="${esc(description)}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="${esc(title)} — Cellarion" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(siteUrl)}/cellarion-logo.jpg" />
  <meta property="og:url" content="${esc(pageUrl)}" />
  <meta property="og:site_name" content="Cellarion" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="canonical" href="${esc(pageUrl)}" />
  <link rel="alternate" type="application/json" href="${esc(specUrl)}" title="OpenAPI 3.1 document" />
  <script type="application/ld+json">${ld}</script>
</head>
<body>
  <nav><a href="${esc(siteUrl)}">Cellarion</a> / Developers</nav>
  <header>
    <h1>${esc(page.heading)}</h1>
    <p>${esc(doc.info.summary)} Version ${esc(doc.info.version)}. <a href="${esc(specUrl)}">Download the OpenAPI 3.1 document</a>.</p>
    <p><a href="${esc(siteUrl + page.other.path)}">${esc(page.other.text)}</a></p>
  </header>
  <main>
    <section id="guide">
      ${md(doc.info.description)}
    </section>
    ${operationsHtml(doc)}
  </main>
  <footer>
    <p><a href="${esc(siteUrl)}">Cellarion</a>: track your wine collection, get drink-window alerts, and share cellars with friends. Open source, AGPL-3.0.</p>
  </footer>
</body>
</html>`;
}

module.exports = { developersPageHtml, registryPageHtml };
