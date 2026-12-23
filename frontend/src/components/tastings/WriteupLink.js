import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';

/**
 * The link of a published write-up, to open, copy and, with `shareAs` (what the
 * tasting is called), hand to the phone's share sheet. It opens in a tab of its
 * own: whoever looks at the page has not left the tasting.
 */
export default function WriteupLink({ token, shareAs = null }) {
  const { t } = useTranslation();
  // The link that was copied: a new one has not been.
  const [copied, setCopied] = useState(null);
  const url = `${window.location.origin}/tastings/writeup/${token}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch { /* the address can still be selected by hand */ }
  };
  return (
    <div className="tasting-writeup-link">
      <a href={url} target="_blank" rel="noopener">{url}</a>
      <div className="tasting-join-actions">
        <button type="button" className="btn btn-secondary btn-small" onClick={copy}>
          {copied === url ? t('tastings.people.copied', 'Copied') : t('tastings.people.copy', 'Copy link')}
        </button>
        {shareAs && typeof navigator.share === 'function' && (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => navigator.share({ title: shareAs, url }).catch(() => {})}>{t('tastings.people.share', 'Share')}</button>
        )}
      </div>
    </div>
  );
}
WriteupLink.propTypes = { token: PropTypes.string.isRequired, shareAs: PropTypes.string };
