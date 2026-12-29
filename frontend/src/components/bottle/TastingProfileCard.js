import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { profileText } from '../../utils/profileText';
import TranslatedLine, { useOriginalText } from './TranslatedText';
import { structureLabels, styleLabel } from '../../utils/structureLabels';
import StructureBars from '../winePages/StructureBars';

/**
 * The wine's tasting profile (generated or curator-verified, vintage-neutral):
 * structure, flavours, the prose and the pairings — or an honest "not yet
 * assessed" when there is none. Shared by the bottle page and the vintage
 * page. `onReport` adds "Report tasting profile"; without it there is no
 * report action. `bars` draws the structure on five steps
 * (winePages/StructureBars) in place of the tags. A visitor who is not signed
 * in gets the structure as one line (`style`), which is shown as it is.
 * `children` close the card (the wine page's serving line).
 */
export default function TastingProfileCard({ wine, onReport, bars = false, children = null }) {
  const { t } = useTranslation();
  const [original, toggleOriginal] = useOriginalText();
  if (!wine) return null;
  // A drink that is not wine (the Other category) is never assessed: no card.
  if (wine.nonWine === true) return null;

  // No published profile — an honest "not yet assessed" instead of a
  // silent blank. Held-by-the-gate and
  // never-generated are deliberately indistinguishable here, so the card
  // can never leak WHY a profile is missing.
  if (!wine.aiProfile?.description) {
    return (
      <div className="bd-ai-profile card">
        <div className="bd-ai-profile__header">
          <h2>{t('bottleDetail.tastingProfile', 'Tasting profile')}</h2>
          <span className="badge bd-ai-tag" title={t('bottleDetail.profilePendingTitle', 'This wine has not been through assessment yet — profiles are generated and reviewed over time')}>
            {t('bottleDetail.profilePending', 'Not yet assessed')}
          </span>
        </div>
        <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>
          {t('bottleDetail.profilePendingBody', 'This wine hasn’t been assessed yet. A tasting profile appears here once it has been.')}
        </p>
        {children}
      </div>
    );
  }

  const ap = wine.aiProfile;
  // The prose in the reader's language where there is a translation, else the
  // English (utils/profileText); `lang` marks it.
  const text = profileText(ap, { original });
  const hasTranslation = profileText(ap).lang !== null;
  const lang = text.lang || undefined;
  const structure = ap.style ? [styleLabel(ap.style, t)] : structureLabels(ap, t);
  const drawn = bars && !ap.style;
  const flavours = text.flavors;

  return (
    <div className="bd-ai-profile card">
      <div className="bd-ai-profile__header">
        <h2>{t('bottleDetail.tastingProfile', 'Tasting profile')}</h2>
        {/* Provenance is load-bearing: never present AI-generated profile
            text as established fact. */}
        {ap.source === 'curator' ? (
          <span className="badge bd-ai-tag bd-ai-tag--curator" title={t('bottleDetail.provenanceCuratorTitle', 'A sommelier has verified this profile')}>
            {t('bottleDetail.provenanceCurator', 'Curator-verified')}
          </span>
        ) : (
          <span className="badge bd-ai-tag" title={t('bottleDetail.provenanceAiTitle', 'Written by AI from the wine’s identity — a starting point, not a fact')}>
            {t('bottleDetail.provenanceAi', 'AI-generated')}
          </span>
        )}
      </div>

      {drawn && <StructureBars profile={ap} />}
      {!drawn && structure.length > 0 && (
        <div className="bd-ai-group">
          <span className="bd-ai-group-label">{t('bottleDetail.structure', 'Structure')}</span>
          <div className="bd-ai-chips">
            {structure.map((c, i) => <span key={`s${i}`} className="badge bd-ai-chip bd-ai-chip--style">{c}</span>)}
          </div>
        </div>
      )}
      {flavours.length > 0 && (
        <div className="bd-ai-group">
          <span className="bd-ai-group-label">{t('bottleDetail.flavours', 'Flavours')}</span>
          <div className="bd-ai-chips" lang={lang}>
            {flavours.map((f, i) => <span key={`f${i}`} className="badge bd-ai-chip">{f}</span>)}
          </div>
        </div>
      )}

      <div className="bd-ai-prose" lang={lang}>
        <ReactMarkdown rehypePlugins={[rehypeSanitize]} disallowedElements={['img']} unwrapDisallowed>{text.description}</ReactMarkdown>
        {hasTranslation && <TranslatedLine original={original} onToggle={toggleOriginal} />}
      </div>

      {text.foodPairings.length > 0 && (
        <div className="bd-ai-pairings">
          <span className="bd-ai-pairings__label">{t('bottleDetail.pairsWith', 'Pairs with')}:</span>
          {lang ? <span lang={lang}>{text.foodPairings.join('\u00a0· ')}</span> : text.foodPairings.join('\u00a0· ')}
        </div>
      )}

      {children}

      {onReport && (
        <div className="bd-report-wine">
          <button type="button" className="btn-report-wine" onClick={onReport}>
            {t('bottleDetail.reportTastingProfile', 'Report tasting profile')}
          </button>
        </div>
      )}
    </div>
  );
}
