import PropTypes from 'prop-types';
import TranslatedLine, { useOriginalText } from './TranslatedText';

/**
 * The note under a drink window (WineVintageProfile.sommNotes), in the reader's
 * language where the server sent a translation beside it (`localized`), else in
 * English. Shared by the bottle page and the vintage page.
 */
export default function WindowNote({ profile }) {
  const [original, toggleOriginal] = useOriginalText();
  const translation = profile.localized?.sommNotes ? profile.localized : null;
  if (!profile.sommNotes) return null;
  const shown = translation && !original ? translation : null;
  return (
    <>
      <p className="bd-maturity-notes" lang={shown?.lang}>{shown ? shown.sommNotes : profile.sommNotes}</p>
      {translation && <TranslatedLine original={original} onToggle={toggleOriginal} />}
    </>
  );
}

WindowNote.propTypes = {
  profile: PropTypes.shape({
    sommNotes: PropTypes.string,
    localized: PropTypes.shape({ lang: PropTypes.string, sommNotes: PropTypes.string }),
  }).isRequired,
};
