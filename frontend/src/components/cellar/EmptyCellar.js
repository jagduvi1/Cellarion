import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Camera, ChevronRight, FileInput, Search } from 'lucide-react';
import Icon from '../Icon';
import { startAddMode } from '../../utils/addBottleMode';
import { HOSTED_ORIGIN, isHostedOrigin } from '../../utils/mcpConnect';
import './EmptyCellar.css';

// The guide on the hosted blog, kept up to date there. A self-hosted install
// has no such post of its own, so it links to the hosted one.
const GUIDE = '/blog/getting-started-with-cellarion-your-complete-guide';

/**
 * A cellar without bottles: the three ways to fill it, each one tap away.
 * On a computer typing the name comes first, on a phone the label photo.
 */
export default function EmptyCellar({ cellarId }) {
  const { t } = useTranslation();
  const cellar = `/cellars/${cellarId}`;
  const scan = {
    key: 'scan', icon: Camera, to: `${cellar}/add-bottle`, state: { cameFrom: cellar, start: 'camera' },
    title: t('cellarDetail.empty.scan', 'Scan a label'),
    text: t('cellarDetail.empty.scanText', 'Take a photo of the bottle, and we fill in the wine.'),
  };
  const type = {
    key: 'type', icon: Search, to: `${cellar}/add-bottle`, state: { cameFrom: cellar, start: 'search' },
    title: t('cellarDetail.empty.type', 'Type the name'),
    text: t('cellarDetail.empty.typeText', 'Find the wine in our library.'),
  };
  const importList = {
    key: 'import', icon: FileInput, to: `${cellar}/import`,
    title: t('cellarDetail.empty.import', 'Import a list'),
    text: t('cellarDetail.empty.importText', 'From CellarTracker, Vivino or a spreadsheet.'),
  };
  const guideText = t('cellarDetail.empty.guide', 'See what Cellarion can do');
  const ways = startAddMode() === 'search' ? [type, scan, importList] : [scan, type, importList];

  return (
    <section className="empty-cellar">
      <h2>{t('cellarDetail.empty.title', 'Add your bottles')}</h2>
      <p>{t('cellarDetail.empty.why', 'Cellarion then shows you when each wine is at its best.')}</p>
      <div className="empty-cellar-ways">
        {ways.map((way) => (
          <Link key={way.key} to={way.to} state={way.state} className="empty-cellar-way">
            <span className="empty-cellar-icon"><Icon icon={way.icon} size={22} /></span>
            <span className="empty-cellar-text">
              <strong>{way.title}</strong>
              <span>{way.text}</span>
            </span>
            <Icon icon={ChevronRight} />
          </Link>
        ))}
      </div>
      <p className="empty-cellar-guide">
        {isHostedOrigin(window.location.origin)
          ? <Link to={GUIDE}>{guideText}</Link>
          : <a href={HOSTED_ORIGIN + GUIDE} target="_blank" rel="noopener noreferrer">{guideText}</a>}
      </p>
    </section>
  );
}
