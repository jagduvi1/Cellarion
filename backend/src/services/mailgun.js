const { isHostedCellarion } = require('../config/hostedInstance');
const { siteBaseUrl } = require('../utils/siteUrl');
const { MAIL_CONFIGURED, DEFAULT_FROM, deliver } = require('./mailTransport');

// Every letter Cellarion sends is written here; services/mailTransport.js
// delivers it (SMTP or Mailgun's API). True when either is configured.
const EMAIL_VERIFICATION_ENABLED = MAIL_CONFIGURED;

/** Escape user-supplied values for safe interpolation into HTML emails. */
function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const FROM = DEFAULT_FROM;

// The SuperAdmin page, at the route the frontend's App.js gives it.
const superAdminUrl = () => `${siteBaseUrl()}/superadmin`;

/**
 * Reply-To for the emails that promise a person reads the answer (support
 * answers, the supporter thank-you). SUPPORT_REPLY_TO when the install sets
 * it. Otherwise the hosted inbox, but on the hosted cellarion.app only: any
 * other install answers with its own From address, so its users' replies
 * stay on its own domain and never reach the hosted service.
 */
function supportReplyTo() {
  if (process.env.SUPPORT_REPLY_TO) return process.env.SUPPORT_REPLY_TO;
  return isHostedCellarion() ? 'info@cellarion.app' : FROM;
}

/**
 * Who signs the emails written in the first person (the supporter
 * thank-you): SUPPORT_SIGNATURE when the install sets it, else the display
 * name of the sender address, MAIL_FROM or MAILGUN_FROM ("Cellarion" out of
 * "Cellarion <no-reply@…>"), else
 * "Cellarion". Never a person's name by default: the code is shared by every
 * install, and whose signature belongs on the mail is each install's own.
 */
function supportSignature() {
  const configured = (process.env.SUPPORT_SIGNATURE || '').trim();
  if (configured) return configured;
  // "Name <address>": the part before the angle bracket. A From that is only
  // an address (bracketed or bare) has no name to sign with.
  const bracket = FROM.indexOf('<');
  let display = (bracket >= 0 ? FROM.slice(0, bracket) : FROM).trim();
  // A display name holding a comma or a period is written in double quotes;
  // the quotes are the header's, not the name's.
  if (display.length >= 2 && display.startsWith('"') && display.endsWith('"')) {
    display = display.slice(1, -1).trim();
  }
  return display && !display.includes('@') ? display : 'Cellarion';
}

/**
 * Send an email verification link to a newly registered user.
 * @param {string} toEmail  - Recipient email address
 * @param {string} username - Username for greeting
 * @param {string} token    - Raw (unhashed) verification token
 */
async function sendVerificationEmail(toEmail, username, token) {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const link = `${frontendUrl}/verify-email?token=${encodeURIComponent(token)}`;

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: 'Verify your Cellarion account',
    text: [
      `Hello ${username},`,
      '',
      'Please verify your email address by visiting the link below.',
      'This link expires in 24 hours.',
      '',
      link,
      '',
      'If you did not create a Cellarion account, you can safely ignore this email.'
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(username)}</strong>,</p>
        <p>Please verify your email address by clicking the button below.
           This link expires in <strong>24 hours</strong>.</p>
        <p style="margin:2rem 0;">
          <a href="${link}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Verify Email
          </a>
        </p>
        <p>Or copy this link into your browser:</p>
        <p style="word-break:break-all;color:#555;font-size:0.85em;">${link}</p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          If you did not create a Cellarion account, you can safely ignore this email.
        </p>
      </div>
    `
  });
}

/**
 * Tell a member who asked for a new verification link that the address is
 * verified already, and how to log in. Called by POST
 * /api/auth/resend-verification.
 * @param {string} toEmail  - Recipient email address
 * @param {string} username - The username to log in with
 * @param {object} [opts]
 * @param {boolean} [opts.hasPassword=true] - false for an account that signs in with a provider only
 */
async function sendAlreadyVerifiedEmail(toEmail, username, { hasPassword = true } = {}) {
  const link = `${siteBaseUrl()}/login`;
  const intro = 'You asked for a new verification link, but your email address is already verified. There is nothing left to confirm.';
  const forgot = 'If you have forgotten your password, choose "Forgot password?" on the login page.';
  const provider = 'Log in the same way as when you signed up, for example with Google.';
  const ignore = 'If you did not ask for this, you can safely ignore this email.';

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: 'Your Cellarion account is already verified',
    text: [
      `Hello ${username},`,
      '',
      intro,
      '',
      ...(hasPassword
        ? [`Log in with your username, ${username}, or with this email address.`, forgot]
        : [provider]),
      '',
      link,
      '',
      ignore
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(username)}</strong>,</p>
        <p>${intro}</p>
        ${hasPassword
          ? `<p>Log in with your username, <strong>${escapeHtml(username)}</strong>, or with this email address. ${escapeHtml(forgot)}</p>`
          : `<p>${provider}</p>`}
        <p style="margin:2rem 0;">
          <a href="${link}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Log in
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${ignore}</p>
      </div>
    `
  });
}

/**
 * Send a password-reset link to a user.
 * @param {string} toEmail  - Recipient email address
 * @param {string} username - Username for greeting
 * @param {string} token    - Raw (unhashed) reset token
 */
