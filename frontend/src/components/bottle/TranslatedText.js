import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import './TranslatedText.css';

/**
 * Which of the two a reader sees of a text that has a translation: it opens as
 * they chose in Settings (translated, unless they chose the original), and the
 * other one is a tap away.
 */
export function useOriginalText() {
  const { user } = useAuth();
  const [original, setOriginal] = useState(() => user?.preferences?.wineTexts === 'original');
  return [original, () => setOriginal((shown) => !shown)];
}

/** The line under a text that has a translation: what is shown now, and the way to the other one. */
export default function TranslatedLine({ original, onToggle }) {
  const { t } = useTranslation();
  return (
    <p className="translated-line">
      {original
        ? t('wineTexts.isOriginal', 'The original English.')
        : t('wineTexts.isTranslated', 'Translated from English with AI.')}
      {' '}
      <button type="button" className="translated-line__button" onClick={onToggle}>
        {original ? t('wineTexts.showTranslation', 'Show translation') : t('wineTexts.showOriginal', 'Show original')}
      </button>
    </p>
  );
}

TranslatedLine.propTypes = {
  original: PropTypes.bool.isRequired,
  onToggle: PropTypes.func.isRequired,
};
