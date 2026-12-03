import { Helmet } from 'react-helmet-async';
import { SHIPPED_CODES } from 'virtual:locale-coverage';
import SITE_URL from '../config/siteUrl';
import './PrivacyPolicy.css';

// Registry Data Terms. The code is AGPL; the shared registry is a database
// with two layers. The open layer (each wine's identity, its description and
// its published public values) is open data under the ODbL; the rest (drink
// windows, structured tasting profiles, sommelier notes, ratings) is not.
// Label photos sit between: not open data, but an app may show a wine's photo
// next to that wine, credited, because members gave them to be published as
// part of the registry. This page says so in plain language: house rules for an open-source
// project, not a contract drafted by counsel. The mechanics it describes
// (per-reader budgets, terms-bound keys) are what actually holds. Reuses the
// privacy page's layout so the two legal pages read as one set.
function RegistryTerms() {
  return (
    <div className="privacy-page">
      <Helmet>
        <title>Registry Data Terms — Cellarion</title>
        <meta name="description" content="Terms for using Cellarion's shared wine registry: wine identities and descriptions are open data under the ODbL; drink windows and the rest are for use through the app and its documented interfaces." />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="Registry Data Terms — Cellarion" />
        <meta property="og:description" content="Terms for using Cellarion's shared wine registry." />
        <meta property="og:url" content={`${SITE_URL}/terms`} />
        <link rel="canonical" href={`${SITE_URL}/terms`} />
        {SHIPPED_CODES.map((code) => (
          <link key={code} rel="alternate" hrefLang={code} href={`${SITE_URL}/terms`} />
        ))}
        <link rel="alternate" hrefLang="x-default" href={`${SITE_URL}/terms`} />
      </Helmet>
      <div className="privacy-container">
        <h1>Registry Data Terms</h1>
        <p className="privacy-updated">Version 2026-12</p>

        <p>
          Cellarion's code is open source under the AGPL-3.0 licence. The <strong>shared wine
          registry</strong> is a database of wines, tasting profiles, drink windows, sommelier
          notes and community-contributed values, built and verified over time by Cellarion and
          its members. Part of it, the <strong>open layer</strong> in section 2, is open data
          that anyone may use and share under an open licence. The rest is not. These terms say
          how each may be used. They apply to everyone who reads the registry, whether through
          the app, the public wine pages, the API, the Registry API, the MCP endpoints, or a
          self-hosted installation connected to cellarion.app.
        </p>

        <h2>1. What you may do</h2>
        <ul>
          <li>Read, search and use registry content for your own cellar and your own wine questions, through the app and its documented interfaces.</li>
          <li>Quote and cite individual wines, with a link to their page on cellarion.app, in articles, forums, and answers an AI assistant gives on your behalf.</li>
          <li>Export your own cellar, including the identity of the wines in it, in any format the app offers. That is your data and it always leaves with you.</li>
          <li>Connect a self-hosted Cellarion to the registry with a Registry Bridge key, look up the wines your users add, and cache those wines locally for that installation.</li>
          <li>Build an app or a service on the registry with a Registry API app key: look up the wines your users add, store them, and show them and their photos, as section 2 sets out.</li>
          <li>Crawl the public wine pages as a search engine or an AI developer, following robots.txt, to index them and to let your models learn from what they show.</li>
        </ul>

        <h2>2. The open layer</h2>
        <p>
          The identity of each wine, its description and its published public values are open
          data. You may use, store, adapt and share them, also commercially, under these
          licences:
        </p>
        <ul>
          <li><strong>What it holds:</strong> each wine's name, producer, appellation, region, country, grapes, type, colour, classifications, label sweetness term and sweetness style; its registry id and the address of its page; its description and style sentence as its public page shows them; and its published public values, such as the alcohol level.</li>
          <li><strong>Licence:</strong> the <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">Open Database License 1.0</a> (ODbL) for the database, and the <a href="https://opendatacommons.org/licenses/dbcl/1-0/" target="_blank" rel="noopener noreferrer">Database Contents License 1.0</a> for its individual contents.</li>
          <li><strong>Attribution:</strong> where you use it publicly, show &ldquo;Wine data from the Cellarion registry (cellarion.app), ODbL&rdquo;. Where you show a single wine and have room for a link, link it to its page on cellarion.app.</li>
          <li><strong>Share-alike:</strong> if you publicly use an adapted version of the open layer, or a database built from it, you share that database under the ODbL too.</li>
          <li><strong>LWIN codes</strong> that come with a wine are published by Liv-ex under <a href="https://www.liv-ex.com/lwin-creative-commons-licence/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. They stay under that licence: credit Liv-ex when you use them.</li>
          <li><strong>Not in the open layer:</strong> drink windows, structured tasting profiles (body, tannin, flavours, food pairings), sommelier notes, community ratings, and the registry's internal records. They stay under the rest of these terms. Label photos have a rule of their own, below.</li>
          <li><strong>Label photos</strong> are not open data, but you may show them. Where a wine comes with a photo, you may display it next to that wine, loaded from cellarion.app or kept for that purpose, with the credit &ldquo;Photo: Cellarion registry&rdquo;. Do not collect the photos into a set of your own, or show them apart from their wine. A photo shows the producer's label, whose design and marks belong to the producer.</li>
        </ul>
        <p>
          The licences say what you may do with the open layer once you have it. Section 4 says
          how you may fetch it: through the public wine pages, the Registry API with an app key,
          or a Registry Bridge key, within their limits.
        </p>

        <h2>3. What you may not do</h2>
        <ul>
          <li>Copy the registry, or a substantial part of it, to keep or republish it, by any means: crawling the wine pages, paging the API or the taxonomy listings, walking the similar-wines graph, scripting the MCP endpoints, or pooling keys or accounts. Two things are not copying in this sense: crawling the public pages to index them or to train a model (section 1), and keeping and sharing the open layer under its licence (section 2) after fetching it within the limits.</li>
          <li>Mirror, redistribute, sell or sublicense registry content outside the open layer, apart from showing photos as section 2 allows, or build another database, product or dataset from it.</li>
          <li>Use the API, the Registry API, the MCP endpoints, a key or a member account to gather training or evaluation material for machine-learning models. They are for answering people's questions about wine and for the wines your users add.</li>
          <li>Circumvent reading budgets, rate limits, key quotas or the distinction between what anonymous and signed-in readers receive.</li>
        </ul>

        <h2>4. Automated access</h2>
        <p>
          Machines are welcome through the documented interfaces: the public wine pages for
          search engines and AI crawlers (which may index them and train models on what they
          show), the public MCP endpoint for AI assistants, the API, the Registry API for apps,
          and the Registry Bridge for connected installations. Each carries reading budgets
          sized far above what one person or one app's users need. Anonymous reads are counted
          per address per day and refused past the daily limit; signed-in reads are counted and
          reviewed. Registry Bridge keys and Registry API app keys are issued to accounts that
          accept these terms, carry quotas, and may be revoked when a key is used to copy rather
          than to look up.
        </p>

        <h2>5. Contributions</h2>
        <p>
          When you suggest a wine, propose a correction, contribute a value such as an alcohol
          level, write a sommelier note, or upload a label image, you grant Cellarion a
          perpetual, worldwide, royalty-free licence to use, adapt and publish that contribution
          as part of the registry, including under the open licences in section 2 where it
          belongs to the open layer, and you confirm you have the right to give it. Contributors
          are credited in the app. Your bottles, notes and ratings are never part of the
          registry and stay yours.
        </p>

        <h2>6. Our rights</h2>
        <p>
          Cellarion holds copyright in the registry's original text and images, and the
          database right under Directive 96/9/EC on the registry as a whole, reflecting the
          substantial investment in obtaining, verifying and presenting its contents. The
          registry also contains marker entries that identify copies. We reserve these rights,
          except as section 2 licenses the open layer and lets photos be shown.
        </p>

        <h2>7. Enforcement</h2>
        <p>
          Reading past the limits stops working, and keys or accounts used for copying are
          revoked. If a copy of the registry beyond the open layer turns up elsewhere, or a copy
          of the open layer that does not follow its licence, we will ask for it to be taken
          down and reserve our rights. None of this applies to a person using the app for their
          own wine, which is what everything here is for.
        </p>

        <h2>8. Changes and contact</h2>
        <p>
          We may update these terms; the version and date at the top change when we do, and
          material changes are announced in the app. Questions go to{' '}
          <a href="mailto:support@cellarion.app">support@cellarion.app</a>. Personal data is
          covered separately by the <a href="/privacy">Privacy Policy</a>.
        </p>
      </div>
    </div>
  );
}

export default RegistryTerms;