async function sendPasswordResetEmail(toEmail, username, token) {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const link = `${frontendUrl}/reset-password?token=${encodeURIComponent(token)}`;

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: 'Reset your Cellarion password',
    text: [
      `Hello ${username},`,
      '',
      'We received a request to reset the password for your Cellarion account.',
      'Click the link below to set a new password. This link expires in 1 hour.',
      '',
      link,
      '',
      'If you did not request a password reset, you can safely ignore this email.'
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(username)}</strong>,</p>
        <p>We received a request to reset the password for your Cellarion account.
           Click the button below to set a new password.
           This link expires in <strong>1 hour</strong>.</p>
        <p style="margin:2rem 0;">
          <a href="${link}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Reset Password
          </a>
        </p>
        <p>Or copy this link into your browser:</p>
        <p style="word-break:break-all;color:#555;font-size:0.85em;">${link}</p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          If you did not request a password reset, you can safely ignore this email.
        </p>
      </div>
    `
  });
}

// The drink-window email lists at most this many wines; the rest are counted.
// After an import, or at the turn of the year, hundreds of wines change at once.
const DIGEST_LIST_MAX = 20;
const DIGEST_STATUS_ORDER = ['declining', 'ending', 'peak'];
// Any status that is not peak or ending is worded as past its window.
const digestStatus = (status) => (status === 'peak' || status === 'ending' ? status : 'declining');

/**
 * The wines a drink-window email lists when there are more than it shows: an
 * equal share of each status present, most urgent first, the free places going
 * to the more urgent statuses. Without the share, a long list would show only
 * wines past their window.
 *
 * @param {Array<{name:string, vintage:string, status:string}>} bottles
 * @param {number} [max]
 * @returns {Array<{name:string, vintage:string, status:string}>}
 */
function pickDigestLines(bottles, max = DIGEST_LIST_MAX) {
  if (bottles.length <= max) return bottles;
  const byStatus = DIGEST_STATUS_ORDER
    .map((status) => bottles.filter((b) => digestStatus(b.status) === status))
    .filter((list) => list.length > 0);
  const share = Math.floor(max / byStatus.length);
  const picked = byStatus.map((list) => list.slice(0, share));
  let free = max - picked.reduce((n, list) => n + list.length, 0);
  for (let i = 0; i < byStatus.length && free > 0; i++) {
    const extra = byStatus[i].slice(picked[i].length, picked[i].length + free);
    picked[i].push(...extra);
    free -= extra.length;
  }
  return picked.flat();
}

/**
 * Send the drink-window email: the wines whose bottles reached a new status.
 * Called by services/drinkWindowNotifier.maybeSendDrinkWindowEmail, at most
 * once a week per member. Lists up to DIGEST_LIST_MAX wines; beyond that it
 * gives the number per status and counts the rest.
 * @param {string} toEmail
 * @param {string} username
 * @param {Array<{name:string, vintage:string, status:string}>} bottles
 */
async function sendDrinkWindowDigest(toEmail, username, bottles, userId) {
  if (!EMAIL_VERIFICATION_ENABLED || !bottles.length) return;
  // userId is required to build a working one-click unsubscribe link (GDPR
  // right to object). Fail loudly rather than ship an email whose unsubscribe
  // token resolves to "undefined" and is rejected by the unsubscribe route.
  if (!userId) throw new Error('sendDrinkWindowDigest: userId is required for the unsubscribe link');

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const { createUnsubscribeToken } = require('../utils/unsubscribe');
  const unsubToken = createUnsubscribeToken(userId);
  // Use FRONTEND_URL — the unsubscribe endpoint lives on the backend but is
  // routed through the same public host as the SPA via Traefik (/api/* → backend).
  // Using BACKEND_URL was a footgun: it isn't set on the standard deployment
  // and silently fell back to http://localhost:5000, shipping broken links in
  // every email. FRONTEND_URL is already required for CORS so it's guaranteed
  // present in any working production setup.
  const unsubLink = `${frontendUrl}/api/users/unsubscribe?token=${unsubToken}`;
  // One click, no login: stop only these emails (the bell keeps the alerts).
  const { createScopedUnsubscribeToken } = require('../utils/unsubscribe');
  const stopLink = `${frontendUrl}/api/users/unsubscribe/drink-window?token=${createScopedUnsubscribeToken(userId, 'drinkWindow')}`;
  const settingsLink = `${frontendUrl}/settings#notifications`;

  const statusLabel = (s) =>
    s === 'peak'      ? 'Entered peak — drink now'
    : s === 'ending'  ? 'Peak ending soon — don\'t miss it'
    : 'Past its window — drink immediately';

  const statusColor = (s) =>
    s === 'peak' ? '#2D7A45' : s === 'ending' ? '#D4A373' : '#C0504D';

  const listed = pickDigestLines(bottles);
  const more = bottles.length - listed.length;
  // Only when the list is cut: how many wines there are of each status.
  const countOf = (status) => bottles.filter((b) => digestStatus(b.status) === status).length;
  const summary = more > 0
    ? [
      [countOf('declining'), 'past their window'],
      [countOf('ending'), 'with their peak ending soon'],
      [countOf('peak'), 'at peak'],
    ].filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(', ')
    : '';
  const intro = more > 0
    ? `${bottles.length} wines in your cellar have drink-window updates: ${summary}. Here are ${listed.length} of them:`
    : 'Some bottles in your cellar have drink-window updates:';
  const moreLine = more > 0 ? `…and ${more} more. Your cellar shows which wines are ready to drink.` : '';

  const rows = listed.map(b => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;">${escapeHtml(b.name)} ${escapeHtml(b.vintage)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;color:${statusColor(b.status)};font-weight:600;">
        ${statusLabel(b.status)}
      </td>
    </tr>
  `).join('') + (more > 0 ? `
    <tr>
      <td colspan="2" style="padding:8px 12px;color:#666;">${moreLine}</td>
    </tr>
  ` : '');

  const textLines = listed.map(b => `- ${b.name} ${b.vintage}: ${statusLabel(b.status)}`);
  if (more > 0) textLines.push(moreLine);

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: `Cellarion: ${bottles.length} bottle${bottles.length > 1 ? 's' : ''} need${bottles.length === 1 ? 's' : ''} your attention`,
    text: [
      `Hello ${username},`,
      '',
      intro,
      '',
      ...textLines,
      '',
      `View your cellar: ${frontendUrl}/cellars`,
      '',
      'You get at most one of these emails a week.',
      `Stop emailing me drink-window alerts: ${stopLink}`,
      `Choose which emails you get: ${settingsLink}`,
      `Unsubscribe from all Cellarion emails: ${unsubLink}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(username)}</strong>,</p>
        <p>${escapeHtml(intro)}</p>
        <table style="width:100%;border-collapse:collapse;margin:1rem 0;">
          <thead>
            <tr style="background:#f5f5f5;">
              <th style="padding:8px 12px;text-align:left;font-size:0.85em;">Wine</th>
              <th style="padding:8px 12px;text-align:left;font-size:0.85em;">Status</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <p style="margin:2rem 0;">
          <a href="${frontendUrl}/cellars"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            View your cellar
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You get at most one of these emails a week.
          <a href="${stopLink}" style="color:#9A9484;">Stop emailing me drink-window alerts</a> ·
          <a href="${settingsLink}" style="color:#9A9484;">Choose which emails you get</a> ·
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a>
        </p>
      </div>
    `
  });
}

/**
 * Send a wine recommendation email to someone who is not yet a Cellarion user.
 * @param {string} toEmail     - Recipient email address
 * @param {string} senderName  - Display name of the sender
 * @param {object} wine        - Wine object with name, producer, appellation
 * @param {string} note        - Personal note from the sender
 */
async function sendRecommendationEmail(toEmail, senderName, wine, note) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const wineLink = `${frontendUrl}/wines/${wine._id}`;
  const wineName = wine.name || 'a wine';
  const producer = wine.producer ? ` by ${wine.producer}` : '';

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: `${senderName} recommends a wine on Cellarion`,
    text: [
      `Hello,`,
      '',
      `${senderName} thinks you'd enjoy ${wineName}${producer}.`,
      ...(note ? ['', `"${note}"`] : []),
      '',
      `View this wine on Cellarion: ${wineLink}`,
      '',
      'Cellarion is a wine cellar management app. Sign up to save this wine to your wishlist!',
      `${frontendUrl}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;">
        <p>Hello,</p>
        <p><strong>${escapeHtml(senderName)}</strong> thinks you'd enjoy
           <strong>${escapeHtml(wineName)}</strong>${escapeHtml(producer)}.</p>
        ${note ? `<blockquote style="border-left:3px solid #7B9E88;padding:8px 16px;margin:1rem 0;color:#555;font-style:italic;">"${escapeHtml(note)}"</blockquote>` : ''}
        <p style="margin:2rem 0;">
          <a href="${wineLink}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            View Wine
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          <a href="${frontendUrl}" style="color:#9A9484;">Cellarion</a> is a wine cellar management app.
          Sign up to save this wine to your wishlist!
        </p>
      </div>
    `
  });
}

