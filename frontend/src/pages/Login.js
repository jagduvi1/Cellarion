import { useId, useState, useEffect } from 'react';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { useTranslation, Trans } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import useVersion from '../hooks/useVersion';
import { wasSessionExpired } from '../utils/sessionExpired';
import { stashPostLoginRedirect, takePostLoginRedirect, isSafeInternalPath } from '../utils/postLoginRedirect';
import { stashSignupSourceForSso } from '../utils/signupSource';
// Checked before submitting, so a newcomer learns the rules in their own
// language, not from an English server refusal afterwards.
import { USERNAME_RULE, PASSWORD_POLICY, EMAIL_RULE } from '../utils/accountRules';
import './Login.css';
import AuthLogo from '../components/AuthLogo';


// Google's "G" mark, per their branding guidelines, as an inline SVG so it
// needs no extra asset/request.
function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.997 8.997 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </svg>
  );
}


function Login() {
  const usernameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const forgotEmailId = useId();
  const usernameHintId = useId();
  const passwordHintId = useId();
  // Every "Create account" button links here with ?mode=register, so a
  // newcomer lands on the form they came for instead of the sign-in tab.
  const [searchParams] = useSearchParams();
  const [mode, setMode] = useState(() => (searchParams.get('mode') === 'register' ? 'register' : 'login'));
  // ^ may still flip to 'login' once the probe says sign-up is off — see the
  // useEffect below.
  // Where ProtectedRoute sent them from, when a deep link bounced them here,
  // or the community page whose sign-in link they followed.
  // Router state set by the app itself, never read from the URL.
  const location = useLocation();
  // The account VerifyEmail has just seen verified, so nobody has to remember
  // (or mistype) the username they picked a minute ago.
  const verifiedUsername = location.state?.verified ? location.state.username || '' : '';
  const [formData, setFormData] = useState({ username: verifiedUsername, email: '', password: '' });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState(null);
  const [resendStatus, setResendStatus] = useState(null); // null | 'sending' | 'sent' | 'error'
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotStatus, setForgotStatus] = useState(null); // null | 'sending' | 'sent' | 'error'
  const [googleEnabled, setGoogleEnabled] = useState(false);
  // null when no OIDC provider is configured; { name } when one is.
  const [oidcProvider, setOidcProvider] = useState(null);
  // Password sign-up can be switched off server-side (PASSWORD_SIGNUP_ENABLED);
  // assume it's on until the probe answers, so the tab never flickers away on
  // deployments that never heard of the switch.
  const [passwordSignup, setPasswordSignup] = useState(true);
  // Arrived here because the server ended a session that was in use — say so,
  // or the page reads as "the app threw me out". The word stays (this tab only)
  // until the next sign-in clears it: clearing it on mount lost it to React's
  // dev double-mount, and to the parallel sign-outs a burst of refused
  // requests sets off, which can finish after this page has mounted.
  const [sessionEnded] = useState(() => wasSessionExpired());

  const { t } = useTranslation();
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const appVersion = useVersion();

  // Ask the server which SSO providers are configured, so we only show buttons
  // that actually work on this deployment.
  useEffect(() => {
    let active = true;
    fetch('/api/auth/sso/providers')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setGoogleEnabled(Boolean(data.google));
        setOidcProvider(data.oidc ? { name: data.oidcName || 'SSO' } : null);
        const signup = data.passwordSignup !== false;
        setPasswordSignup(signup);
        // ?mode=register links (e.g. "Create account" buttons) must land on
        // sign-in when password sign-up is off, not on a hidden tab.
        if (!signup) setMode((m) => (m === 'register' ? 'login' : m));
      })
      .catch(() => { /* leave SSO buttons hidden if the probe fails */ });
    return () => { active = false; };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setPendingVerificationEmail(null);
    setResendStatus(null);

    // Phone keyboards add a space after an autocompleted word or address, and
    // the server would read "anna@example.com " as an unknown account.
    const username = formData.username.trim();
    const email = formData.email.trim();

    if (mode === 'register') {
      if (!USERNAME_RULE.test(username)) {
        setError(t('auth.usernameRuleError', 'Usernames are 3–30 characters and may use letters, numbers, dots, underscores and hyphens — no spaces.'));
        return;
      }
      // The server lowercases the address before it checks it; check the same thing.
      if (!EMAIL_RULE.test(email.toLowerCase())) {
        setError(t('auth.emailRuleError', 'Enter a whole email address, such as anna@example.com.'));
        return;
      }
      if (!PASSWORD_POLICY.test(formData.password)) {
        setError(t('auth.passwordRuleError', 'Your password needs at least 12 characters, with an uppercase letter, a lowercase letter, a number and a symbol.'));
        return;
      }
    }

    setLoading(true);

    let result;
    if (mode === 'login') {
      result = await login(username, formData.password, rememberMe);
    } else {
      result = await register(username, email, formData.password, consentAccepted);
    }

    setLoading(false);

    if (result.success) {
      if (result.requiresVerification) {
        setRegisteredEmail(result.email);
        setRegistered(true);
      } else {
        // Finish the journey they started, or the default home for a plain
        // sign-in. Router state is preferred; the stash covers coming back here
        // after an SSO attempt that failed or was cancelled, where the state is
        // gone. Consumed unconditionally — leaving it behind when router state
        // wins is how an abandoned journey gets inherited by a later sign-in in
        // this tab.
        const stashed = takePostLoginRedirect();
        // Router state is same-origin only, and today no protected route can
        // match a protocol-relative or backslash path — but that is a property
        // of the route table, not a guarantee (postLoginRedirect.js explains),
        // so the destination takes the same check the stashed one already does.
        const from = location.state?.from;
        navigate(isSafeInternalPath(from) ? from : (stashed || '/cellars'));
      }
    } else {
      if (result.code === 'EMAIL_NOT_VERIFIED') {
        setPendingVerificationEmail(result.email);
      }
      // Deliberately the same answer whether the username or the email is the
      // one taken (no account enumeration), but one that says what to try next.
      setError(result.code === 'REGISTRATION_REJECTED'
        ? t('auth.registrationRejected', 'That username or email can’t be used. Try another username — or, if you already have an account, log in or reset your password.')
        : result.error);
    }
  };

  const handleResend = async () => {
    if (!pendingVerificationEmail) return;
    setResendStatus('sending');
    try {
      const res = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingVerificationEmail })
      });
      setResendStatus(res.ok ? 'sent' : 'error');
    } catch {
      setResendStatus('error');
    }
  };

  const handleForgot = async (e) => {
    e.preventDefault();
    setForgotStatus('sending');
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: forgotEmail })
      });
      setForgotStatus(res.ok ? 'sent' : 'error');
    } catch {
      setForgotStatus('error');
    }
  };

  const switchMode = (newMode) => {
    if (newMode === 'register' && !passwordSignup) return;
    setMode(newMode);
    setError(null);
    setPendingVerificationEmail(null);
    setResendStatus(null);
    setForgotEmail('');
    setForgotStatus(null);
  };

  const footer = (
    <footer className="login-footer">
      <p>
        <Trans i18nKey="auth.footerOpenSource">
          Cellarion is <a href="https://github.com/jagduvi1/Cellarion" target="_blank" rel="noopener noreferrer">open source</a>. Have an idea or found a bug? <a href="https://github.com/jagduvi1/Cellarion/issues" target="_blank" rel="noopener noreferrer">Open an issue on GitHub</a>.
        </Trans>
      </p>
      <p>
        <Trans i18nKey="auth.footerHelp">
          Need help with your account? <a href="mailto:support@cellarion.app">Contact support</a>.
        </Trans>
      </p>
      {appVersion && (
        <p className="login-version">
          <a
            href={`https://github.com/jagduvi1/Cellarion/releases/tag/v${appVersion}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            v{appVersion}
          </a>
        </p>
      )}
    </footer>
  );

  if (mode === 'forgot') {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="login-header">
            <AuthLogo />
            <p>{t('auth.resetYourPassword')}</p>
          </div>

          {forgotStatus === 'sent' ? (
            <>
              <div className="alert alert-success">
                {t('auth.forgotSent')}
              </div>
              <button
                className="btn btn-secondary btn-full"
                style={{ marginTop: '1rem' }}
                onClick={() => switchMode('login')}
              >
                {t('auth.backToLogin')}
              </button>
            </>
          ) : (
            <form onSubmit={handleForgot}>
              <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9rem', marginBottom: '1.25rem' }}>
                {t('auth.forgotIntro')}
              </p>
              <div className="form-group">
                <label htmlFor={forgotEmailId}>{t('auth.emailLabel')}</label>
                <input
                  id={forgotEmailId}
                  type="email"
                  autoComplete="email"
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              {forgotStatus === 'error' && (
                <div className="alert alert-error">{t('auth.genericError')}</div>
              )}
              <button
                type="submit"
                className="btn btn-primary btn-full"
                disabled={forgotStatus === 'sending'}
              >
                {forgotStatus === 'sending' ? t('auth.sending') : t('auth.sendResetLink')}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-full"
                style={{ marginTop: '0.75rem' }}
                onClick={() => switchMode('login')}
              >
                {t('auth.backToLogin')}
              </button>
            </form>
          )}
        </div>
        {footer}
      </div>
    );
  }

  if (registered) {
    return (
      <div className="login-page">
        <div className="login-card">
          <div className="login-header">
            <AuthLogo />
          </div>
          <div className="alert alert-success">
            <strong>{t('auth.checkYourEmail')}</strong>
            <br />
            <Trans i18nKey="auth.verificationSentTo" values={{ email: registeredEmail }} components={{ 1: <strong /> }} />
          </div>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9rem', textAlign: 'center', marginTop: '1rem' }}>
            {t('auth.didntReceive')}{' '}
            <button
              className="btn btn-secondary btn-small"
              style={{ display: 'inline', padding: '4px 12px', fontSize: '0.85rem' }}
              onClick={() => {
                setPendingVerificationEmail(registeredEmail);
                setRegistered(false);
                setMode('login');
              }}
            >
              {t('auth.resendVerification')}
            </button>
          </p>
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-header">
          <AuthLogo />
          <p>{t('auth.tagline')}</p>
        </div>

        {sessionEnded && (
          <div className="alert alert-info" role="status">
            {t('auth.sessionEnded', 'Your session ended. Log in again to pick up where you left off.')}
          </div>
        )}

        <div className="mode-toggle">
          <button
            className={mode === 'login' ? 'active' : ''}
            onClick={() => switchMode('login')}
          >
            {t('auth.login')}
          </button>
          {passwordSignup && (
            <button
              className={mode === 'register' ? 'active' : ''}
              onClick={() => switchMode('register')}
            >
              {t('auth.register')}
            </button>
          )}
        </div>

        {/* Set by VerifyEmail on the way here: the link worked, and this is
            the step that remains. */}
        {location.state?.verified && !error && (
          <div className="alert alert-success" role="status">
            {t('auth.verifiedNowLogin', 'Your email is verified. Log in to start your cellar.')}
          </div>
        )}

        {error && <div className="alert alert-error" role="alert">{error}</div>}

        {pendingVerificationEmail && (
          <div style={{ marginBottom: '1rem', textAlign: 'center' }}>
            {resendStatus === 'sent' && (
              <div className="alert alert-success">{t('auth.verificationResent')}</div>
            )}
            {resendStatus === 'error' && (
              <div className="alert alert-error">{t('auth.resendFailed')}</div>
            )}
            {resendStatus !== 'sent' && (
              <button
                className="btn btn-secondary btn-small"
                onClick={handleResend}
                disabled={resendStatus === 'sending'}
              >
                {resendStatus === 'sending' ? t('auth.sending') : t('auth.resendVerification')}
              </button>
            )}
          </div>
        )}

        {(googleEnabled || oidcProvider) && (
          <>
            {googleEnabled && (
              <button
                type="button"
                className="btn btn-google btn-full"
                onClick={() => {
                  // Router state does not survive the full-page trip out to
                  // Google, so hand the destination over before we leave.
                  stashPostLoginRedirect(location.state?.from);
                  // So is where the visit came from, in case this signs up.
                  stashSignupSourceForSso();
                  window.location.href = '/api/auth/google';
                }}
              >
                <GoogleIcon />
                <span>{t('auth.continueWithGoogle', 'Continue with Google')}</span>
              </button>
            )}
            {oidcProvider && (
              <button
                type="button"
                className="btn btn-sso btn-full"
                onClick={() => {
                  // Same full-page round trip as Google, same reason to stash.
                  stashPostLoginRedirect(location.state?.from);
                  stashSignupSourceForSso();
                  window.location.href = '/api/auth/oidc';
                }}
              >
                <span>
                  {t('auth.continueWithProvider', 'Continue with {{provider}}', {
                    provider: oidcProvider.name
                  })}
                </span>
              </button>
            )}
            {/* One divider, however many providers are configured. */}
            <div className="login-divider"><span>{t('auth.or', 'or')}</span></div>
          </>
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor={usernameId}>{mode === 'login' ? t('auth.usernameOrEmail') : t('auth.usernameLabel')}</label>
            {/* Autocomplete hints let password managers fill and save the
                right fields (Chrome asks for them). */}
            <input
              id={usernameId}
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              aria-describedby={mode === 'register' ? usernameHintId : undefined}
              required
              autoFocus={!verifiedUsername}
            />
            {mode === 'register' && (
              <small id={usernameHintId} className="form-hint">
                {t('auth.usernameHint', '3–30 characters: letters, numbers, dots, underscores or hyphens.')}
              </small>
            )}
          </div>
          {mode === 'register' && (
            <div className="form-group">
              <label htmlFor={emailId}>{t('auth.emailLabel')}</label>
              <input
                id={emailId}
                type="email"
                autoComplete="email"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                required
              />
            </div>
          )}
          <div className="form-group">
            <label htmlFor={passwordId}>{t('auth.passwordLabel')}</label>
            <input
              id={passwordId}
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={formData.password}
              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              aria-describedby={mode === 'register' ? passwordHintId : undefined}
              required
              autoFocus={Boolean(verifiedUsername)}
            />
            {mode === 'register' && (
              <small id={passwordHintId} className="form-hint">
                {t('auth.passwordRequirements', 'Must be at least 12 characters with uppercase, lowercase, number, and special character.')}
              </small>
            )}
          </div>
          {mode === 'register' && (
            <div className="form-group consent-group">
              <label className="consent-label">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  required
                />
                <span>
                  <Trans i18nKey="auth.consent">
                    I agree to the <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a> and consent to the processing of my personal data as described therein.
                  </Trans>
                </span>
              </label>
              <small className="form-hint">
                {t('auth.drinkWindowEmailNotice', 'When bottles in your cellar reach their best, we email you, at most once a week. You can turn this off in Settings, or with the link in each email.')}
              </small>
            </div>
          )}
          {mode === 'login' && (
            <div className="login-options">
              <label className="remember-me">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span>{t('auth.rememberMe')}</span>
              </label>
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="forgot-link"
              >
                {t('auth.forgotPassword')}
              </button>
            </div>
          )}
          <button type="submit" className="btn btn-primary btn-full" disabled={loading || (mode === 'register' && !consentAccepted)}>
            {loading ? t('auth.loading') : mode === 'login' ? t('auth.login') : t('auth.createAccount')}
          </button>
        </form>
      </div>
      {footer}
    </div>
  );
}

export default Login;
