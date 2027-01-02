import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { SHIPPED_CODES } from 'virtual:locale-coverage';
import { policyChanges } from '../config/policyChanges';
import SITE_URL from '../config/siteUrl';
import './PrivacyPolicy.css';

function PrivacyPolicy() {
  // A link may lead to one part (/privacy#tastings, from the page a guest joins
  // on). The browser looks for it before this page is loaded, so it is done here.
  const { hash } = useLocation();
  const { t } = useTranslation();
  const [latest, ...earlier] = policyChanges(t);
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [hash]);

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
        <p className="privacy-updated">Last updated: 2 January 2027 — Version 2027-01-02</p>

        <section className="privacy-changes" aria-labelledby="changes">
          <h2 id="changes">{t('policyChanges.title', 'What is new in this version')}</h2>
          <ul>{latest.items.map((item) => <li key={item}>{item}</li>)}</ul>
          <details>
            <summary>{t('policyChanges.earlier', 'Earlier changes')}</summary>
            {earlier.map(({ version, items }) => (
              <div key={version}>
                <h3>{version}</h3>
                <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
              </div>
            ))}
          </details>
        </section>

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
          <li><strong>Contract performance (Art. 6(1)(b) GDPR):</strong> processing your account data, cellar data, preferences, the tastings and tasting groups you host or take part in, and an add-on you build and register is necessary to provide the Cellarion service you signed up for. If you join a tasting as a guest, without an account, keeping your name and what you enter is necessary to give you the tasting you asked to join.</li>
          <li><strong>Consent (Art. 6(1)(a) GDPR):</strong> we process your data for optional features (email notifications you turn on yourself, such as forum replies and mentions, label and receipt scanning via AI, connecting an external AI assistant or an add-on) only with your explicit consent, which you can withdraw at any time.</li>
          <li><strong>Legitimate interest (Art. 6(1)(f) GDPR):</strong> we maintain activity logs and security measures to protect the service and its users; we count how much each add-on asks for and which wines of the shared registry each visitor is shown, to find misuse and copying; we email members who own a wine a curator's question about it, so the shared wine registry stays accurate; and we email you about your own cellar (drink-window alerts, and one note two days after you join), so the cellar you set up stays useful to you (see section 4; you can object at any time, see section 8); and we email you before we delete an account nobody has used for a long time, so it is never deleted without warning (see section 7).</li>
          <li><strong>Legitimate interest in tastings (Art. 6(1)(f) GDPR):</strong> we keep what a host writes down for a person without a phone, so that person counts in the results; the host's note of who shares the cost and who has paid, so the bill can be settled; an invitation, so a host can ask a member to come; that somebody said no, left or was taken out, so they are not asked again at once or let back in by mistake; the group's figures after a person is deleted, so the results stay right for the others; a write-up its host publishes, so the host can share the evening; and a report about a write-up, so we can deal with it. You can object to all of this (see section 8).</li>
        </ul>

        <h2>3. Data we collect</h2>
        <ul>
          <li><strong>Account information:</strong> email address, username, and password (stored as a bcrypt hash — we never store your plain-text password).</li>
          <li><strong>When you last used Cellarion:</strong> the date (a day, no time) you last signed in, used the app, or had an API token or a connected AI assistant act for you. It is kept only to find accounts nobody uses any more (see section 7), is part of your data export, and is deleted with your account. While an unused account is on its way to deletion, when we emailed you about it and the date we gave are kept with it too.</li>
          <li><strong>Profile information:</strong> optional display name, bio, and profile visibility preference.</li>
          <li><strong>Cellar data:</strong> bottles, cellars, racks, tasting notes, ratings, purchase information, and wine images you add to your account.</li>
          <li><strong>Community / forum data:</strong> discussions and replies you post, reactions you add to other users' replies, threads you subscribe to ("watch"), and read-state markers tracking which threads you've opened (used to drive the unread indicator) and how far you have read in each, so that a thread opens where you stopped.</li>
          <li><strong>Activity logs:</strong> actions you take in the app (e.g. adding a bottle, logging in) are logged with your user ID, IP address, and browser user-agent for security and service maintenance purposes. If you are a guest at a tasting, the log says what was done and when, without your name, IP address or browser. If far too many requests come from one address, that address and its browser are logged, also without an account.</li>
          <li><strong>Web server log:</strong> like any website, our web server notes every request for a short time: the address of the page, the page you came from, the time, your IP address and your browser. It is used only to keep the service running and safe. The log overwrites itself as it fills up, normally within a few days.</li>
          <li><strong>Consent records:</strong> timestamps of when you accepted this privacy policy and consented to data processing.</li>
          <li><strong>How you found Cellarion:</strong> when you create an account we record, once, where your visit came from — the name of the referring website (for example reddit.com, never the full address), any campaign tags on the link you arrived through (such as <code>utm_source</code>), and which section of the site you landed on. It is used only to see which channels bring people who find Cellarion useful, is included in your data export, and is deleted with your account.</li>
          <li><strong>AI-connector records:</strong> if you connect an AI assistant (see section 5), we store the connection's metadata (name, permission scopes, a hashed credential — never the plain token — and last-used time) and an action log of what the assistant did in your account (which tool ran, what changed, and the undo snapshot).</li>
          <li><strong>Wines you look at:</strong> for 14 days we keep which wines of the shared registry were shown to you on each day, also when an add-on or an AI assistant asked for you. Without an account, this is kept with your IP address. We use it only to find somebody who copies the registry.</li>
          <li><strong>Add-on records:</strong> if you connect an add-on (see section 5), we store what you allowed and when, what the add-on said about itself at that moment, a hashed credential (never the plain key) and when it was last used. For each day we also count how many wines it asked about and how many things it added, marked as drunk or changed for you. A bottle that an add-on added, marked as drunk or changed keeps which add-on it was.</li>
          <li><strong>Wines you tell us about:</strong> if you use an add-on to tell Cellarion about a wine it does not know, we store what was said about the wine, that you asked for it and, if you send one, a photo of the label (see section 5).</li>
          <li><strong>If you build an add-on:</strong> what you register about it, a contact address for us, and which version of the add-on rules you accepted and when.</li>
        </ul>

        <h3 id="tastings">Tastings and their guests</h3>
        <p>
          A tasting is an evening where a host and a group taste the same wines. Each person scores or
          ranks them, and can write notes, pick flavour words, fill in a tasting grid or guess what is in
          the glass. You can take part with your account, or as a guest without one.
        </p>
        <p>
          Two words matter below. When the host <strong>reveals</strong> a wine, everyone in the tasting
          sees which wine it was and what each person entered for it. When a tasting
          is <strong>closed</strong>, it is over for good: every wine is then revealed and nobody can enter
          anything more.
        </p>
        <p><strong>Joining as a guest, in short</strong></p>
        <ul>
          <li><strong>What we keep:</strong> the name you type (a nickname is fine), when you joined, what you enter about the wines and, if you bring a bottle, what you write about it. If the host shares the cost of the evening, also whether you are part of that and whether your share is paid. No email address, no phone number, no location. As for every visitor, our web server notes your IP address and browser for a few days. Our activity log notes what was done in the tasting for 90 days, without your name.</li>
          <li><strong>Why:</strong> to run the tasting you asked to join. The name is there so the others know who is who.</li>
          <li><strong>Who sees it:</strong> the people in the tasting see your name. They see what you entered for a wine when the host reveals that wine, or when the tasting closes.</li>
          <li><strong>How long:</strong> until 30 days after the tasting has closed. If the host forgets to close it, it closes by itself (see section 7). Two things stay in the tasting after that, without your name: the group's results, and a bottle you brought with what you wrote about it, but not what it cost.</li>
          <li><strong>Sooner:</strong> choose "Leave this tasting", and your name and what you entered are deleted at once. If the tasting has already started, a bottle you brought stays in it with what you wrote about it, but without your name. What it cost is deleted too, with one exception (see section 7).</li>
          <li><strong>Questions, a copy or a complaint:</strong> write to <a href="mailto:privacy@cellarion.app">privacy@cellarion.app</a>. You can also complain to the data protection authority in your country. In Sweden that is IMY (<a href="https://www.imy.se" target="_blank" rel="noopener noreferrer">imy.se</a>).</li>
        </ul>
        <p><strong>More about tastings</strong></p>
        <ul>
          <li><strong>If you take part with your account:</strong> everyone in the tasting, guests too, sees your display name (or your username if you have none), also if your profile is private. They see what you entered for a wine when the host reveals it, or when the tasting closes.</li>
          <li><strong>If the host wrote down your name:</strong> you can take part in a tasting without a phone. The host then enters your name in Cellarion and types in what you wrote on paper. You can say no at any time: ask the host or write to us, and your name and what was typed in for you are deleted. The host should tell you all this first, and the scoring sheet printed from Cellarion says it too. If you do nothing, your name and what was typed in are kept, shown and deleted in the same way as a guest's (see above).</li>
          <li><strong>Before a wine is revealed</strong> the host sees only whether you are done with it, and what they typed in themselves for people without a phone.</li>
          <li><strong>Passing it on:</strong> anyone in the tasting can pass on what they see there, your name included, for example to an AI assistant they have connected.</li>
          <li><strong>A bottle you bring:</strong> the host sees that you bring one. When the wine is revealed, everyone sees which wine it is and that you brought it. In two kinds of tasting the wine is shown earlier, without your name: an open one, where everyone knows which wine is in each glass, and a semi-blind one, where everyone sees the list of wines but not which glass is which. In an open tasting the host also sees that the bottle is yours. If you leave a tasting that has started, the bottle stays in it with what you wrote about it, but without your name, and it can be on the page the host publishes. If you leave as a member, we keep the link between the bottle and your account until the tasting closes or you delete your account.</li>
          <li><strong>What a bottle cost</strong> is shown to the others only if the price is one of the things to guess, or if the host chose to show the prices. If you bring a bottle to somebody else's tasting, only a price you type in there is used, never the one in your cellar.</li>
          <li><strong>Your journal and cellar</strong> are not changed by taking part. Two things happen only when you say so. We can save what you entered (your score or rank, note, flavour words and tasting grid) to your journal, and your score to your own bottles in the tasting. And we can mark a bottle as drunk, with your score and note on it. If you share that cellar, the others in it can read what is saved on the bottle. What you saved stays there when you leave the tasting.</li>
          <li><strong>If you host:</strong> think before you write your home address as the place. Everyone you invite, and anyone who has the join link, can see the place without joining, and also the tasting's name, your name and the date. If the tasting belongs to a group, any member of the group can join it without an invitation from you, and then sees the place too. Members you invite also see the theme, how many people and wines there are and, where the wines are known, which they are.</li>
          <li><strong>Invitations:</strong> a host can invite members. Until you accept, only the host sees that you are invited. If you say no, we remember it, so the host can see it and does not keep asking you. If the host takes you out, we remember that too, so you do not come back in through a group. All of this, and an invitation you did not answer, is deleted when the tasting closes. If nobody closes the tasting, it is deleted at the latest 45 days after the last change to the tasting or after the tasting's date, whichever is later. One thing stays longer. If you said no, gave up your seat before the results were in or were taken out, that is noted with the invitation in your notifications, so that the same host's next invitations do not notify you again so soon. The note is deleted together with the notification, after 90 days at most.</li>
          <li><strong>Notifications about tastings:</strong> the app tells you when you are invited to a tasting or a group, when a seat you waited for is yours, when the results are in and, if you host, when somebody gives up a seat. These reach your phone as push notifications only if push is on there and you have not switched off push for "@mentions" in Settings.</li>
          <li><strong>A full tasting:</strong> if every seat is taken you can wait for one. Only the host sees who is waiting. The waiting list is deleted when the results are in or the tasting closes, and otherwise 45 days after the last change to the tasting or after its date, whichever is later. When a member gives up a seat the host is told who it was; a guest is not named.</li>
          <li><strong>Sharing the cost:</strong> the host can note what the evening cost and who shares it. Once every wine is revealed, everyone who shares it sees the total, how many share it, the share of each, and whether their own is marked as paid. Only the host sees who shares it and who has paid. Cellarion moves no money and keeps no payment details.</li>
          <li><strong>Tasting groups</strong> are for members who meet again and again. You join only by accepting an invitation, and you can leave at any time. The member who runs the group, the organiser, can leave only after handing the group to another member, or can delete it. Members see each other's names, how many of the group's tastings each took part in, their totals in the guessing game, and the group's tastings with their date, host and best wines. The organiser also sees who said no to an invitation and who has not answered yet. The organiser also gets suggestions of whom to invite: members who have a seat with them at one of the group's tastings, or had one in the last 90 days. For an evening you missed, you do not see the place or anyone's scores. Guests are never part of a group.</li>
          <li><strong>A published write-up:</strong> after a tasting has closed, its host can publish a page about it: its name and date, the wines, the group's results and a text the host writes. Anyone who has the link can open it. It is not listed anywhere, and search engines are told to leave it out. We add nobody's name, but there may be one in what the host wrote, or in what the tasting is called. If the page says something about you that you do not want there, use the report button (no account needed) or write to us. The host can take the page down at any time, and so can we.</li>
          <li><strong>If you report a write-up:</strong> we keep the reason, what you write and, if you are signed in, your account. Our moderators read it; the host is not told who sent it. If many reports about the same page are already waiting, a new one may not be kept, so write to us if it is urgent. Your IP address and browser are in the activity log for 90 days.</li>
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
          to anyone you explicitly share a cellar with. An add-on or an AI assistant sees something only
          if you connect it yourself (see below). Somebody you share a cellar with can use that cellar
          with the add-ons and the AI assistants they have connected. Everyone who can edit a cellar can publish a
          wine list of it. Everyone with its link then sees the wines on it and what was chosen to
          show, including prices, what the people with access to the cellar wrote in their own data
          fields about its wines, and the notes on its bottles, whoever wrote them, until somebody
          who can edit the cellar unpublishes it. If you, or somebody you share the cellar with, put
          a bottle in a tasting, the people in it see which wine it is. The members of its tasting
          group and the readers of a page its host publishes may see that too.
        </p>
        <p>We use the following third-party services (sub-processors) to operate Cellarion:</p>
        <div className="privacy-table-frame" role="region" aria-label="Sub-processors" tabIndex={0}>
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
        </div>
        <p>
          The following components run on Cellarion's own infrastructure and are not third-party
          sub-processors: <strong>Meilisearch</strong> (wine search), <strong>rembg</strong>
          (image background removal), and <strong>Umami</strong> (privacy-friendly, cookieless usage analytics). Self-hosted
          Cellarion instances run all of these themselves; the hosted cellarion.app additionally
          uses Stripe, Voyage AI, Cloudflare and Google sign-in as noted above. The site's fonts are
          served from our own server, and currency exchange rates are fetched by our server once a
          day — your browser does not contact those providers.
        </p>

        <h3 id="add-ons">Add-ons you connect</h3>
        <p>
          An add-on is an app or a service that works together with Cellarion, for example an app that
          looks up a wine in a shop. Most add-ons are made and run by somebody else. Nothing goes to an
          add-on until you connect it yourself and allow what it asks for.
        </p>
        <ul>
          <li><strong>Who is responsible:</strong> whoever runs an add-on decides what happens with the data it receives. For that data they are the data controller, not Cellarion, and their own privacy policy applies. Before you allow anything, we show you who runs the add-on, its website and its privacy policy. An add-on can be run from a country outside the EU/EEA. If you connect such an add-on, it is you who sends your data there.</li>
          <li><strong>What every add-on gets:</strong> your username, language, currency and rating scale, and an id for you that no other add-on has. Never your email address and never your password. This is also what an add-on gets when you only use Cellarion to sign in to it.</li>
          <li><strong>What an add-on can ask for besides that.</strong> Before you connect it, you see everything it asks for. Some of it can be marked as optional: you tick that yourself, and nothing is ticked beforehand. The rest you allow together, or you do not connect the add-on. It can ask:
            <ul>
              <li>to add wines to your wishlist;</li>
              <li>to add bottles to your cellars, for which it sees the names of the cellars;</li>
              <li>to ask about wines, one or a whole list, and be told how many bottles of each you have, how they are rated, how well they fit your taste and whether they are on your wishlist;</li>
              <li>to be told which wines in your cellars are most like one it asks about, at most three, with how many you have and how they are rated;</li>
              <li>to tell Cellarion about a wine it does not know;</li>
              <li>to see a summary of your taste, which names no wine;</li>
              <li>to see your wishlist, with your notes and shop links;</li>
              <li>to see your cellars, racks and bottles, also the bottles you have drunk, and if you allow that as well, what you paid, when and where you bought it, your ratings, your notes and your own data fields;</li>
              <li>to mark a bottle as drunk;</li>
              <li>to move bottles, and to change what stands on them.</li>
            </ul>
            No add-on can delete a bottle, a rack or a cellar.
          </li>
          <li><strong>Shared cellars:</strong> a cellar that somebody shares with you counts as well, if you may change it. So an add-on you connect can see its name, and count its bottles and their ratings. If you let an add-on see your cellars, it sees every cellar that is shared with you, with what others wrote there if you allowed the notes.</li>
          <li><strong>What an add-on asks about:</strong> we use the name of the wine, or the words read from its label, to find the wine, and do not keep them. We keep the number of questions for each day, and for 14 days which wines were shown (see section 3).</li>
          <li><strong>A wine you tell us about:</strong> our curators check it, so that it can be added for everybody. They may use an AI assistant (Claude, from Anthropic) for this. They see what was said about the wine, the photo of the label, and how many members asked for it, but never who. The photo is not shown to anybody else, and we delete it at the latest a week after the wine is in Cellarion. If nobody could check the wine, everything about it is deleted 180 days after you last asked for it, unless you have added the wine to a cellar or your wishlist. We tell you when the wine is in Cellarion.</li>
          <li><strong>How you stop it:</strong> remove the add-on in Settings, under "Connected add-ons". Its access ends at once. What it added for you stays until you delete it. What it has already received is with whoever runs it. Our rules say that they must delete it when you remove the add-on, and you can ask them to.</li>
          <li><strong>When we stop it:</strong> we can stop an add-on that breaks our rules or is not safe. If you have connected it, we tell you, and why.</li>
          <li><strong>If it costs money:</strong> you pay whoever runs the add-on. Cellarion takes no part in the payment and gets no payment details.</li>
          <li><strong>Our own add-on:</strong> Déjà Bu is made by Cellarion, so for that one we are responsible. What the app itself does with your data is described at <a href="https://scan.cellarion.app/privacy">scan.cellarion.app/privacy</a>.</li>
          <li><strong>If you build an add-on:</strong> its name, what it does, who runs it, what it costs, its website and its privacy policy are shown to everybody who is asked to connect it. If you ask us to put it in the list of add-ons and we say yes, its page, with your text and pictures, is public. Your contact address is only for us. You can remove the add-on at any time, and all of this goes with it. Whoever had connected it keeps in their own records its name and what they allowed, but not who ran it.</li>
        </ul>

        <h3>AI assistants you connect (MCP)</h3>
        <p>
          Cellarion lets you connect an AI assistant of your choice (for example Claude or
          ChatGPT) to your cellar via the Model Context Protocol (MCP), using a personal
          access token or an authorization you approve on a consent screen. This feature is
          entirely opt-in: no data flows to any AI assistant until you connect one yourself.
        </p>
        <ul>
          <li><strong>What is shared:</strong> when your assistant queries Cellarion on your behalf, the data those requests return (bottles, cellars, tasting notes, statistics and, for a tasting or a tasting group you are in, the names of the people in it and what you can see about them there) is processed by that assistant's provider under <em>that provider's</em> privacy policy — so choose a provider you trust. Depending on your choice, this can involve a transfer outside the EU/EEA that you initiate.</li>
          <li><strong>Who the assistant acts for:</strong> a connected assistant acts on your instructions, as your agent. Unlike the sub-processors listed above, its provider is chosen and engaged by you, not by Cellarion.</li>
          <li><strong>Your controls:</strong> access is limited to the permission scopes you grant (read / consume / write / climate), what the assistant changes in your cellars, racks, bottles and tastings is recorded in an activity trail you can review in the app (a change to your wishlist, pick lists, profile, settings or how a photo is shown is not), consequential changes require confirmation and most can be undone (what it does in a tasting or a tasting group cannot), and you can revoke a connection at any time in Settings with immediate effect.</li>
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
          <li><strong>Account data:</strong> retained for as long as your account is active, which means used: signing in, using the app, or an API token or connected AI assistant acting for you all count. An account nobody has used for 24 months is deleted with everything in it, the same way as when you delete it yourself; for an account that never held a bottle, a wishlist entry or a journal entry and has no part in a tasting or a tasting group, that is 12 months. We email your confirmed address 30 days and again 7 days before, with the date, and signing in once before then keeps the account; an account whose address was never confirmed cannot be signed in to, and gets no email. We started recording when accounts are used in November 2026, so no account is deleted for this reason before November 2027. Not deleted for this reason: an account with an active supporter subscription, and the account of someone whose shared cellar another member still uses.</li>
          <li><strong>Tastings, guests and people the host wrote down:</strong> your name, what you entered and whether your share of the cost is paid are deleted 30 days after the tasting has closed (the deletion runs once a day). If you leave, or the host removes you, they are deleted at once. A bottle you brought to a tasting that has started stays in it with what you wrote about it, but without your name. What it cost is deleted with your name. There is one exception: if guessing the price is part of the tasting and your bottle was already revealed, its price stays, without your name, until the tasting closes, so that nobody loses the points they earned. If the host forgets to close the tasting, it closes by itself: 7 days after the last wine was revealed or, if some wines are never revealed, 45 days after the last change to the tasting or after the tasting's date, whichever is later. If you create an account and move your place to it, it is kept like a member's.</li>
          <li><strong>Tastings, members:</strong> what you entered, and whether your share of the cost is paid, have no end date of their own. They stay until you leave the tasting, the host removes you (possible until the tasting closes), the host deletes the tasting, or you delete your account. If you go, a bottle you brought to a tasting that has started stays in it with what you wrote about it and the price you gave, but without your name. If you delete your account, a tasting you host that has not started is deleted. One that has started goes to the member who has been in it longest, without the address or place you wrote for it and without what your bottles cost. If there is no other member, it is deleted.</li>
          <li><strong>Tastings, the group's results:</strong> when a tasting closes, the group's figures for each wine (such as the average, the lowest and highest score, and how many scored it or chose the same flavour word) are kept with it, without names, also after a person's name and entries are deleted. At a very small table somebody could work out one person's score from them. You have the right to object to that: write to us (see section 8).</li>
          <li><strong>Tasting groups and write-ups:</strong> your name leaves a group when you leave it or delete your account. The tastings you were in keep your name and what you entered until you leave those too. If you delete your account, a group you organise passes to the member who has been in it longest, or is deleted if there is none. An invitation to a group that you decline or do not answer is deleted after 90 days. If you leave a group or are taken out of it, we keep a note of that for 90 days, so that you are not suggested to the organiser as somebody to invite. A published write-up is deleted when its host deletes the tasting or their account. A report about one is deleted 90 days after we have dealt with it.</li>
          <li><strong>Notifications in the app:</strong> automatically deleted after 90 days.</li>
          <li><strong>Activity logs:</strong> automatically deleted after 90 days.</li>
          <li><strong>AI-connector action log:</strong> automatically deleted after 90 days. The connection itself (token metadata) remains until you revoke it or delete your account.</li>
          <li><strong>Add-ons:</strong> the key of an add-on stops working as soon as you remove the add-on. The record of what you allowed, and when, stays until you delete your account, so that we can show that you agreed to it. The daily counts are deleted after 90 days. A wine you told us about, and its photo, are deleted as section 5 says.</li>
          <li><strong>Deleted cellars/racks:</strong> soft-deleted and permanently removed after 30 days.</li>
          <li><strong>Import records:</strong> when you import a cellar file, we keep a record of the wine rows it contained — producer, wine name, vintage, region, grapes and the like — for 30 days, so we can diagnose an import problem you report afterwards. Prices, purchase details, notes and ratings are <em>not</em> kept in this record. It is included in your data export, deleted with the cellar it belongs to, and expires automatically.</li>
          <li><strong>Account deletion:</strong> when you request account deletion, there is a 7-day cooling-off period. After that, your personal data (account, cellar, bottles, journal, settings, forum reactions, thread subscriptions, read-state markers, reports) is permanently and irreversibly deleted.</li>
          <li><strong>Forum content (discussions and replies):</strong> to preserve multi-party conversations for other users, your forum posts are <em>anonymised</em> rather than hard-deleted — your authorship is replaced with "[Deleted user]" and the personal-data link is severed (GDPR Art. 17 compliant). The post text remains visible. If you need a specific post fully removed, contact support before requesting account deletion.</li>
          <li><strong>Bottle photos approved as public:</strong> a photo of your bottle that we have approved as a public wine picture is part of the shared registry — other members see it on their own bottles of that wine and on the wine's page. Like forum content, it is <em>anonymised</em> rather than deleted when your account is deleted: your name is removed and the photo stays. Photos that were never approved as public, and every label scan, are deleted with your account. If you want an approved photo gone too, delete it from your bottle before requesting account deletion, or contact support.</li>
          <li><strong>Records against adding twice:</strong> when a change you made offline is sent (see "Offline mode" below), the server keeps the outcome of that one request for 8 days, so a change resent after a dropped connection is applied only once. The same is done for what an add-on or another program adds for you. The records are then deleted automatically, and with your account.</li>
          <li><strong>Backups:</strong> encrypted snapshots are kept on a rolling schedule — seven daily, four weekly and six monthly. Anything you delete is gone from the live service straight away, and then ages out of the backups as those snapshots rotate, within six months at the outside. Backups exist only to bring the service back after a failure; they are never browsed, and never used to answer questions about an individual account.</li>
        </ul>

        <h2>8. Your rights (GDPR)</h2>
        <p>Under the GDPR, you have the following rights regarding your personal data:</p>
        <ul>
          <li><strong>Right of access (Art. 15):</strong> you can view all your data within the app at any time. You can also download a complete export of your data from Settings.</li>
          <li><strong>Right to rectification (Art. 16):</strong> you can update your profile, preferences, and cellar data at any time.</li>
          <li><strong>Right to erasure (Art. 17):</strong> you can delete your account and all associated personal data from Settings. Deletion takes effect after a 7-day cooling-off period, and removes your data from the live service at once; encrypted backup copies then age out within six months (see Data retention). Forum posts are anonymised rather than hard-deleted (your authorship is severed) so other users' conversations stay intact; contact support if you need specific posts fully removed.</li>
          <li><strong>Right to data portability (Art. 20):</strong> you can export all your data as JSON from Settings at any time.</li>
          <li><strong>Right to restrict processing (Art. 18):</strong> you can disable all notifications and set your profile to private to restrict how your data is used, or write to us and ask us to pause using it.</li>
          <li><strong>Right to object (Art. 21):</strong> you can opt out of all email and push notifications in Settings, or use the one-click unsubscribe link in our emails. Emailed answers to your support requests, emailed questions about a wine you own, and drink-window emails also carry a link that stops only those emails. A few emails are about your account itself and are sent even after you unsubscribe: the ones you ask for (confirming your email address, resetting your password), a security alert when your account is locked after failed sign-ins, the one thank-you when you start supporting Cellarion, and the two notices before an unused account is deleted (see Data retention). You can also object to anything we do because of a legitimate interest (section 2): write to us. We stop, unless we have a strong reason not to, and then we tell you which.</li>
          <li><strong>Right to withdraw consent (Art. 7):</strong> you can withdraw consent for optional data processing at any time by disabling the relevant features, removing an add-on or a connected AI assistant in Settings, or deleting your account.</li>
        </ul>
        <p>
          <strong>Without an account you have the same rights.</strong> If you joined a tasting as a guest,
          open it on the phone you joined with: it shows what you entered, and "Leave this tasting" deletes
          it with your name at once. If you cannot open it any more, or the host wrote you down, ask the
          host to remove you, or write to us. You do not have to give a reason. You can also ask us for a
          copy, or to correct something, also if somebody wrote about you in a tasting. Tell us the name of
          the tasting, its date and the name you used.
        </p>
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
          and removed when you return. When you sign out, the time is kept in your browser's storage,
          so that every open tab signs out too.
        </p>
        <h3>Offline mode (storage on your device)</h3>
        <p>
          If you turn on offline mode — the installed app asks you once; anywhere, it is in Settings — a copy of your cellars, racks and bottles — including
          cellars shared with you — and small photos of those bottles are kept in your browser's storage
          on that device, so the app works without a connection. Changes you make offline are kept there
          too until they are sent. This copy is only on your device: it is never sent anywhere else, and it
          is deleted when you log out or turn offline mode off. Turn it off on a shared or borrowed computer.
        </p>
        <h3>Tastings (storage on your device)</h3>
        <p>
          What you enter at a tasting is kept in your browser's storage until it has been sent, so nothing
          is lost in a cellar without signal; what could not be sent is removed when you sign out or your
          place is gone, and after 90 days at the latest the next time Cellarion is opened there. If you joined as a guest, your browser also keeps the link you joined by and a
          random key that shows it is you (we store only a scrambled copy of the key), so you keep your
          place if the page closes. They are removed when you leave, when you move your place to an
          account, or when you open the tasting after your place in it was deleted. If you move your
          place to an account, your browser notes which account until you sign out. None of this is used to
          follow you, and the pages of a tasting are left out of our page statistics.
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
          supervisory authority. In Sweden that is Integritetsskyddsmyndigheten (IMY), <a href="https://www.imy.se" target="_blank" rel="noopener noreferrer">imy.se</a>.
        </p>
      </div>
    </div>
  );
}

export default PrivacyPolicy;