/**
 * Send a cellar sharing invitation email to someone who is not yet a Cellarion user.
 * @param {string} toEmail       - Recipient email address
 * @param {string} senderName    - Display name / username of the person sharing
 * @param {string} senderEmail   - Email of the person sharing
 * @param {string} cellarName    - Name of the cellar being shared
 * @param {string} role          - 'viewer' or 'editor'
 */
async function sendCellarInviteEmail(toEmail, senderName, senderEmail, cellarName, role) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  // The app answers /register with the sign-up form (frontend App.js).
  const registerLink = `${frontendUrl}/register`;
  // The shared cellar exists only on this instance, and the Google Play app is
  // bound to cellarion.app: only the hosted service offers the app.
  const hosted = isHostedCellarion();
  const googlePlayLink = hosted ? 'https://play.google.com/store/apps/details?id=app.cellarion.twa' : null;
  const websiteLink = frontendUrl;
  const websiteLabel = hosted ? 'Visit cellarion.app' : 'Open Cellarion';
  const roleLabel = role === 'editor' ? 'view and edit' : 'view';

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: `${senderName} wants to share a wine cellar with you on Cellarion`,
    text: [
      'Hello,',
      '',
      `${senderName} (${senderEmail}) wants to share their wine cellar "${cellarName}" with you so you can ${roleLabel} it.`,
      '',
      'To accept the invitation, create a free Cellarion account using this email address:',
      registerLink,
      '',
      'Once you sign up, the shared cellar will automatically appear in your account.',
      '',
      ...(googlePlayLink ? ['You can also get Cellarion on Google Play:', googlePlayLink, ''] : []),
      `Or visit our website: ${websiteLink}`,
      '',
      'Cheers!',
      'The Cellarion Team'
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;">
        <p>Hello,</p>
        <p><strong>${escapeHtml(senderName)}</strong> (${escapeHtml(senderEmail)}) wants to share their wine cellar
           <strong>&ldquo;${escapeHtml(cellarName)}&rdquo;</strong> with you so you can ${roleLabel} it.</p>
        <p>To accept the invitation, create a free Cellarion account using this email address:</p>
        <p style="margin:2rem 0;">
          <a href="${registerLink}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Join Cellarion
          </a>
        </p>
        <p>Once you sign up, the shared cellar will automatically appear in your account.</p>
        <p style="margin-top:1.5rem;">
          ${googlePlayLink ? `<a href="${googlePlayLink}" style="color:#7B9E88;font-weight:600;">Get it on Google Play</a>
          &nbsp;&middot;&nbsp;
          ` : ''}<a href="${websiteLink}" style="color:#7B9E88;font-weight:600;">${websiteLabel}</a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          Cheers!<br />The Cellarion Team
        </p>
      </div>
    `
  });
}

/**
 * Email a forum participant when someone replies to / quotes / mentions them.
 * No-ops when mail isn't configured. The recipient is responsible for
 * having opted in via preferences.notifications.email — the route handler
 * checks that before calling this function.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username of the recipient (greeting)
 * @param {string} recipientId    user ObjectId (for the unsubscribe token)
 * @param {string} replierName
 * @param {string} discussionTitle
 * @param {string} discussionUrl  full URL to the discussion (incl. anchor)
 * @param {string} replyText      plain-text reply preview (already sanitized)
 * @param {string} kind           'reply' | 'quote' | 'mention'
 */
async function sendDiscussionReplyEmail(toEmail, recipientName, recipientId, replierName, discussionTitle, discussionUrl, replyText, kind = 'reply') {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const { createUnsubscribeToken } = require('../utils/unsubscribe');
  const unsubToken = createUnsubscribeToken(recipientId);
  // See sendDrinkWindowDigest for why this uses FRONTEND_URL not BACKEND_URL.
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const unsubLink = `${frontendUrl}/api/users/unsubscribe?token=${unsubToken}`;

  const verb = kind === 'quote' ? 'quoted you' : kind === 'mention' ? 'mentioned you' : 'replied to your discussion';
  const subject = kind === 'quote'
    ? `${replierName} quoted you in "${discussionTitle}"`
    : kind === 'mention'
      ? `${replierName} mentioned you in "${discussionTitle}"`
      : `${replierName} replied to "${discussionTitle}"`;

  const previewText = (replyText || '').slice(0, 280);

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      `Hello ${recipientName},`,
      '',
      `${replierName} ${verb}: "${discussionTitle}".`,
      '',
      previewText ? `> ${previewText}` : '',
      '',
      `Read and reply: ${discussionUrl}`,
      '',
      `To stop receiving these emails: ${unsubLink}`
    ].filter(Boolean).join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p><strong>${escapeHtml(replierName)}</strong> ${verb}:
           <em>${escapeHtml(discussionTitle)}</em>.</p>
        ${previewText ? `<blockquote style="border-left:3px solid #D4A373;margin:1rem 0;padding:0.25rem 0.75rem;color:#555;">${escapeHtml(previewText)}</blockquote>` : ''}
        <p style="margin:1.5rem 0;">
          <a href="${discussionUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:10px 22px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Read and reply
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You're getting this because you have community email notifications turned on.
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe</a>.
        </p>
      </div>
    `
  });
}

/**
 * Notify a user that their account just got locked after too many failed
 * login attempts (per-account brute-force protection). Deliberately vague
 * about source IPs — those are usually rotating residential proxies and
 * say nothing useful to an end user. The CTA is "reset your password if
 * it wasn't you" because that's the recovery path that also clears the
 * lockout.
 *
 * Dedupe is handled upstream in utils/loginAttempts.js — this function is
 * only called once per dedupe window.
 *
 * @param {string} toEmail
 * @param {string} username
 */
