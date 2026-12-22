import { Helmet } from 'react-helmet-async';
import { SHIPPED_CODES } from 'virtual:locale-coverage';
import SITE_URL from '../config/siteUrl';
import './PrivacyPolicy.css';

function PrivacyPolicy() {
  return (
    <div className="privacy-page">
      <Helmet>
        <title>Privacy Policy — Cellarion</title>
        <meta name="description" content="Cellarion privacy policy. Learn how we collect, use, and protect your personal data under GDPR." />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="Privacy Policy — Cellarion" />
        <meta property="og:description" content="Cellarion privacy policy. Learn how we collect, use, and protect your personal data under GDPR." />
        <meta property="og:url" content={`${SITE_URL}/privacy`} />
        <link rel="canonical" href={`${SITE_URL}/privacy`} />
        {SHIPPED_CODES.map((code) => (
          <link key={code} rel="alternate" hrefLang={code} href={`${SITE_URL}/privacy`} />
        ))}
        <link rel="alternate" hrefLang="x-default" href={`${SITE_URL}/privacy`} />
      </Helmet>
      <div className="privacy-container">
        <h1>Privacy Policy</h1>
        <p className="privacy-updated">Last updated: 22 December 2026 — Version 2026-12-22</p>

        <p>
          Cellarion ("we", "us", or "our") operates the Cellarion wine cellar management
          service available at <a href="https://cellarion.app">cellarion.app</a> and via the
          Cellarion Android app. This policy explains what data we collect, why we collect it,
          how we share it, and how you can exercise your rights under the EU General Data
          Protection Regulation (GDPR) and other applicable data protection laws.
        </p>

        <h2>1. Data controller</h2>
        <p>
          Cellarion is run by Johan Eklund, an individual based in Sweden, who is the data
          controller responsible for your personal data. You can contact us at{' '}
          <a href="mailto:privacy@cellarion.app">privacy@cellarion.app</a> for any
          data protection queries.
        </p>

        <h2>2. Legal basis for processing</h2>
        <ul>
          <li><strong>Contract performance (Art. 6(1)(b) GDPR):</strong> processing your account data, cellar data, and preferences is necessary to provide the Cellarion service you signed up for.</li>
          <li><strong>Consent (Art. 6(1)(a) GDPR):</strong> we process your data for optional features (email notifications you turn on yourself, such as forum replies and mentions, label and receipt scanning via AI, connecting an external AI assistant) only with your explicit consent, which you can withdraw at any time.</li>
          <li><strong>Legitimate interest (Art. 6(1)(f) GDPR):</strong> we maintain activity logs and security measures to protect the service and its users; we email members who own a wine a curator's question about it, so the shared wine registry stays accurate; and we email you about your own cellar (drink-window alerts, and one note two days after you join), so the cellar you set up stays useful to you (see section 4; you can object at any time, see section 8); and we email you before we delete an account nobody has used for a long time, so it is never deleted without warning (see section 7).</li>
        </ul>

        <h2>3. Data we collect</h2>
        <ul>
          <li><strong>Account information:</strong> email address, username, and password (stored as a bcrypt hash — we never store your plain-text password).</li>
          <li><strong>When you last used Cellarion:</strong> the date (a day, no time) you last signed in, used the app, or had an API token or a connected AI assistant act for you. It is kept only to find accounts nobody uses any more (see section 7), is part of your data export, and is deleted with your account. While an unused account is on its way to deletion, when we emailed you about it and the date we gave are kept with it too.</li>
          <li><strong>Profile information:</strong> optional display name, bio, and profile visibility preference.</li>
          <li><strong>Cellar data:</strong> bottles, cellars, racks, tasting notes, ratings, purchase information, and wine images you add to your account.</li>
          <li><strong>Community / forum data:</strong> discussions and replies you post, reactions you add to other users' replies, threads you subscribe to ("watch"), and read-state markers tracking which threads you've opened (used to drive the unread indicator).</li>
          <li><strong>Activity logs:</strong> actions you take in the app (e.g. adding a bottle, logging in) are logged with your user ID, IP address, and browser user-agent for security and service maintenance purposes.</li>
          <li><strong>Consent records:</strong> timestamps of when you accepted this privacy policy and consented to data processing.</li>
          <li><strong>How you found Cellarion:</strong> when you create an account we record, once, where your visit came from — the name of the referring website (for example reddit.com, never the full address), any campaign tags on the link you arrived through (such as <code>utm_source</code>), and which section of the site you landed on. It is used only to see which channels bring people who find Cellarion useful, is included in your data export, and is deleted with your account.</li>
          <li><strong>AI-connector records:</strong> if you connect an AI assistant (see section 5), we store the connection's metadata (name, permission scopes, a hashed credential — never the plain token — and last-used time) and an action log of what the assistant did in your account (which tool ran, what changed, and the undo snapshot).</li>
        </ul>

        <h2>4. How we use your data</h2>
        <ul>
          <li>To provide and operate the Cellarion service, including authentication and cellar management.</li>
          <li>To tell you when bottles in your cellar reach their best (drink-window alerts). They appear in the app, and by push and email when those are on: for accounts created since this version of the policy both start on, and older accounts keep the settings they had. You get at most one drink-window email a week. Other notifications are sent only if you turn them on.</li>
          <li>To check in once after you join. Two days after you create an account, if you have not been back since your first day, we send one email: what is in your cellar and which bottles are ready to drink, or, if it is still empty, how to add a first bottle, with a link to delete your account if Cellarion is not for you. It is sent once, never if you unsubscribed from all email, and when it was sent is part of your data export.</li>
          <li>To process bottle label images for wine identification (when you use the label scanning feature).</li>
          <li>To recognise wines by their barcode. When the camera reads a bottle's barcode while you add it, the barcode is saved on that bottle (it is part of your data export and is deleted with the bottle). A barcode is a product code, not information about you, so it is also kept on the wine in the shared registry, without any link to you or your bottle: when another member scans it, the wine is found, also after your bottle is gone. Only the wine is shown, never whose bottle the barcode came from. The barcode is read on your device; no camera image is sent for it.</li>
          <li>To read the wines on a receipt, order confirmation or invoice you choose to scan when importing bottles. The wines, prices, shop and date you then import are kept as part of those bottles; names, addresses, member numbers and card details on the document are never copied to them. While receipt scanning is in beta, we also keep the scanned receipt (photos with their location data removed, or the PDF) and what was read from it for 5 days, so we can fix reading mistakes. Only Cellarion's administrators can see it. While it is kept, what was read from it is part of your data export. It is deleted automatically after 5 days, and at once if you delete your account.</li>
          <li>To answer support requests you send us, in the app and by email. Each emailed answer has a link that stops these emails, and you can also turn them off in Settings.</li>
          <li>To ask you about a wine you own. When our curators check the shared record of a wine and need something only its label can tell them, they can ask the members who have (or had) a bottle of it. The question reaches you in the app and by email — at most one such email a day, and never if you unsubscribed from all email. Answering is up to you, and an answer only helps correct the shared wine record: your own bottle, notes and ratings do not change. A question, or the curators' reply to your answer, can name another wine that your bottle may be instead; so can the answer to a fix you suggested for a wine's record, when the fix was not applied. Whether to move your bottle to that wine is up to you, and nothing is moved for you. If your bottle is moved there, the date and the wine are noted with the question, so the curators can see that it is settled. The question, your answer, the wine that was named, the date and the wine of such a move, and when the question was emailed to you are part of your data export and are deleted with your account. Each of these emails has a link that stops them, and you can also turn them off in Settings.</li>
          <li>To maintain security, prevent abuse, and investigate incidents via activity logs.</li>
          <li>To operate AI-assistant connections you set up yourself (see section 5), including the action trail that lets you review and undo changes a connected assistant made.</li>
        </ul>

        <h2>5. Data sharing and sub-processors</h2>
        <p>
          We do not sell, rent, or share your personal data with third parties for marketing
          purposes. Your cellar data is private by default and is only visible to you and
          anyone you explicitly share a cellar with.
        </p>
        <p>We use the following third-party services (sub-processors) to operate Cellarion:</p>
        <table className="privacy-table">
          <thead>
            <tr>
              <th>Service</th>
              <th>Purpose</th>
              <th>Data shared</th>
              <th>Location</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Scaleway (Transactional Email)</td>
              <td>Transactional email delivery</td>
              <td>Email address, username, bottle names (in digest emails), the wine and the curator's question (in emails asking about a wine you own), the name of your API token and the parts of the API it used (in notices about API changes), and the date your account was last used and how many bottles it holds (in notices before an unused account is deleted)</td>
              <td>EU (France)</td>
            </tr>
            <tr>
              <td>Mailgun</td>
              <td>Our previous email provider. Until 31 December 2026 we may switch back to it if email through Scaleway fails; after that date it is no longer used</td>
              <td>The same as Scaleway, and only while it sends our email</td>
              <td>US/EU</td>
            </tr>
            <tr>
              <td>Anthropic (Claude API)</td>
              <td>Wine label and receipt scanning, and AI cellar chat</td>
              <td>Bottle label images, images or PDFs of receipts you scan, wine metadata, chat messages</td>
              <td>US</td>
            </tr>
            <tr>
              <td>Voyage AI</td>
              <td>Text embeddings that power AI cellar chat / similarity search</td>
              <td>Chat query text and wine metadata</td>
              <td>US</td>
            </tr>
            <tr>
              <td>Stripe</td>
              <td>Subscription billing and payment processing</td>
              <td>Email, name, and payment details (entered with and stored by Stripe)</td>
              <td>US/EU</td>
            </tr>
            <tr>
              <td>Cloudflare</td>
              <td>CDN, DNS, and DDoS / bot protection for cellarion.app</td>
              <td>IP address and request metadata for traffic reaching the site</td>
              <td>Global (EU/US)</td>
            </tr>
            <tr>
              <td>Google (Sign in with Google)</td>
              <td>Optional single sign-on — used only if you choose to sign in with your Google account</td>
              <td>The e-mail address, name and account identifier of the Google account you sign in with; Google separately learns that you signed in to Cellarion</td>
              <td>US</td>
            </tr>
            <tr>
              <td>Hetzner</td>
              <td>Server hosting for cellarion.app, and storage for the primary encrypted backup</td>
              <td>Everything the service holds: your account, cellars, bottles and uploaded images</td>
              <td>EU</td>
            </tr>
            <tr>
              <td>Backblaze</td>
              <td>Second, off-site copy of the encrypted backup, so that losing one provider cannot lose your data</td>
              <td>Encrypted backup archives only — the data is encrypted on our server before it is sent, and Backblaze cannot read it</td>
              <td>EU (Amsterdam)</td>
            </tr>
          </tbody>
        </table>
        <p>
          The following components run on Cellarion's own infrastructure and are not third-party
          sub-processors: <strong>Meilisearch</strong> (wine search), <strong>rembg</strong>
          (image background removal), and <strong>Umami</strong> (privacy-friendly, cookieless usage analytics). Self-hosted
          Cellarion instances run all of these themselves; the hosted cellarion.app additionally
          uses Stripe, Voyage AI, Cloudflare and Google sign-in as noted above. The site's fonts are
          served from our own server, and currency exchange rates are fetched by our server once a
          day — your browser does not contact those providers.
        </p>

        <h3>AI assistants you connect (MCP)</h3>
        <p>
          Cellarion lets you connect an AI assistant of your choice (for example Claude or
          ChatGPT) to your cellar via the Model Context Protocol (MCP), using a personal
          access token or an authorization you approve on a consent screen. This feature is
          entirely opt-in: no data flows to any AI assistant until you connect one yourself.
        </p>
        <ul>
          <li><strong>What is shared:</strong> when your assistant queries Cellarion on your behalf, the data those requests return (bottles, cellars, tasting notes, statistics) is processed by that assistant's provider under <em>that provider's</em> privacy policy — so choose a provider you trust. Depending on your choice, this can involve a transfer outside the EU/EEA that you initiate.</li>
          <li><strong>Who the assistant acts for:</strong> a connected assistant acts on your instructions, as your agent. Unlike the sub-processors listed above, its provider is chosen and engaged by you, not by Cellarion.</li>
          <li><strong>Your controls:</strong> access is limited to the permission scopes you grant (read / consume / write / climate), every action the assistant takes is recorded in an activity trail you can review in the app, consequential changes require confirmation and are reversible, and you can revoke a connection at any time in Settings with immediate effect.</li>
          <li><strong>Anonymous public tools:</strong> Cellarion also offers a public MCP endpoint that serves only shared, non-personal wine knowledge (wine facts, drink windows, guides). It requires no account and processes no personal data beyond standard rate-limiting metadata.</li>
        </ul>

        <h2>6. Data security</h2>
        <p>
          All data is transmitted over HTTPS. Passwords are hashed with bcrypt (10 salt rounds)
          and never stored in plain text. Authentication uses short-lived JWT access tokens (15 minutes)
          and secure, httpOnly refresh token cookies.
        </p>
        <p>
          Being specific about storage, because vague wording here helps nobody: our
          servers are in the EU (Finland), and neither the database nor any internal
          service is reachable from the internet — only the web front end is exposed.
          Backups are encrypted on our own server, with a key only we hold, before
          they are sent anywhere; they are then kept in two separate EU locations, so
          that losing one provider cannot lose your data and neither provider can read
          what it stores. The database volume itself is not
          currently encrypted at rest; we are changing that. If that matters for your
          situation, Cellarion is open source and can be self-hosted on infrastructure
          you control.
        </p>

        <h2>7. Data retention</h2>
        <ul>
          <li><strong>Account data:</strong> retained for as long as your account is active, which means used: signing in, using the app, or an API token or connected AI assistant acting for you all count. An account nobody has used for 24 months is deleted with everything in it, the same way as when you delete it yourself; for an account that never held a bottle, a wishlist entry or a journal entry, that is 12 months. We email your confirmed address 30 days and again 7 days before, with the date, and signing in once before then keeps the account; an account whose address was never confirmed cannot be signed in to, and gets no email. We started recording when accounts are used in November 2026, so no account is deleted for this reason before November 2027. Not deleted for this reason: an account with an active supporter subscription, and the account of someone whose shared cellar another member still uses.</li>
          <li><strong>Activity logs:</strong> automatically deleted after 90 days.</li>
          <li><strong>AI-connector action log:</strong> automatically deleted after 90 days. The connection itself (token metadata) remains until you revoke it or delete your account.</li>
          <li><strong>Deleted cellars/racks:</strong> soft-deleted and permanently removed after 30 days.</li>
          <li><strong>Import records:</strong> when you import a cellar file, we keep a record of the wine rows it contained — producer, wine name, vintage, region, grapes and the like — for 30 days, so we can diagnose an import problem you report afterwards. Prices, purchase details, notes and ratings are <em>not</em> kept in this record. It is included in your data export, deleted with the cellar it belongs to, and expires automatically.</li>
          <li><strong>Account deletion:</strong> when you request account deletion, there is a 7-day cooling-off period. After that, your personal data (account, cellar, bottles, journal, settings, forum reactions, thread subscriptions, read-state markers, reports) is permanently and irreversibly deleted.</li>
          <li><strong>Forum content (discussions and replies):</strong> to preserve multi-party conversations for other users, your forum posts are <em>anonymised</em> rather than hard-deleted — your authorship is replaced with "[Deleted user]" and the personal-data link is severed (GDPR Art. 17 compliant). The post text remains visible. If you need a specific post fully removed, contact support before requesting account deletion.</li>
          <li><strong>Bottle photos approved as public:</strong> a photo of your bottle that we have approved as a public wine picture is part of the shared registry — other members see it on their own bottles of that wine and on the wine's page. Like forum content, it is <em>anonymised</em> rather than deleted when your account is deleted: your name is removed and the photo stays. Photos that were never approved as public, and every label scan, are deleted with your account. If you want an approved photo gone too, delete it from your bottle before requesting account deletion, or contact support.</li>
          <li><strong>Offline sync records:</strong> when a change you made offline is sent (see "Offline mode" below), the server keeps the outcome of that one request for 8 days, so a change resent after a dropped connection is applied only once. The records are then deleted automatically, and with your account.</li>
          <li><strong>Backups:</strong> encrypted snapshots are kept on a rolling schedule — seven daily, four weekly and six monthly. Anything you delete is gone from the live service straight away, and then ages out of the backups as those snapshots rotate, within six months at the outside. Backups exist only to bring the service back after a failure; they are never browsed, and never used to answer questions about an individual account.</li>
        </ul>

        <h2>8. Your rights (GDPR)</h2>
        <p>Under the GDPR, you have the following rights regarding your personal data:</p>
        <ul>
          <li><strong>Right of access (Art. 15):</strong> you can view all your data within the app at any time. You can also download a complete export of your data from Settings.</li>
          <li><strong>Right to rectification (Art. 16):</strong> you can update your profile, preferences, and cellar data at any time.</li>
          <li><strong>Right to erasure (Art. 17):</strong> you can delete your account and all associated personal data from Settings. Deletion takes effect after a 7-day cooling-off period, and removes your data from the live service at once; encrypted backup copies then age out within six months (see Data retention). Forum posts are anonymised rather than hard-deleted (your authorship is severed) so other users' conversations stay intact; contact support if you need specific posts fully removed.</li>
          <li><strong>Right to data portability (Art. 20):</strong> you can export all your data as JSON from Settings at any time.</li>
          <li><strong>Right to restrict processing (Art. 18):</strong> you can disable all notifications and set your profile to private to restrict how your data is used.</li>
          <li><strong>Right to object (Art. 21):</strong> you can opt out of all email and push notifications in Settings, or use the one-click unsubscribe link in our emails. Emailed answers to your support requests, emailed questions about a wine you own, and drink-window emails also carry a link that stops only those emails. A few emails are about your account itself and are sent even after you unsubscribe: the ones you ask for (confirming your email address, resetting your password), a security alert when your account is locked after failed sign-ins, the one thank-you when you start supporting Cellarion, and the two notices before an unused account is deleted (see Data retention).</li>
          <li><strong>Right to withdraw consent (Art. 7):</strong> you can withdraw consent for optional data processing at any time by disabling the relevant features, revoking a connected AI assistant in Settings, or deleting your account.</li>
        </ul>
        <p>
          To exercise any of these rights or if you have concerns about our data practices,
          contact us at <a href="mailto:privacy@cellarion.app">privacy@cellarion.app</a>.
          We will respond to your request within 30 days.
        </p>

        <h2>9. Cookies</h2>
        <p>
          Cellarion uses a single httpOnly authentication cookie to keep you logged in. Between
          signing up and confirming your email address there is one more: a short-lived httpOnly
          cookie that lets the confirmation link sign you in on the browser you signed up with. It
          holds only a random code tied to your new account, and is removed when you confirm your
          address or sign in or out on that browser, and after 7 days at the latest.
          These cookies are strictly necessary for the service to function and do not require
          separate consent. On the hosted cellarion.app, Cloudflare may also set a strictly-necessary
          security cookie to distinguish humans from bots. No tracking, analytics, or advertising
          cookies are used (our Umami analytics is cookieless). Besides page views, Umami counts a few
          anonymous actions — for example that an account was created, a bottle added or an import
          finished — as numbers and categories only, never your name, email or what is in your cellar.
          If you sign up with Google or another single sign-on provider, where your visit came from (see
          section 3) is kept in your browser's session storage for that one round trip to the provider
          and removed when you return.
        </p>
        <h3>Offline mode (storage on your device)</h3>
        <p>
          If you turn on offline mode — the installed app asks you once; anywhere, it is in Settings — a copy of your cellars, racks and bottles — including
          cellars shared with you — and small photos of those bottles are kept in your browser's storage
          on that device, so the app works without a connection. Changes you make offline are kept there
          too until they are sent. This copy is only on your device: it is never sent anywhere else, and it
          is deleted when you log out or turn offline mode off. Turn it off on a shared or borrowed computer.
        </p>

        <h2>10. International data transfers</h2>
        <p>
          Some of our sub-processors (Anthropic, Voyage AI, Stripe, Cloudflare, Google, and Mailgun
          while it remains our fallback email provider) are based in
          or route traffic through the United States. Where personal data is transferred outside the
          EU/EEA, we ensure appropriate safeguards are in place, such as Standard Contractual Clauses
          (SCCs) or the EU-US Data Privacy Framework.
        </p>

        <h2>11. Changes to this policy</h2>
        <p>
          We may update this policy from time to time. If we make material changes, we will
          notify registered users via email or in-app notification. The version number and
          date at the top of this page indicate the most recent revision.
        </p>

        <h2>12. Contact</h2>
        <p>
          If you have questions about this policy, your data, or wish to file a complaint,
          contact us at{' '}
          <a href="mailto:privacy@cellarion.app">privacy@cellarion.app</a>.
        </p>
        <p>
          You also have the right to lodge a complaint with your local data protection
          supervisory authority.
        </p>
      </div>
    </div>
  );
}

export default PrivacyPolicy;
