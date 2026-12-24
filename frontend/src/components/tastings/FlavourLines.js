import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import Icon from '../Icon';
import ProfileSource from './ProfileSource';
import { flavoursText, placeText } from '../../config/tastings';

/**
 * One flavour of a revealed wine, with how many of the `of` tasters who named
 * any chose it, where that says something. One the reader chose too is filled,
 * and has a mark and a word for it, so that it is not told by its colour alone.
 */
function Flavour({ word, of, from = 1, lang }) {
  const { t } = useTranslation();
  return (
    <span className={`tasting-tag tasting-flavour${word.mine ? ' tasting-flavour--mine' : ''}`}>
      {word.mine && <Icon icon={Check} size="sm" />}
      <span lang={lang}>{word.name}</span>
      {word.count >= from && (
        <>
          {' '}<span aria-hidden="true">{word.count}</span>
          <span className="tasting-sr">{placeText(t, word.count, of)}</span>
        </>
      )}
      {word.mine && <span className="tasting-sr">, {t('tastings.results.you', 'You')}</span>}
    </span>
  );
}
Flavour.propTypes = { word: PropTypes.object.isRequired, of: PropTypes.number.isRequired, from: PropTypes.number, lang: PropTypes.string };

/** What the group tasted in a wine in one line, to run the eye down: its three most common words. Nothing where no two chose the same. */
export function FlavourGlance({ flavours }) {
  const { t } = useTranslation();
  if (!flavours || !flavours.group.length) return null;
  return (
    <p className="tasting-flavours-glance">
      <span className="tasting-sr">{flavoursText(t)}: </span>{flavours.group.slice(0, 3).map((word) => word.name).join(' · ')}
    </p>
  );
}
FlavourGlance.propTypes = { flavours: PropTypes.object };

/** Is there anything to tell of a wine's flavours? Not where somebody else alone named any: their words stand by their score. */
export const tellsFlavours = (flavours) => Boolean(flavours && (flavours.tasters > 1 || flavours.mine.length || flavours.profile));

/**
 * The flavours of one revealed wine: the group's, the words at least two chose;
 * the reader's own; and, for a member, those of the wine's tasting profile, said
 * to be what they are, words a model wrote or a curator checked, with how many
 * at the table came near each. Without any of the three there is no block.
 * `flavours` is what the server made of them (backend services/tastingFlavours
 * flavoursOut), null where nobody named any.
 */
export default function FlavourLines({ flavours }) {
  const { t } = useTranslation();
  if (!tellsFlavours(flavours)) return null;
  const { tasters, group, mine, profile } = flavours;
  // One taster is no group.
  const together = tasters > 1;
  return (
    <div className="tasting-flavours-told">
      <p className="tasting-flavours-head">{flavoursText(t)}</p>
      <dl>
        {together && (
          <div>
            <dt>{t('tastings.results.group', 'Group')}</dt>
            <dd>{group.length ? group.map((word) => <Flavour key={word.name} word={word} of={tasters} />) : '–'}</dd>
          </div>
        )}
        {mine.length > 0 && (
          <div>
            <dt>{t('tastings.results.you', 'You')}</dt>
            <dd>{mine.map((word) => <Flavour key={word.name} word={word} of={tasters} from={2} />)}</dd>
          </div>
        )}
        {profile && (
          <div>
            <dt>{t('bottleDetail.tastingProfile', 'Tasting profile')} <ProfileSource sources={[profile.source]} /></dt>
            <dd>{profile.words.map((word) => <Flavour key={word.name} word={word} of={tasters} lang={profile.lang} />)}</dd>
          </div>
        )}
      </dl>
      {together && <p className="help-text">{t('tastings.flavours.groupHelp', 'Group: the words at least two tasters chose, and how many chose each.')}</p>}
    </div>
  );
}
FlavourLines.propTypes = { flavours: PropTypes.object };
