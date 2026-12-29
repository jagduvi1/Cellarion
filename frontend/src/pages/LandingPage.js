import { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { SHIPPED_CODES } from 'virtual:locale-coverage';
import { resolveLocaleCode } from '../i18n';
import { FRONT_PAGE_ALTERNATES, frontPagePath, frontPageLanguageSwitch } from '../config/frontPages';
import SEOHead from '../components/SEOHead';
import DiscussionsFeedWidget from '../components/DiscussionsFeedWidget';
import { DrinkWindowSection, MapSection, StorageSections } from '../components/landing/ShowSections';
import SITE_URL from '../config/siteUrl';
import { getPublicSettings } from '../api/settings';
import { messageForCode } from '../utils/friendlyError';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';
import { isRunningInstalled } from '../utils/offlineMode';
import { track } from '../utils/track';
import './LandingPage.css';

const LOGO_LIGHT = '/cellarion-logo-light.png';
const LOGO_DARK  = '/cellarion-logo-dark.png';

// Set once this server has said it offers no demo (GET /api/settings,
// `demoOffered`), so the next visit opens without the demo button instead of
// showing it until the settings arrive.
const NO_DEMO_KEY = 'cellarion-no-demo';

// `pageLanguage`: the language of this address — 'en' at "/", or one of
// FRONT_PAGE_LANGUAGES at its own address, such as /fr (config/frontPages.js).
export default function LandingPage({ pageLanguage = 'en' }) {
  const { t, i18n } = useTranslation();
  const { user, loading, demoLogin } = useAuth();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  // The installed app opens a member's cellar, not this page: only when this
  // is the first page the app opened (React Router's first location has the
  // key 'default'), so the logo inside the app still leads here, and only in
  // the app running now, so the browser keeps the front page.
  const [launchedInstalled] = useState(() => location.key === 'default' && isRunningInstalled());
  const [contactEmail, setContactEmail] = useState(null);
  const [demoStarting, setDemoStarting] = useState(false);
  const [demoError, setDemoError] = useState(null);
  // The demo button shows unless this server says it offers no demo: a server
  // that does not answer, or one that predates the setting, keeps it.
  const [demoOffered, setDemoOffered] = useState(() => readStored(NO_DEMO_KEY) !== '1');

  // Start an ephemeral demo session and drop the visitor straight into a
  // populated cellar — the frictionless "try before you sign up" entry point.
  const handleTryDemo = async () => {
    if (demoStarting) return;
    setDemoStarting(true);
    setDemoError(null);
    const res = await demoLogin();
    if (res.success) {
      navigate('/cellars');
    } else {
      setDemoStarting(false);
      // The demo was switched off after this page opened: the button goes, the
      // reason stays.
      if (res.code === 'demo_disabled') setDemoOffered(false);
      // A coded refusal reads in the visitor's language. Otherwise only a
      // backend-issued message is shown (e.g. "at capacity"); transport/proxy
      // failures fall back to friendly localized copy — never raw error text.
      setDemoError(messageForCode({ code: res.code }, t) || (res.serverIssued ? res.error : t('demo.startError')));
    }
  };

  const features = [
    { icon: '📷', title: t('landing.featureLabelTitle'), desc: t('landing.featureLabelDesc') },
    {
      icon: '💬', title: t('landing.featureAiTitle'), desc: t('landing.featureAiDesc'),
      link: { to: '/connect-ai', text: t('landing.footerConnectAi'), onClick: () => track('connect-ai-opened', { via: 'front-page' }) },
    },
    { icon: '🤝', title: t('landing.featureShareTitle'), desc: t('landing.featureShareDesc') },
    { icon: '📊', title: t('landing.featureStatsTitle'), desc: t('landing.featureStatsDesc') },
    { icon: '📥', title: t('landing.featureImportTitle'), desc: t('landing.featureImportDesc') },
    { icon: '🍷', title: t('landing.featureBottleTitle'), desc: t('landing.featureBottleDesc') },
  ];

  const whyPoints = [
    { icon: '🎁', title: t('landing.whyFreeTitle'), desc: t('landing.whyFreeDesc') },
    { icon: '📤', title: t('landing.whyExportTitle'), desc: t('landing.whyExportDesc') },
    { icon: '🔒', title: t('landing.whyPrivacyTitle'), desc: t('landing.whyPrivacyDesc') },
    { icon: '🇪🇺', title: t('landing.whyGdprTitle'), desc: t('landing.whyGdprDesc') },
    { icon: '🔓', title: t('landing.whyOpenTitle'), desc: t('landing.whyOpenDesc') },
  ];

  // Visible Q&A on the page MUST match the FAQPage JSON-LD verbatim — Google penalises
  // schema-only Q&A that doesn't appear on the page.
  const faqs = [
    { q: t('landing.faq.q1'), a: t('landing.faq.a1') },
    { q: t('landing.faq.q2'), a: t('landing.faq.a2') },
    { q: t('landing.faq.q3'), a: t('landing.faq.a3') },
    { q: t('landing.faq.q4'), a: t('landing.faq.a4') },
    { q: t('landing.faq.q5'), a: t('landing.faq.a5') },
    { q: t('landing.faq.q6'), a: t('landing.faq.a6') },
  ];

  // A visitor who is not signed in reads /fr in French (frontPageLanguageSwitch).
  // Not remembered: i18n.changeLanguage, not chooseLanguage.
  useEffect(() => {
    const target = frontPageLanguageSwitch({
      pageLanguage,
      shownLanguage: resolveLocaleCode(i18n.language),
      signedIn: Boolean(user),
      restoring: loading,
    });
    if (target) i18n.changeLanguage(target);
  }, [pageLanguage, user, loading, i18n]);

  useEffect(() => {
    const request = new AbortController();
    getPublicSettings({ signal: request.signal })
      .then((settings) => {
        if (!settings) return;
        if (settings.contactEmail) setContactEmail(settings.contactEmail);
        const offered = settings.demoOffered !== false;
        setDemoOffered(offered);
        if (offered) removeStored(NO_DEMO_KEY);
        else writeStored(NO_DEMO_KEY, '1');
      })
      .catch(() => { /* no answer: the page stays as it opened */ });
    return () => request.abort();
  }, []);

  // Replace, so Back from the cellar does not lead to the front page.
  useEffect(() => {
    if (launchedInstalled && !loading && user) navigate('/cellars', { replace: true });
  }, [launchedInstalled, loading, user, navigate]);

  const lang = i18n.language?.split('-')[0] || 'en';

  // WebSite + Organization JSON-LD
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: SITE_URL,
        name: 'Cellarion',
        description: t('landing.metaDescription'),
        // The languages the site is actually available in, not a two-slot flip
        // that reported en+sv to a French visitor.
        inLanguage: SHIPPED_CODES,
      },
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#organization`,
        name: 'Cellarion',
        url: SITE_URL,
        logo: `${SITE_URL}/cellarion-logo.jpg`,
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${SITE_URL}/#app`,
        name: 'Cellarion',
        description: t('landing.metaDescription'),
        applicationCategory: 'LifestyleApplication',
        operatingSystem: 'Web',
        url: SITE_URL,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD'
        }
      },
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}${frontPagePath(pageLanguage)}#faq`,
        mainEntity: faqs.map(({ q, a }) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a }
        }))
      }
    ]
  };

  // While the session is restored, and on the way to the cellar, show nothing
  // rather than a flash of the front page.
  if (launchedInstalled && (loading || user)) return null;

  return (
    <div className="landing">
      <SEOHead
        title={t('landing.metaTitle')}
        description={t('landing.metaDescription')}
        path={frontPagePath(pageLanguage)}
        language={lang}
        hreflang={FRONT_PAGE_ALTERNATES}
        image="/front/preview.jpg"
        jsonLd={jsonLd}
      />

      {/* ── Nav ── */}
      <nav className="landing-nav">
        <div className="landing-nav-brand">
          <img src={theme === 'dark' ? LOGO_DARK : LOGO_LIGHT} alt="Cellarion" className="landing-nav-logo-img" />
        </div>
        <div className="landing-nav-actions">
          {user ? (
            <Link to="/cellars" className="btn-landing-primary">
              {t('landing.myCellar')} →
            </Link>
          ) : (
            <Link to="/login" className="btn-landing-primary">
              {t('landing.signIn')}
            </Link>
          )}
        </div>
      </nav>

      {/* ── Hero ── */}
      <section className="landing-hero landing-hero--picture">
        <div className="front-hero">
          <div>
            <h1 className="landing-headline">
              {t('landing.heroHeadline')}<br />
              <span className="landing-headline-accent">{t('landing.heroAccent')}</span>
            </h1>
            <p className="landing-subline">
              {t('landing.heroSubline')}
            </p>
            <div className="landing-cta-group">
              {user ? (
                <Link to="/cellars" className="btn-landing-primary btn-landing-large">
                  {t('landing.goToCellar')}
                </Link>
              ) : (
                <>
                  <Link to="/login?mode=register" className="btn-landing-primary btn-landing-large">
                    {t('landing.getStarted')}
                  </Link>
                  {demoOffered && (
                    <button
                      type="button"
                      className="btn-landing-ghost btn-landing-large"
                      onClick={handleTryDemo}
                      disabled={demoStarting}
                    >
                      {demoStarting ? t('demo.starting') : t('demo.tryDemo')}
                    </button>
                  )}
                </>
              )}
            </div>
            {demoError && <p className="landing-demo-error" role="alert">{demoError}</p>}
            <ul className="front-promises">
              <li>{t('landing.show.freeOpen')}</li>
              <li>{t('landing.show.noLimit')}</li>
              <li>{t('landing.show.noAds')}</li>
            </ul>
          </div>
          <img
            src="/front/hero.webp"
            width="960"
            height="979"
            fetchPriority="high"
            alt={t('landing.show.heroAlt')}
            className="front-hero-picture"
          />
        </div>
      </section>

      <DrinkWindowSection />
      <StorageSections />

      {/* ── Features ── */}
      <section className="landing-features">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.featuresTitle')}</h2>
          <p className="landing-section-sub">
            {t('landing.featuresSub')}
          </p>
          <div className="landing-features-grid">
            {features.map((f) => (
              <div key={f.title} className="landing-feature-card">
                <span className="landing-feature-icon">{f.icon}</span>
                <h3 className="landing-feature-title">{f.title}</h3>
                <p className="landing-feature-desc">{f.desc}</p>
                {f.link && (
                  <Link to={f.link.to} onClick={f.link.onClick} className="landing-feature-link">{f.link.text} &rarr;</Link>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      <MapSection />

      {/* ── What is Cellarion — AI-extractable definition block ── */}
      <section className="landing-about">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.aboutTitle')}</h2>
          <p className="landing-about-text">
            {t('landing.aboutText')}
          </p>
        </div>
      </section>

      {/* ── Why Cellarion ── */}
      <section className="landing-why">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.whyTitle')}</h2>
          <p className="landing-section-sub">{t('landing.whySub')}</p>
          <div className="landing-features-grid">
            {whyPoints.map((p) => (
              <div key={p.title} className="landing-feature-card">
                <span className="landing-feature-icon">{p.icon}</span>
                <h3 className="landing-feature-title">{p.title}</h3>
                <p className="landing-feature-desc">{p.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── FAQ ── */}
      <section className="landing-faq">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.faqTitle')}</h2>
          <p className="landing-section-sub">{t('landing.faqSub')}</p>
          <div className="landing-faq-list">
            {faqs.map(({ q, a }, i) => (
              <details key={i} className="landing-faq-item">
                <summary className="landing-faq-question">{q}</summary>
                <p className="landing-faq-answer">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Final CTA ── */}
      <section className="landing-final-cta">
        <div className="landing-section-inner landing-final-inner">
          <img src={theme === 'dark' ? LOGO_DARK : LOGO_LIGHT} alt="Cellarion" className="landing-final-logo-img" />
          <h2 className="landing-final-title">{t('landing.finalTitle')}</h2>
          <p className="landing-final-sub">
            {t('landing.finalSub')}
          </p>
          {user ? (
            <Link to="/cellars" className="btn-landing-primary btn-landing-large">
              {t('landing.openCellar')}
            </Link>
          ) : (
            <Link to="/login?mode=register" className="btn-landing-primary btn-landing-large">
              {t('landing.createAccount')}
            </Link>
          )}
        </div>
      </section>

      {/* ── Latest community activity — public-readable forum teaser ── */}
      <DiscussionsFeedWidget limit={5} sort="active" />

      {/* ── Footer ── */}
      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <span className="landing-footer-brand">
            <img src={theme === 'dark' ? LOGO_DARK : LOGO_LIGHT} alt="" className="landing-footer-logo-img" /> Cellarion
          </span>
          <div className="landing-footer-links">
            <Link to="/connect-ai">{t('landing.footerConnectAi')}</Link>
            <Link to="/developers">{t('landing.footerDevelopers', 'Developers')}</Link>
            {/* Help is public: the one way in for a visitor deciding whether
                to sign up (the menus that link it are for members). */}
            <Link to="/help">{t('landing.footerHelp', 'Help')}</Link>
            <Link to="/privacy">{t('legalLinks.privacy', 'Privacy')}</Link>
            <Link to="/terms">{t('legalLinks.terms', 'Registry terms')}</Link>
            {contactEmail && (
              <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
            )}
            <Link to="/login">Login</Link>
            <a
              href="https://github.com/jagduvi1/Cellarion"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('landing.footerSourceLink')}
            </a>
            {/* The in-app translation link lives in Settings → Language, behind
                login. Anonymous visitors — which is every translator who hasn't
                signed up — had no path to Weblate before this one. */}
            <a
              href="https://hosted.weblate.org/engage/cellarion/"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('landing.footerTranslate')}
            </a>
          </div>
          <span className="landing-footer-copy">
            © {new Date().getFullYear()} {t('landing.footerCopy')}
          </span>
        </div>
      </footer>
    </div>
  );
}