async function sendAccountLockoutAlert(toEmail, username) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const resetUrl = `${frontendUrl}/forgot-password`;

  await deliver({
    from: FROM,
    to: [toEmail],
    subject: 'Cellarion: suspicious login activity on your account',
    text: [
      `Hello ${username},`,
      '',
      'We noticed a high number of failed login attempts on your Cellarion account in a short window of time. As a precaution, the account has been temporarily locked.',
      '',
      'If this was you (forgotten password, typing the wrong one), you can wait the cooldown period and try again — or reset your password right away to regain access immediately:',
      '',
      resetUrl,
      '',
      'If this was NOT you, someone may be trying to guess your password. We strongly recommend resetting it via the link above. The reset link will also clear the lock immediately.',
      '',
      'You do not need to take any action if you recognise the attempts as your own.',
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p>Hello <strong>${escapeHtml(username)}</strong>,</p>
        <p>We noticed a <strong>high number of failed login attempts</strong> on your Cellarion account in a short window of time. As a precaution, the account has been temporarily locked.</p>
        <p>If this was you (forgotten password, typing the wrong one), you can wait the cooldown period and try again — or reset your password right away to regain access immediately.</p>
        <p style="margin:2rem 0;">
          <a href="${resetUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Reset password
          </a>
        </p>
        <p>If this was <strong>NOT</strong> you, someone may be trying to guess your password. We strongly recommend resetting it via the link above. The reset link will also clear the lock immediately.</p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You do not need to take any action if you recognise the attempts as your own.
        </p>
      </div>
    `
  });
}

/**
 * Notify the site admin that a security threshold was crossed. The audit log
 * already captures every event; this is the spike-only ping.
 */
async function sendSecurityAlertEmail(toEmail, trigger) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const auditUrl = superAdminUrl();
  const windowMin = Math.round((trigger.windowMs || 0) / 60000);

  let subject, summary;
  if (trigger.kind === 'lockout_spike') {
    subject = `Cellarion security: ${trigger.count} account lockouts in ${windowMin} min`;
    summary = `${trigger.count} account-lockout events fired in the last ${windowMin} minutes (threshold: ${trigger.threshold}). This may indicate a credential-stuffing campaign targeting multiple accounts.`;
  } else if (trigger.kind === 'user_rate_limit_spike') {
    subject = `Cellarion security: user ${trigger.userId} hitting rate limits`;
    summary = `One user (id ${trigger.userId}) triggered ${trigger.count} rate-limit events in the last ${windowMin} minutes (threshold: ${trigger.threshold}). Worth a look in the audit log to decide if this is a stuck client or active abuse.`;
  } else {
    subject = `Cellarion security: ${trigger.kind}`;
    summary = JSON.stringify(trigger);
  }

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      subject,
      '',
      summary,
      '',
      `Audit log: ${auditUrl} (Audit Log tab)`,
      '',
      'Sent once per spike type per 4 hours. You will not get a stream of these.',
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p><strong>${escapeHtml(subject)}</strong></p>
        <p>${escapeHtml(summary)}</p>
        <p style="margin:2rem 0;">
          <a href="${auditUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open audit log
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          Sent once per spike type per 4 hours. You will not get a stream of these.
        </p>
      </div>
    `,
  });
}

/**
 * Thank someone for taking out a paid plan, and ask what they use and miss.
 *
 * Sent ONCE per account, ever — see User.supporterThankYouSentAt. This is a
 * personal note, not a campaign, so it deliberately has no button, no banner
 * and no marketing furniture.
 *
 * Reply-To is explicit and load-bearing: the sender address is usually a
 * no-reply@ one, and the closing line promises a reply reaches a person.
 * Without this header that promise is false.
 *
 * @param {string} toEmail
 * @param {string} username
 * @param {'supporter'|'patron'} tier - rendered verbatim, so nobody is called
 *                                      the wrong thing after a tier switch
 */
async function sendSupporterThankYou(toEmail, username, tier) {
  const replyTo = supportReplyTo();
  const signature = supportSignature();

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: replyTo,
    subject: 'Thanks for supporting Cellarion',
    text: [
      `Hi ${username},`,
      '',
      `You signed up as a ${tier} and I wanted to say thank you properly. Cellarion is a small project that a few friends and I build in our spare time, so it means a lot when someone decides it is worth paying for.`,
      '',
      'One thing I am curious about, if you have a minute: what do you use the most, and is there anything you are missing?',
      '',
      'There is no obligation to answer. You have already done the important part. If you do write back, it comes straight to me.',
      '',
      signature
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;color:#2a2a2a;line-height:1.55;">
        <p>Hi ${escapeHtml(username)},</p>
        <p>You signed up as a ${escapeHtml(tier)} and I wanted to say thank you properly.
           Cellarion is a small project that a few friends and I build in our spare time,
           so it means a lot when someone decides it is worth paying for.</p>
        <p>One thing I am curious about, if you have a minute: what do you use the most,
           and is there anything you are missing?</p>
        <p>There is no obligation to answer. You have already done the important part.
           If you do write back, it comes straight to me.</p>
        <p>${escapeHtml(signature)}</p>
      </div>
    `
  });
}

/**
 * Send a user support's answer to their ticket. The in-app bell alone never
 * reaches someone who asked a question and left. This is a service email about the user's own request,
 * sent unless they turned it off (preferences.notifications.supportReply) or
 * unsubscribed; the caller checks both.
 *
 * The answer is in the email itself. The link leads to the ticket, where the
 * conversation continues; Reply-To still reaches a person for anyone who
 * answers the email instead.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username of the recipient (greeting)
 * @param {string} recipientId    user ObjectId (for the unsubscribe token)
 * @param {string} ticketSubject  the ticket's subject, as the user wrote it
 * @param {string} replyText      the admin's answer (plain text, already stripped of HTML)
 */
async function sendSupportReplyEmail(toEmail, recipientName, recipientId, ticketSubject, replyText) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const { createUnsubscribeToken, createScopedUnsubscribeToken } = require('../utils/unsubscribe');
  // See sendDrinkWindowDigest for why this uses FRONTEND_URL not BACKEND_URL.
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const unsubLink = `${frontendUrl}/api/users/unsubscribe?token=${createUnsubscribeToken(recipientId)}`;
  // One click, no login: stop only these answer emails (the rest stays on).
  const stopRepliesLink = `${frontendUrl}/api/users/unsubscribe/support-replies?token=${createScopedUnsubscribeToken(recipientId, 'supportReply')}`;
  // The notification settings card, opened and scrolled to (SettingsGroup hash).
  const settingsLink = `${frontendUrl}/settings#notifications`;
  const ticketUrl = `${frontendUrl}/support`;
  // The subject is user text: one line, bounded, before it becomes a header.
  const topic = String(ticketSubject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  const answer = String(replyText || '').trim();

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject: `Reply to your support ticket: ${topic}`,
    text: [
      `Hello ${recipientName},`,
      '',
      `We have replied to your support ticket "${topic}":`,
      '',
      answer,
      '',
      `See the whole conversation and reply: ${ticketUrl}`,
      '',
      'You get this email because you asked us a question.',
      `Stop emailing me answers to my support tickets: ${stopRepliesLink}`,
      `Choose which emails you get: ${settingsLink}`,
      `Unsubscribe from all Cellarion emails: ${unsubLink}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p>We have replied to your support ticket <em>${escapeHtml(topic)}</em>:</p>
        <blockquote style="border-left:3px solid #D4A373;margin:1rem 0;padding:0.25rem 0.75rem;color:#333;">${escapeHtml(answer).replace(/\n/g, '<br>')}</blockquote>
        <p style="margin:1.5rem 0;">
          <a href="${ticketUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:10px 22px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            See the conversation and reply
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You get this email because you asked us a question.
          <a href="${stopRepliesLink}" style="color:#9A9484;">Stop emailing me answers to my support tickets</a> ·
          <a href="${settingsLink}" style="color:#9A9484;">Choose which emails you get</a> ·
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a>
        </p>
      </div>
    `
  });
}

/**
 * A curator's question about a wine the recipient owns a bottle of
 * (services/ownerInquiryEmail): the in-app bell and push alone are rarely
 * answered. Sent unless the recipient turned it off
 * (preferences.notifications.ownerInquiry) or unsubscribed; the caller
 * checks both, and rations it to one a day.
 *
 * The question is in the email itself, so an owner can read the label first;
 * the button opens the question in the app, where it is answered. Reply-To
 * reaches a person, so an answer sent by email is not lost.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username of the recipient (greeting)
 * @param {string} recipientId    user ObjectId (for the unsubscribe tokens)
 * @param {string} wineLabel      "Producer — Name" of the registry wine
 * @param {string} question       the curator's question (plain text, already stripped of HTML)
 * @param {string} questionPath   app path of the question, e.g. /questions/<id>
 */
async function sendOwnerInquiryEmail(toEmail, recipientName, recipientId, wineLabel, question, questionPath) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const { createUnsubscribeToken, createScopedUnsubscribeToken } = require('../utils/unsubscribe');
  // See sendDrinkWindowDigest for why this uses FRONTEND_URL not BACKEND_URL.
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const unsubLink = `${frontendUrl}/api/users/unsubscribe?token=${createUnsubscribeToken(recipientId)}`;
  // One click, no login: stop only these question emails (the rest stays on).
  const stopQuestionsLink = `${frontendUrl}/api/users/unsubscribe/owner-questions?token=${createScopedUnsubscribeToken(recipientId, 'ownerInquiry')}`;
  const settingsLink = `${frontendUrl}/settings#notifications`;
  const questionUrl = `${frontendUrl}${questionPath}`;
  // Registry text: one line, bounded, before it becomes a header.
  const wine = String(wineLabel || 'your wine').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  const ask = String(question || '').trim();

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject: `A question about your ${wine}`,
    text: [
      `Hello ${recipientName},`,
      '',
      `A Cellarion curator is checking the shared record for ${wine}, and you have a bottle of it. Their question:`,
      '',
      ask,
      '',
      `Answer it in a minute, with the bottle in front of you: ${questionUrl}`,
      'Your own bottle, notes and ratings will not change.',
      '',
      'You get this email because you own a bottle of this wine.',
      `Stop emailing me questions about my wines: ${stopQuestionsLink}`,
      `Choose which emails you get: ${settingsLink}`,
      `Unsubscribe from all Cellarion emails: ${unsubLink}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p>A Cellarion curator is checking the shared record for <strong>${escapeHtml(wine)}</strong>, and you have a bottle of it. Their question:</p>
        <blockquote style="border-left:3px solid #D4A373;margin:1rem 0;padding:0.25rem 0.75rem;color:#333;">${escapeHtml(ask).replace(/\n/g, '<br>')}</blockquote>
        <p style="margin:1.5rem 0;">
          <a href="${questionUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:10px 22px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Answer the question
          </a>
        </p>
        <p style="color:#555;">It takes a minute, with the bottle in front of you. Your own bottle, notes and ratings will not change.</p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You get this email because you own a bottle of this wine.
          <a href="${stopQuestionsLink}" style="color:#9A9484;">Stop emailing me questions about my wines</a> ·
          <a href="${settingsLink}" style="color:#9A9484;">Choose which emails you get</a> ·
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a>
        </p>
      </div>
    `
  });
}

