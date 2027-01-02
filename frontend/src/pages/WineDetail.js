import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { formatTemperatureRange, temperatureUnitOf } from '../utils/temperature';

// Wine-level serving advice from the API: the temperature (the sommelier's or
// the style's) in the reader's unit, and the air trait in words. The decanting
// advice for a bottle's age lives on the bottle page, where the age is known.
function ServingLine({ serving, user, t }) {
  if (!serving?.temperature) return null;
  const range = formatTemperatureRange(serving.temperature.min, serving.temperature.max, temperatureUnitOf(user));
  return (
    <div className="bd-ai-pairings bd-ai-serving">
      <span className="bd-ai-pairings__label">{t('serving.label', { defaultValue: 'Serving' })}:</span>
      {t('serving.temperature', { range, defaultValue: 'Serve at {{range}}' })}
      {serving.needsAir ? `${DOT}${t(`serving.needsAir.${serving.needsAir}`)}` : ''}
    </div>
  );
}
import { fromNormalized } from '../utils/ratingUtils';
import { DOT } from '../utils/dot';
import Layout from '../components/Layout';
import SEOHead from '../components/SEOHead';
import SITE_URL from '../config/siteUrl';
import { getWineImageUrl } from '../utils/wineImageUrl';
import { API_URL } from '../api/apiConstants';
import { textLanguageQuery } from '../utils/textLanguage';
import WinePageBody from '../components/winePages/WinePageBody';
import './WineDetail.css';

// Same regex used by the backend's isValidId — 24 hex chars = ObjectId, anything
// else is treated as a slug.
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

export default function WineDetail() {
  const { t } = useTranslation();
  const { idOrSlug } = useParams();
  const { user, apiFetch } = useAuth();
  const [wine, setWine] = useState(null);
  // Links, region and grape notes, related wines and drink windows around the
  // wine (backend services/winePageContext); null when the server sent none.
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    // The page is keyed by the address (App.js), so a link to another wine
    // starts a fresh page: open it at the top, not where the last one ended.
    window.scrollTo(0, 0);
    let ignore = false;
    const fetchWine = async () => {
      try {
        // Signed in: send the session along so the same endpoint returns the
        // full profile; anonymous visitors get the prose-only tier.
        const url = `${API_URL}/api/wines/${encodeURIComponent(idOrSlug)}/public${textLanguageQuery()}`;
        const res = user ? await apiFetch(url) : await fetch(url);
        if (ignore) return;
        if (res.ok) {
          const data = await res.json();
          if (ignore) return;
          setWine(data.wine);
          setContext(data.context || null);
          // If we landed on an ObjectId URL but the wine has a slug, transparently
          // upgrade the URL bar to the slug so users see + share the pretty form.
          // replaceState avoids a navigation event and preserves history.
          if (OBJECT_ID_RE.test(idOrSlug) && data.wine?.slug) {
            window.history.replaceState(window.history.state, '', `/wines/${data.wine.slug}`);
          }
        } else {
          setError(t('wineDetail.wineNotFound'));
        }
      } catch {
        if (!ignore) setError(t('wineDetail.wineNotFound'));
      }
      if (!ignore) setLoading(false);
    };
    fetchWine();
    return () => { ignore = true; };
  }, [idOrSlug]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <div className="wd-loading">Loading...</div>;
  if (error || !wine) {
    const content = (
      <div className="wd-error">
        <p>{error || t('wineDetail.wineNotFound')}</p>
        <Link to="/" className="btn btn-secondary">{t('wineDetail.goToCellarion')}</Link>
      </div>
    );
    return user ? <Layout>{content}</Layout> : content;
  }

  const fullTitle = `${wine.name} — ${wine.producer}`;
  const titleTag = fullTitle.length > 47 ? fullTitle.slice(0, 57) : `${fullTitle} — Cellarion`;
  // Canonical URL: prefer slug whenever the wine has one. ObjectId is the fallback
  // for any wine not yet migrated.
  const winePath = `/wines/${wine.slug || wine._id}`;
  const description = [
    wine.type && wine.type.charAt(0).toUpperCase() + wine.type.slice(1),
    wine.appellation,
    wine.region?.name,
    wine.country?.name
  ].filter(Boolean).join(' · ');
  // Same rule as the crawler page (backend og/wine.js): the tasting prose makes the
  // description this wine's own; cut on a word. The English prose, as there —
  // a translated copy is for the tasting card.
  const fullDesc = wine.aiProfile?.description
    ? `${fullTitle}. ${wine.aiProfile.description}`
    : `${fullTitle}. ${description}. Discover, track, and manage your wine cellar with Cellarion.`;
  let metaDescription = fullDesc;
  if (fullDesc.length > 160) {
    const cut = fullDesc.slice(0, 157);
    const lastSpace = cut.lastIndexOf(' ');
    metaDescription = (lastSpace > 100 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:]+$/, '') + '…';
  }
  const pageUrl = `${SITE_URL}${winePath}`;
  const wineImageSrc = getWineImageUrl(wine.image);
  const imageUrl = wineImageSrc || `${SITE_URL}/cellarion-logo.jpg`;
  const hasRating = wine.communityRating?.reviewCount > 0;
  const reviewCount = wine.communityRating?.reviewCount || 0;

  // JSON-LD structured data — only use Product type when we have aggregateRating,
  // otherwise Google flags it as invalid (requires offers, review, or aggregateRating).
  const mainEntity = hasRating
    ? {
        '@type': 'Product',
        name: wine.name,
        description: metaDescription,
        brand: { '@type': 'Brand', name: wine.producer },
        image: imageUrl,
        url: pageUrl,
        category: wine.type ? `${wine.type} wine` : 'wine',
        aggregateRating: {
          '@type': 'AggregateRating',
          ratingValue: fromNormalized(wine.communityRating.averageNormalized, '5').toFixed(1),
          bestRating: '5',
          reviewCount
        }
      }
    : {
        '@type': 'WebPage',
        name: wine.name,
        description: metaDescription,
        url: pageUrl
      };

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      mainEntity,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Cellarion', item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: t('wineDetail.wines'), item: `${SITE_URL}/wines` },
          { '@type': 'ListItem', position: 3, name: wine.name, item: pageUrl }
        ]
      }
    ]
  };

  const head = (
    <SEOHead
      title={titleTag}
      description={metaDescription}
      path={winePath}
      image={imageUrl}
      ogType={hasRating ? 'product' : 'website'}
      jsonLd={jsonLd}
    />
  );

  const page = <>{head}<WinePageBody wine={wine} context={context} serving={<ServingLine serving={wine.serving} user={user} t={t} />} /></>;
  // Wrap in Layout for logged-in users so they get the navbar
  return user ? <Layout>{page}</Layout> : page;
}
