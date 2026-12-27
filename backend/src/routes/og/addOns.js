// The crawler-rendered add-ons: the list, and one add-on. Both show what the pages
// /add-ons and /add-ons/<slug> of the app show everybody (services/addOnDirectory), and
// are not there while add-ons are closed. Mounted by routes/og.js.

const express = require('express');
const { isOpen } = require('../../config/featureFlags');
const { listDirectory, directoryPage } = require('../../services/addOnDirectory');
const asyncHandler = require('../../utils/asyncHandler');
const { SITE_URL, esc, serializeJsonLd, hreflangLinks, ogLimiter } = require('./shared');

const LIST_TITLE = 'Add-ons for your wine cellar';
const LIST_TEXT = 'Apps and services that do something extra with your cellar in Cellarion. Most of them are made by other people. You choose what each one may do, and you can remove it at any time.';
const SOON = 'coming soon';
const ON = { android: 'Android', iphone: 'iPhone', web: 'Web', smart_home: 'Smart home', computer: 'Computer' };

// These pages are in English: the builder's English words, where the main ones are in another language.
const inEnglish = (addOn) => {
  const { purpose, about } = addOn.texts?.find((text) => text.language === 'en') || {};
  return { ...addOn, purpose: purpose || addOn.purpose, about: about || addOn.about };
};
const absolute = (path) => (path && path.startsWith('/') ? `${SITE_URL}${path}` : path);
const addressOf = (addOn) => `${SITE_URL}/add-ons/${addOn.slug}`;
const platformsOf = (addOn) => addOn.platforms.map((platform) => ON[platform] || platform).join(', ');
/** A link out of the builder's own words: we do not vouch for where it leads. */
const theirLink = (address, words) => `<a href="${esc(address)}" rel="nofollow ugc">${esc(words)}</a>`;

/** A whole page. `body` is HTML; everything else is text. */
function pageOf({ title, description, address, image, jsonLd, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:url" content="${esc(address)}" />
  <meta property="og:site_name" content="Cellarion" />
  <meta name="twitter:card" content="summary" />
  <link rel="canonical" href="${esc(address)}" />
${hreflangLinks(address)}
  <script type="application/ld+json">${serializeJsonLd({ '@context': 'https://schema.org', '@graph': jsonLd })}</script>
</head>
<body>
${body}
  <footer>
    <p><a href="${esc(SITE_URL)}">Cellarion</a> — your wine cellar, beautifully organised.</p>
  </footer>
</body>
</html>`;
}

const breadcrumbs = (...steps) => ({
  '@type': 'BreadcrumbList',
  itemListElement: [['Cellarion', SITE_URL], ...steps].map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
});

const send = (res, html) => res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600', Vary: 'User-Agent' }).send(html);
const gone = (res) => res.status(404).send('Not found');

const router = express.Router();
router.use('/add-ons', ogLimiter, (req, res, next) => (isOpen('addOns') ? next() : gone(res)));

// GET /og/add-ons — nginx sends crawlers here for /add-ons.
router.get('/add-ons', asyncHandler(async (req, res) => {
  const addOns = (await listDirectory()).addOns.map(inEnglish);
  const address = `${SITE_URL}/add-ons`;
  const items = addOns.map((addOn) => `<li><a href="${esc(addressOf(addOn))}"><strong>${esc(addOn.name)}</strong></a> by ${esc(addOn.operator)}${addOn.comingSoon ? ` (${SOON})` : ''}<br/>${esc(addOn.purpose)}</li>`);
  send(res, pageOf({
    title: LIST_TITLE, description: LIST_TEXT, address, image: `${SITE_URL}/cellarion-logo.jpg`,
    jsonLd: [
      {
        '@type': 'CollectionPage', name: LIST_TITLE, description: LIST_TEXT, url: address, isPartOf: { '@type': 'WebSite', '@id': `${SITE_URL}/#website` },
        mainEntity: { '@type': 'ItemList', numberOfItems: addOns.length, itemListElement: addOns.map((addOn, i) => ({ '@type': 'ListItem', position: i + 1, url: addressOf(addOn), name: addOn.name })) },
      },
      breadcrumbs(['Add-ons', address]),
    ],
    body: `  <main>
    <h1>${esc(LIST_TITLE)}</h1>
    <p>${esc(LIST_TEXT)}</p>
    <ul>${items.join('')}</ul>
  </main>`,
  }));
}));

// GET /og/add-ons/:slug — nginx sends crawlers here for /add-ons/<slug>.
router.get('/add-ons/:slug', asyncHandler(async (req, res) => {
  const { addOn: found } = await directoryPage(req.params.slug);
  if (!found) return gone(res);
  const addOn = inEnglish(found);
  const address = addressOf(addOn);
  const title = `${addOn.name}: an add-on for Cellarion`;
  const pictures = addOn.pictures.map(absolute);
  const logo = absolute(addOn.logoUrl);
  return send(res, pageOf({
    title, description: addOn.purpose, address, image: logo || `${SITE_URL}/cellarion-logo.jpg`,
    jsonLd: [
      {
        '@type': 'SoftwareApplication', name: addOn.name, description: addOn.purpose, url: address, applicationCategory: 'LifestyleApplication', operatingSystem: platformsOf(addOn),
        ...(logo ? { image: logo } : {}), ...(pictures.length ? { screenshot: pictures } : {}),
        author: { '@type': 'Organization', name: addOn.operator, url: addOn.website },
        // Nothing is on offer before it is out.
        ...(addOn.isFree && !addOn.comingSoon ? { offers: { '@type': 'Offer', price: 0, priceCurrency: 'EUR' } } : {}),
      },
      breadcrumbs(['Add-ons', `${SITE_URL}/add-ons`], [addOn.name, address]),
    ],
    body: `  <nav><a href="${esc(SITE_URL)}">Cellarion</a> / <a href="${esc(SITE_URL)}/add-ons">Add-ons</a> / ${esc(addOn.name)}</nav>
  <main>
    <h1>${esc(addOn.name)}</h1>
    <p>by ${esc(addOn.operator)}. ${esc(platformsOf(addOn))}. ${esc(addOn.isFree ? 'Free' : addOn.cost)}.${addOn.comingSoon ? ' Coming soon.' : ''}</p>
    <p>${esc(addOn.purpose)}</p>
    ${addOn.about.split(/\n+/).filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join('\n    ')}
    ${pictures.map((picture, i) => `<img src="${esc(picture)}" alt="${esc(`Picture ${i + 1} of ${addOn.name}`)}" />`).join('\n    ')}
    <p>${addOn.getUrl ? `${theirLink(addOn.getUrl, `Get ${addOn.name}`)} · ` : ''}${theirLink(addOn.website, 'Website')} · ${theirLink(addOn.privacyUrl, 'Privacy policy')}</p>
  </main>`,
  }));
}));

module.exports = router;