// Shared footer pieces of the two new-member emails (services/newMemberEmails).
function newMemberLinks(recipientId) {
  const { createUnsubscribeToken } = require('../utils/unsubscribe');
  const { deleteAccountLink } = require('../utils/accountDeletionLink');
  // See sendDrinkWindowDigest for why this uses FRONTEND_URL not BACKEND_URL.
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  return {
    frontendUrl,
    unsubLink: `${frontendUrl}/api/users/unsubscribe?token=${createUnsubscribeToken(recipientId)}`,
    deleteLink: deleteAccountLink(recipientId),
    // The guide is a post on the hosted blog; another install has none.
    guideLink: isHostedCellarion() ? `${frontendUrl}/blog/getting-started-with-cellarion-your-complete-guide` : null,
  };
}
const NEW_MEMBER_BUTTON = 'padding:10px 22px;border-radius:4px;text-decoration:none;font-weight:600;display:inline-block;';
const bottlesWord = (n) => (n === 1 ? '1 bottle' : `${n} bottles`);
const readyLine = (r) => `${r.wine}${r.vintage ? ` ${r.vintage}` : ''}${r.count > 1 ? ` (×${r.count})` : ''}`;

/**
 * "Your cellar so far" — two days after joining, to someone who added bottles
 * and has not come back since (services/newMemberEmails decides who, once
 * per account). What is in the cellar, what is ready to drink now, a link back,
 * and the one habit that keeps a cellar right: marking a bottle as drunk.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username (greeting)
 * @param {string} recipientId    user ObjectId (unsubscribe + delete links)
 * @param {object} summary        { bottles, readyCount, readyWines, ready: [{ wine, vintage, count }], cellarPath }
 */
async function sendNewMemberCellarEmail(toEmail, recipientName, recipientId, summary) {
  if (!EMAIL_VERIFICATION_ENABLED) return;
  const { frontendUrl, unsubLink, deleteLink, guideLink } = newMemberLinks(recipientId);
  const cellarUrl = `${frontendUrl}${summary.cellarPath || '/cellars'}`;
  const ready = summary.ready || [];
  // "among them" only when more ready wines exist than the list shows.
  const more = (summary.readyWines || ready.length) > ready.length ? ', among them' : '';
  let readyIntro;
  if (summary.bottles === 1) readyIntro = 'It is ready to drink now:';
  else if (summary.readyCount === summary.bottles) readyIntro = `All ${summary.bottles} are ready to drink now${more}:`;
  else if (summary.readyCount === 1) readyIntro = '1 of them is ready to drink now:';
  else readyIntro = `${summary.readyCount} of them are ready to drink now${more}:`;
  // Nothing ready can also mean no drink window is known yet, so this never
  // claims "not ready".
  const notYet = summary.bottles === 1
    ? 'Cellarion works out when it is at its best.'
    : 'Cellarion works out when each of them is at its best.';
  const readyText = ready.length
    ? [readyIntro, ...ready.map((r) => `- ${readyLine(r)}`)]
    : [notYet];
  const readyHtml = ready.length
    ? `<p>${escapeHtml(readyIntro)}</p>
       <ul style="margin:0 0 1rem;padding-left:1.25rem;">${ready.map((r) => `<li>${escapeHtml(readyLine(r))}</li>`).join('')}</ul>`
    : `<p>${escapeHtml(notYet)}</p>`;

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject: `Your Cellarion cellar so far: ${bottlesWord(summary.bottles)}`,
    text: [
      `Hello ${recipientName},`,
      '',
      `You added ${bottlesWord(summary.bottles)} to Cellarion a couple of days ago.`,
      ...readyText,
      '',
      `Open your cellar: ${cellarUrl}`,
      '',
      'Tip: when you open a bottle, choose Drink on it, and your cellar stays right.',
      ...(guideLink ? [`See what else Cellarion can do: ${guideLink}`] : []),
      '',
      'You get this email once, two days after joining.',
      `Changed your mind? Delete your account: ${deleteLink}`,
      `Unsubscribe from all Cellarion emails: ${unsubLink}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p>You added ${escapeHtml(bottlesWord(summary.bottles))} to Cellarion a couple of days ago.</p>
        ${readyHtml}
        <p style="margin:1.5rem 0;">
          <a href="${cellarUrl}" style="background:#7B9E88;color:#0d0d0d;${NEW_MEMBER_BUTTON}">Open your cellar</a>
        </p>
        <p style="color:#555;">Tip: when you open a bottle, choose <strong>Drink</strong> on it, and your cellar stays right.</p>
        ${guideLink ? `<p><a href="${guideLink}">See what else Cellarion can do</a></p>` : ''}
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You get this email once, two days after joining.
          <a href="${deleteLink}" style="color:#9A9484;">Changed your mind? Delete your account</a> ·
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a>
        </p>
      </div>
    `
  });
}

