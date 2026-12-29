import { Suspense, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { lazy } from '../../utils/lazyWithReload';
import { useAuth } from '../../contexts/AuthContext';
import useOwnVintages from '../../hooks/useOwnVintages';
import useTaxonomyNames from '../../hooks/useTaxonomyNames';
import { taxonomyName } from '../../utils/taxonomyName';
import { otherProducerWords } from '../../utils/producerNames';
import { getWineImageUrl } from '../../utils/wineImageUrl';
import { isSafeInternalPath } from '../../utils/postLoginRedirect';
import { cellarListFrom, RETURNING } from '../../utils/useBackHere';
import { fromNormalized } from '../../utils/ratingUtils';
import { isHostedOrigin } from '../../utils/mcpConnect';
import { DOT } from '../../utils/dot';
import AddToCellarButton from '../AddToCellarButton';
import Modal from '../Modal';
import RegistryContributionPanel from '../RegistryContributionPanel';
import TastingProfileCard from '../bottle/TastingProfileCard';
import WineDiscussionsPanel from '../WineDiscussionsPanel';
import WineHeader from '../WineHeader';
import WineImage from '../WineImage';
import { MoreWinesCard, WhenToDrinkCard, WhereFromCard } from '../WineContextCards';
import { InYourCellar } from './OwnVintages';
import '../../pages/BottleDetail.css';
import './winePages.css';

const ReportWineModal = lazy(() => import('../ReportWineModal'));

/**
 * The wine page under the same top, on the same width and with the same cards
 * as the vintage and bottle pages (flag winePages). What is true of the wine
 * whatever year or bottle a member has: its facts, how it tastes, when its
 * vintages are at their best, where it comes from. A member also sees which
 * vintages of it they have. pages/WineDetail loads the wine and keeps what a
 * search engine reads.
 *
 * `serving`: the page's own serving line, a node.
 */
export default function WinePageBody({ wine, context, serving }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const taxonomyNames = useTaxonomyNames();
  const { state } = useLocation();
  const [showReport, setShowReport] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const vintages = useOwnVintages(wine._id);

  // Opened from a vintage page: back goes there, with the list that visit
  // started from. In-app cellar paths only.
  const fromVintage = isSafeInternalPath(state?.fromVintage) && state.fromVintage.startsWith('/cellars/') ? state.fromVintage : null;
  const cellarList = cellarListFrom(state);
  const photo = getWineImageUrl(wine.image);
  const otherNames = otherProducerWords(wine, wine.producer, t);
  const linked = (entry, label) => (entry?.path ? <Link to={entry.path} className="wd-detail-link">{label}</Link> : label);
  const grapeEntries = new Map((context?.grapes || []).map((g) => [g.name, g]));
  const grapes = (wine.grapes || []).filter((g) => g.displayName || g.name);
  const scale = user?.preferences?.ratingScale || '5';
  const reviews = wine.communityRating?.reviewCount || 0;
  const facts = [
    [t('wineDetail.appellation'), wine.appellation],
    [t('wineDetail.classification'), wine.classification],
    [t('wineDetail.region'), wine.region?.name && linked(context?.region, taxonomyName(wine.region, taxonomyNames))],
    [t('wineDetail.country'), wine.country?.name && linked(context?.country, taxonomyName(wine.country, taxonomyNames))],
    [t('wineDetail.grapes'), grapes.length > 0 && grapes.map((g, i) => (
      <span key={g.name || i}>{i > 0 && ', '}{linked(grapeEntries.get(g.name), g.displayName || g.name)}</span>
    ))],
  ].filter(([, value]) => value);

  return (
    <div className={`wp-page wp-wine${user ? '' : ' wp-wine--visitor'}`}>
      <WineHeader
        backTo={user ? fromVintage || '/cellars' : null}
        backState={cellarList ? { ...RETURNING, cellarList } : RETURNING}
        backLabel={fromVintage ? t('bottleDetail.backToVintage', 'Back to the vintage') : t('wineDetail.backToCellars')}
        title={wine.name}
        origin={<>
          {wine.producer}{otherNames && ` (${otherNames})`}
          {[taxonomyName(wine.region, taxonomyNames), taxonomyName(wine.country, taxonomyNames)].filter(Boolean).map((part) => `${DOT}${part}`).join('')}
        </>}
        kind={t('winePages.kindWine', 'Wine')}
        wine={wine}
        line={reviews > 0 ? (
          <span>
            <strong>{fromNormalized(wine.communityRating.averageNormalized, scale).toFixed(1)}{scale === '100' ? 'pts' : scale === '20' ? '/20' : '★'}</strong>
            {DOT}{reviews} {reviews !== 1 ? t('wineDetail.reviews') : t('wineDetail.review')}
          </span>
        ) : null}
        photoSrc={photo}
        onOpenPhoto={() => setPhotoOpen(true)}
      />
      {user && (
        <div className="wp-actions">
          <AddToCellarButton wineId={wine._id} className="btn btn-primary btn-small" />
          <Link to={`/wishlist/add?wine=${wine._id}`} className="btn btn-secondary btn-small">{t('wineDetail.addToWishlist')}</Link>
          {/* Wrong shared data is most visible to people who do not own the
              wine, so the report is here as well as on the vintage page. */}
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setShowReport(true)}>{t('wineDetail.reportIssue')}</button>
        </div>
      )}
      <div className="wp-grid">
        <div className="wp-col">
          <InYourCellar vintages={vintages} wineId={wine._id} linkState={cellarList ? { cellarList } : undefined} />
          <TastingProfileCard wine={wine} bars>{serving}</TastingProfileCard>
          <WhenToDrinkCard context={context} signedIn={!!user} />
        </div>
        <div className="wp-col">
          {facts.length > 0 && (
            <section className="card wp-card">
              <h2>{t('winePages.facts', 'The wine')}</h2>
              <dl className="wp-rows">
                {facts.map(([label, value]) => <div key={label} className="wp-row"><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
            </section>
          )}
          {!user && (
            <div className="wd-cta">
              <div className="wd-cta-content">
                <h2 className="wd-cta-title">{t('wineDetail.ctaTitle')}</h2>
                <p className="wd-cta-text">{t('wineDetail.ctaText')}</p>
                <div className="wd-cta-actions">
                  <Link to="/login?mode=register" className="btn btn-primary">{t('wineDetail.signUp')}</Link>
                  <Link to="/" className="btn btn-secondary">{t('wineDetail.learnMore')}</Link>
                </div>
              </div>
            </div>
          )}
          {/* A self-hosted install: offer a wine made here to the shared registry. */}
          {user && !isHostedOrigin(window.location.origin) && <RegistryContributionPanel wineId={wine._id} />}
          <WhereFromCard context={context} countryName={taxonomyName(wine.country, taxonomyNames)} />
          <MoreWinesCard context={context} wine={wine} />
          <div className="card wp-card"><WineDiscussionsPanel wine={wine} /></div>
        </div>
      </div>
      {photoOpen && photo && (
        <Modal title={wine.name} onClose={() => setPhotoOpen(false)} showClose trapFocus>
          <WineImage image={wine.image} alt={wine.name} className="wd-image" wrapClass="wd-image-wrap" full />
        </Modal>
      )}
      {showReport && (
        <Suspense fallback={null}>
          <ReportWineModal wine={wine} onClose={() => setShowReport(false)} />
        </Suspense>
      )}
    </div>
  );
}