/**
 * "Your cellar is still empty" — two days after joining, to someone with no
 * bottles who has not come back (services/newMemberEmails, once per account).
 * Two equal choices: add the first bottle, or delete the account. Nobody is
 * talked into staying.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username (greeting)
 * @param {string} recipientId    user ObjectId (unsubscribe + delete links)
 */
async function sendNewMemberEmptyEmail(toEmail, recipientName, recipientId) {
  if (!EMAIL_VERIFICATION_ENABLED) return;
  const { frontendUrl, unsubLink, deleteLink, guideLink } = newMemberLinks(recipientId);
  const addUrl = `${frontendUrl}/cellars`;

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject: 'Your Cellarion cellar is still empty',
    text: [
      `Hello ${recipientName},`,
      '',
      'You joined Cellarion a couple of days ago, but there are no bottles in your cellar yet.',
      '',
      'The quickest way in: scan a wine label with your phone, and Cellarion fills in the details. You can also import a list from a spreadsheet or another wine app.',
      `Add your first bottle: ${addUrl}`,
      ...(guideLink ? [`See what Cellarion can do: ${guideLink}`] : []),
      '',
      'Not for you? That is fine. You can delete your account and everything in it (you then have 7 days to change your mind):',
      deleteLink,
      '',
      'You get this email once, two days after joining.',
      `Unsubscribe from all Cellarion emails: ${unsubLink}`
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p>You joined Cellarion a couple of days ago, but there are no bottles in your cellar yet.</p>
        <p>The quickest way in: scan a wine label with your phone, and Cellarion fills in the details.
           You can also import a list from a spreadsheet or another wine app.</p>
        <p style="margin:1.5rem 0;">
          <a href="${addUrl}" style="background:#7B9E88;color:#0d0d0d;${NEW_MEMBER_BUTTON}">Add your first bottle</a>
        </p>
        ${guideLink ? `<p><a href="${guideLink}">See what Cellarion can do</a></p>` : ''}
        <p>Not for you? That is fine. You can delete your account and everything in it
           (you then have 7 days to change your mind).</p>
        <p style="margin:1.5rem 0;">
          <a href="${deleteLink}" style="background:#ffffff;color:#2a2a2a;border:1px solid #bbb;${NEW_MEMBER_BUTTON}">Delete my account</a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          You get this email once, two days after joining.
          <a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a>
        </p>
      </div>
    `
  });
}

const longDateUtc = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const listWords = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : String(items[0] ?? ''));

/**
 * One of the recipient's API tokens still calls routes that stop answering
 * tokens at a sunset (services/apiDeprecationNotices): the first notice, or a
 * reminder before the date. Names the token, the routes and the date, and
 * points to what replaces them.
 *
 * Sent only to members who have not opted out of all email (the caller
 * checks; the bell and Settings tell the rest), and it carries the one-click
 * unsubscribe link like every member email. It ends by itself once the token
 * stops calling these routes or is revoked. Reply-To reaches a person where
 * support has an address: the email asks to hear what is missing from the
 * API.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username (greeting)
 * @param {object} notice
 * @param {string} notice.tokenName       the token's name, as its owner wrote it
 * @param {string[]} notice.routes        route keys, e.g. 'GET /api/cellars/:id'
 * @param {Date}   notice.sunset          when they stop answering tokens
 * @param {Date}   [notice.lastUsedAt]    when the token last called one
 * @param {number} [notice.daysLeft]      set on a reminder: days until the sunset
 * @param {number[]} [notice.reminderDays] set on the first notice: when reminders follow
 */
async function sendApiDeprecationEmail(toEmail, recipientName, notice) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const guideUrl = `${frontendUrl}/developers`;
  const tokensUrl = `${frontendUrl}/settings#api-tokens`;
  const { createUnsubscribeToken } = require('../utils/unsubscribe');
  const unsubLink = notice.recipientId
    ? `${frontendUrl}/api/users/unsubscribe?token=${createUnsubscribeToken(notice.recipientId)}`
    : null;
  // The token's name is the owner's text: one line, bounded, before it becomes a header.
  const name = String(notice.tokenName || 'API token').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
  const routes = (notice.routes || []).map(String);
  const one = routes.length === 1;
  const date = longDateUtc(notice.sunset);
  const reminder = Number.isFinite(notice.daysLeft);
  const what = one ? 'a route' : 'routes';

  const subject = `${reminder ? 'Reminder: your' : 'Your'} API token "${name}" uses ${what} that stop${one ? 's' : ''} working on ${date}`;
  const intro = reminder
    ? `A reminder: your Cellarion API token "${name}" still calls ${what} that API tokens can no longer use from ${date}, in ${notice.daysLeft} day${notice.daysLeft === 1 ? '' : 's'}:`
    : `Your Cellarion API token "${name}" still calls ${what} that API tokens can no longer use from ${date}:`;
  const effect = `From then on ${one ? 'it answers' : 'they answer'} with 403 Forbidden, so whatever uses this token (an integration, a script) stops getting that data unless it changes first. GET /api/inventory covers most of what ${one ? 'it was' : 'they were'} used for, and the API guide shows what to use instead.`;
  // A reply reaches someone only where support has its own address; a server
  // without one replies to the no-reply sender, so it points at the issues.
  const askUs = supportReplyTo() !== FROM
    ? 'reply to this email'
    : 'open an issue at https://github.com/jagduvi1/Cellarion/issues';
  const passOn = `If someone else made the integration, update it to its latest version or pass this on to them. If something you need is missing from the API, ${askUs}.`;
  const why = [
    notice.lastUsedAt
      ? `You get this email because this token called ${one ? 'it' : 'them'} on ${longDateUtc(notice.lastUsedAt)}.`
      : `You get this email because this token calls ${one ? 'it' : 'them'}.`,
    reminder
      ? 'No more reminders come once it stops, or once you revoke it.'
      : (notice.reminderDays?.length ? `Reminders follow ${listWords(notice.reminderDays)} days before the date while it still does.` : ''),
  ].filter(Boolean).join(' ');

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject,
    text: [
      `Hello ${recipientName},`,
      '',
      intro,
      '',
      ...routes.map((r) => `- ${r}`),
      '',
      effect,
      guideUrl,
      '',
      passOn,
      '',
      `Your API tokens: ${tokensUrl}`,
      '',
      why,
      ...(unsubLink ? ['', `Unsubscribe from all Cellarion emails: ${unsubLink}`] : []),
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        <p>${escapeHtml(intro)}</p>
        <ul style="margin:0 0 1rem;padding-left:1.25rem;">${routes.map((r) => `<li><code>${escapeHtml(r)}</code></li>`).join('')}</ul>
        <p>${escapeHtml(effect)}</p>
        <p style="margin:1.5rem 0;">
          <a href="${guideUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:10px 22px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open the API guide
          </a>
        </p>
        <p>${escapeHtml(passOn)}</p>
        <p><a href="${tokensUrl}">Your API tokens</a></p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${escapeHtml(why)}</p>
        ${unsubLink ? `<p style="color:#9A9484;font-size:0.85em;"><a href="${unsubLink}" style="color:#9A9484;">Unsubscribe from all Cellarion emails</a></p>` : ''}
      </div>
    `
  });
}

/**
 * Warn the site admin that today's AI calls reached a share of the site-wide
 * daily cap (services/aiCapAlertJob). At the cap every AI feature is off for
 * everyone until 00:00 UTC, so the early warnings leave time to look first.
 *
 * alert: { pct, count, cap, resetsInSeconds,
 *          topAi: [{ userId, count }] | null (not tracked: the per-user budget
 *          is unlimited), topChat: [{ userId, count }] }
 */
async function sendAiCapAlertEmail(toEmail, alert) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const adminUrl = superAdminUrl();
  const { pct, count, cap } = alert;
  const hours = Math.floor((alert.resetsInSeconds || 0) / 3600);
  const minutes = Math.floor(((alert.resetsInSeconds || 0) % 3600) / 60);
  const resets = `${hours} h ${minutes} min`;

  const subject = pct >= 100
    ? `Cellarion AI: today's cap is reached, AI is off for everyone until 00:00 UTC`
    : `Cellarion AI: ${pct}% of today's AI cap used (${count} of ${cap} calls)`;
  const summary = pct >= 100
    ? `Today's AI calls reached the site-wide cap (${count} of ${cap}). Label scans, import identification, wine info and cellar chat are off for everyone until the count resets at 00:00 UTC, in ${resets}.`
    : `Today's AI calls reached ${pct}% of the site-wide cap: ${count} of ${cap}. At the cap every AI feature (label scans, import identification, wine info, cellar chat) switches off for everyone until 00:00 UTC. The count resets in ${resets}.`;
  const advice = 'If this is real use, raise the cap in SuperAdmin → Settings → AI daily budget (spend cap) → Site-wide daily kill-switch. If one account stands out below, look at that account first.';
  const listLines = (rows) => {
    if (rows === null) return ['not tracked (the per-user AI budget is unlimited)'];
    return rows && rows.length ? rows.map((r) => `user ${r.userId}: ${r.count}`) : ['none'];
  };
  const topAi = listLines(alert.topAi);
  const topChat = listLines(alert.topChat);

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      subject,
      '',
      summary,
      '',
      advice,
      '',
      'Most AI calls today (scans, imports, wine info):',
      ...topAi,
      '',
      'Most chat questions today:',
      ...topChat,
      '',
      `SuperAdmin: ${adminUrl}`,
      '',
      'Sent once per threshold (50%, 80%, 100%) per day.',
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p><strong>${escapeHtml(subject)}</strong></p>
        <p>${escapeHtml(summary)}</p>
        <p>${escapeHtml(advice)}</p>
        <p style="margin-bottom:0.25rem;">Most AI calls today (scans, imports, wine info):</p>
        <ul style="margin-top:0;">${topAi.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
        <p style="margin-bottom:0.25rem;">Most chat questions today:</p>
        <ul style="margin-top:0;">${topChat.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
        <p style="margin:2rem 0;">
          <a href="${adminUrl}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open SuperAdmin
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">
          Sent once per threshold (50%, 80%, 100%) per day.
        </p>
      </div>
    `,
  });
}

/**
 * Warn the site contact address that the SMTP password stops working soon
 * (services/smtpPassExpiryJob, from SMTP_PASS_EXPIRES). Without a new key
 * every email stops on that day, sign-up confirmation included.
 *
 * alert: { expires: 'YYYY-MM-DD', daysLeft (0 = today, negative = past), server: 'host:port' }
 */
async function sendSmtpPassExpiryEmail(toEmail, { expires, daysLeft, server }) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const adminUrl = superAdminUrl();
  let subject;
  if (daysLeft < 0) subject = `Cellarion email: the SMTP password expired on ${expires}`;
  else if (daysLeft === 0) subject = `Cellarion email: the SMTP password expires today (${expires})`;
  else if (daysLeft === 1) subject = `Cellarion email: the SMTP password expires tomorrow (${expires})`;
  else subject = `Cellarion email: the SMTP password expires in ${daysLeft} days (${expires})`;
  const summary = `The password this server uses to send email through ${server} stops working on ${expires}. `
    + 'From then on no email goes out: no sign-up confirmations (a new member who signs up with a password cannot log in), '
    + 'no password resets, no alerts. The only trace is a login error in the backend log.';
  const steps = [
    'Create a new password (API key) at your mail provider.',
    "In the server's .env, put it in SMTP_PASS and its expiry date in SMTP_PASS_EXPIRES.",
    'Recreate the backend container so it reads them (docker compose up -d backend).',
    'Open SuperAdmin → Services: Email should say "Configured, login OK". Then delete the old key at the provider.',
  ];
  const footer = 'Sent 30, 14, 7, 3 and 1 day before the date, and on the day.';

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      subject,
      '',
      summary,
      '',
      'What to do:',
      ...steps.map((s, i) => `${i + 1}. ${s}`),
      '',
      `SuperAdmin: ${adminUrl}`,
      '',
      footer,
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p><strong>${escapeHtml(subject)}</strong></p>
        <p>${escapeHtml(summary)}</p>
        <p style="margin-bottom:0.25rem;">What to do:</p>
        <ol style="margin-top:0;">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
        <p style="margin:2rem 0;">
          <a href="${escapeHtml(adminUrl)}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open SuperAdmin
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${escapeHtml(footer)}</p>
      </div>
    `,
  });
}

/**
 * Tell the site contact address that a support ticket needs an answer
 * (services/supportTicketNotice): a new ticket, or a follow-up from its
 * author. `subject` is given only for a ticket the install's own staff wrote;
 * a member's ticket is named by its category and read in the app. The ticket's
 * message text is never part of the email.
 *
 * notice: { kind: 'created' | 'replied', category, subject? }
 */
async function sendSupportTicketNoticeEmail(toEmail, notice) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const queueUrl = `${siteBaseUrl()}/admin/support`;
  const category = String(notice.category || 'other');
  const replied = notice.kind === 'replied';
  // One line: the ticket subject becomes part of a mail header.
  const topic = String(notice.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);

  let subject, summary;
  if (topic) {
    subject = replied ? `Cellarion support: reply on "${topic}"` : `Cellarion support: ${topic}`;
    summary = replied
      ? `The ticket "${topic}" (${category}) has a new reply from its author and is open again.`
      : `A new support ticket: "${topic}" (${category}).`;
  } else {
    subject = replied ? `Cellarion support: reply on a ticket (${category})` : `Cellarion support: new ticket (${category})`;
    summary = replied
      ? `The author of a support ticket (${category}) replied, and the ticket is open again.`
      : `A new support ticket arrived (${category}).`;
  }
  const where = 'What it says is in the ticket queue, not in this email.';
  const footer = "Sent for each new support ticket and each reply from a ticket's author. Turn it off in SuperAdmin → Settings → Support ticket emails.";

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      summary,
      '',
      where,
      '',
      `Ticket queue: ${queueUrl}`,
      '',
      footer,
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;">
        <p><strong>${escapeHtml(summary)}</strong></p>
        <p>${escapeHtml(where)}</p>
        <p style="margin:2rem 0;">
          <a href="${escapeHtml(queueUrl)}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open the ticket queue
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${escapeHtml(footer)}</p>
      </div>
    `,
  });
}

/**
 * What the security watch saw (services/securityWatch): admin-only actions
 * and events on accounts that hold a role, sent to the contact address.
 * events: [{ at, title, text, count, urgent }], oldest first. The email names
 * accounts and what happened; the address a request came from is in the audit
 * log only. An urgent event (a touched tripwire account) leads the subject.
 */
async function sendSecurityEventsEmail(toEmail, events) {
  if (!EMAIL_VERIFICATION_ENABLED) return;

  const auditUrl = superAdminUrl();
  const SHOWN = 20;
  // One line each: an account name becomes part of a mail header and of a list.
  const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
  const when = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const lines = events.slice(0, SHOWN).map((e) =>
    `${when(e.at)}: ${oneLine(e.text)}${e.count > 1 ? ` (${e.count} times in a row)` : ''}`);
  const more = events.length - lines.length;
  if (more > 0) lines.push(`And ${more} more: see the audit log.`);

  const urgent = events.find((e) => e.urgent);
  const named = urgent || (events.length === 1 ? events[0] : null);
  const subject = named
    ? `Cellarion security: ${oneLine(named.title)}${events.length > 1 ? ` (${events.length} events)` : ''}`
    : `Cellarion security: ${events.length} events to check`;
  const lead = events.length === 1 ? 'This happened on your Cellarion install:' : 'These happened on your Cellarion install:';
  const act = [
    urgent && 'Nobody has a reason to touch a tripwire account. Unless it was you testing it, treat this as someone having read the database, a backup, or the place where its password or token is kept. The audit log shows the address it came from.',
    events.some((e) => !e.urgent) && 'If it was you, there is nothing to do. If it was not, sign in, look at the audit log, and change the password of the account named, if it has one.',
  ].filter(Boolean);
  const footer = 'Sent when an admin-only action happens, or something happens to an account that holds a role. At most one email every 10 minutes; what happens in between comes in the next one. A touched tripwire account is emailed at once.';

  await deliver({
    from: FROM,
    to: [toEmail],
    subject,
    text: [
      lead,
      '',
      ...lines,
      '',
      ...act.flatMap((line) => [line, '']),
      `Audit log: ${auditUrl} (Audit Log tab)`,
      '',
      footer,
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:560px;margin:0 auto;color:#2a2a2a;">
        <p><strong>${escapeHtml(lead)}</strong></p>
        <ul style="padding-left:1.2em;">
          ${lines.map((l) => `<li style="margin-bottom:0.5em;">${escapeHtml(l)}</li>`).join('\n          ')}
        </ul>
        ${act.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n        ')}
        <p style="margin:2rem 0;">
          <a href="${escapeHtml(auditUrl)}"
             style="background:#7B9E88;color:#0d0d0d;padding:12px 28px;
                    border-radius:4px;text-decoration:none;font-weight:600;
                    display:inline-block;">
            Open the audit log
          </a>
        </p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${escapeHtml(footer)}</p>
      </div>
    `,
  });
}

// "1 December 2028" — the deletion date as the notices print it (UTC, so the
// date in the email is the date the job uses).
const longDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * A notice before an unused account is deleted (services/inactiveAccounts):
 * the first 30 days before the date, the final one 7 days before. A message
 * about the account itself, so it is sent even to someone who unsubscribed
 * from all email (Privacy Policy, section 8), and it carries no unsubscribe
 * link that could not stop it. Signing in once keeps the account.
 *
 * @param {string} toEmail
 * @param {string} recipientName  display/username (greeting)
 * @param {object} notice  { final, deleteAfter, lastActiveAt, months, bottles }
 */
async function sendInactivityNoticeEmail(toEmail, recipientName, notice) {
  if (!EMAIL_VERIFICATION_ENABLED) return;
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  const signInUrl = `${frontendUrl}/login`;
  const when = longDate(notice.deleteAfter);
  const since = longDate(notice.lastActiveAt);
  const holds = notice.bottles > 0 ? ` It still holds ${bottlesWord(notice.bottles)}.` : '';
  const subject = notice.final
    ? `Last notice: your Cellarion account will be deleted on ${when}`
    : `Your Cellarion account will be deleted on ${when}`;
  const lead = notice.final ? 'This is the last notice about your Cellarion account.' : null;
  const unused = `You have not used your Cellarion account since ${since}.${holds}`;
  const rule = `Cellarion deletes accounts that have not been used for ${notice.months} months, so nobody's data is kept longer than it is needed. Your account and everything in it will be deleted on ${when}.`;
  const keep = 'To keep it, sign in once before then. That is all it takes.';
  const copy = 'Want a copy first? After signing in, Settings has a download of your cellar and of all your data.';
  const nothing = 'If you no longer need the account, you do not have to do anything.';
  const footer = 'This is a notice about your account itself, so it is sent even if you unsubscribed from Cellarion emails. It is sent twice: 30 days and 7 days before the date.';

  await deliver({
    from: FROM,
    to: [toEmail],
    replyTo: supportReplyTo(),
    subject,
    text: [
      `Hello ${recipientName},`,
      '',
      ...(lead ? [lead, ''] : []),
      unused,
      rule,
      '',
      keep,
      `Sign in: ${signInUrl}`,
      '',
      copy,
      nothing,
      '',
      footer,
    ].join('\n'),
    html: `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#2a2a2a;line-height:1.5;">
        <p>Hello <strong>${escapeHtml(recipientName)}</strong>,</p>
        ${lead ? `<p><strong>${escapeHtml(lead)}</strong></p>` : ''}
        <p>${escapeHtml(unused)}</p>
        <p>${escapeHtml(rule)}</p>
        <p>${escapeHtml(keep)}</p>
        <p style="margin:1.5rem 0;">
          <a href="${signInUrl}" style="background:#7B9E88;color:#0d0d0d;${NEW_MEMBER_BUTTON}">Sign in</a>
        </p>
        <p style="color:#555;">${escapeHtml(copy)} ${escapeHtml(nothing)}</p>
        <hr style="border:none;border-top:1px solid #ddd;margin:2rem 0;" />
        <p style="color:#9A9484;font-size:0.85em;">${escapeHtml(footer)}</p>
      </div>
    `,
  });
}

module.exports = { sendVerificationEmail, sendAlreadyVerifiedEmail, sendPasswordResetEmail, sendDrinkWindowDigest, sendRecommendationEmail, sendCellarInviteEmail, sendDiscussionReplyEmail, sendAccountLockoutAlert, sendSecurityAlertEmail, sendAiCapAlertEmail, sendSmtpPassExpiryEmail, sendSupportTicketNoticeEmail, sendSecurityEventsEmail, sendSupporterThankYou, sendSupportReplyEmail, sendOwnerInquiryEmail, sendNewMemberCellarEmail, sendNewMemberEmptyEmail, sendApiDeprecationEmail, sendInactivityNoticeEmail, EMAIL_VERIFICATION_ENABLED };
