import { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../ConfirmModal';
import TastingWriteupView from './TastingWriteupView';
import WriteupLink from './WriteupLink';
import useWriteupDraft from '../../hooks/useWriteupDraft';
import { useAuth } from '../../contexts/AuthContext';
import { setTastingWriteup } from '../../api/tastings';
import { formatDate, formatDateTime, formatNumber } from '../../utils/appLocale';
import { LIMITS, writeupAboutText } from '../../config/tastings';

const SAID_MS = 2000;

/**
 * The host's write-up of a closed tasting: the text, the page it makes as others
 * would read it, and whether that page is published. The text is saved with a
 * button and not when the field is left (hooks/useWriteupDraft), since what is
 * saved shows on a published page at once.
 *
 * A closed tasting is not asked about by itself, so this card may be long behind
 * another screen of the host's, or a moderator. A question about the page
 * therefore asks for the tasting as it opens (`lookAgain`) and stays about what it
 * was opened for: published or taken down meanwhile, or with another text in the
 * field, it closes. A text that is sent says whether the page was published as the
 * host saw it, so a draft never lands on a page they have not heard of, and which
 * text it was typed over, so it never replaces one they have not read. Where
 * another one was saved since, that one stands here beside theirs, and nothing is
 * sent before they chose.
 */
export default function WriteupCard({ tasting, act, by, lookAgain }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { writeup } = tasting;
  const draft = useWriteupDraft({ by, id: tasting.id, stored: writeup.text, editedAt: writeup.editedAt });
  const shown = { published: writeup.published, editedAt: draft.over };
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // The question that is open: { publish: the text it is about } or { publish: null } for taking the page down.
  const [asking, setAsking] = useState(null);
  const people = t('tastings.writeup.people', 'Name a person in your text only if they said yes.');

  useEffect(() => {
    if (!saved) return undefined;
    const timer = setTimeout(() => setSaved(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const ask = (question) => { setAsking(question); lookAgain(); };
  const publishing = asking !== null && asking.publish !== null;
  const settled = asking !== null && (publishing ? writeup.published || draft.behind || asking.publish !== draft.text : !writeup.published);
  useEffect(() => { if (settled) setAsking(null); }, [settled]);

  /** Resolves to the answer, or to null or false where there was no yes (TastingRoom act, which says why). */
  const send = async (change) => {
    const body = await act(setTastingWriteup(apiFetch, tasting.id, change));
    if (body && change.text !== undefined) draft.sent(change.text, body.tasting?.writeup?.editedAt);
    return body;
  };
  const save = async () => {
    setSaving(true);
    if (await send({ text: draft.text, shown })) setSaved(true);
    setSaving(false);
  };

  return (
    <div className="tasting-card">
      <h2>{t('tastings.writeup.title', 'Write-up')}</h2>
      <p className="help-text">{writeupAboutText(t)}</p>
      {writeup.takenDown && (
        <p className="alert alert-warning">{t('tastings.writeup.takenDown', 'A moderator took this page down. Change your text to publish it again, or write to support if you think this was a mistake.')}</p>
      )}
      {draft.behind && (
        <div className="tasting-ask">
          <p className="tasting-ask-text" role="alert">{t('errors.codes.tasting_changed', 'The tasting changed while you were working. Look again, then try once more.')}</p>
          <p className="tasting-writeup-caption" id="tasting-writeup-stored">{t('offline.settings.savedAt', { time: formatDateTime(writeup.editedAt), defaultValue: 'Saved: {{time}}' })}</p>
          <div className="tasting-writeup-preview" tabIndex={0} role="region" aria-labelledby="tasting-writeup-stored">
            <p className="tasting-writeup-text">{writeup.text}</p>
          </div>
          <div className="tasting-ask-actions">
            <button type="button" className="btn btn-secondary btn-small" onClick={draft.takeStored}>{t('similarWines.useThis', 'Use this')}</button>
            <button type="button" className="btn btn-secondary btn-small" onClick={draft.keepMine}>{t('offline.keepMine', 'Keep mine')}</button>
          </div>
        </div>
      )}
      <textarea
        className="input tasting-writeup-field"
        rows={8}
        maxLength={LIMITS.writeup}
        value={draft.text}
        placeholder={t('tastings.writeup.placeholder', 'How the evening went, what stood out, what surprised you')}
        aria-label={t('tastings.writeup.placeholder', 'How the evening went, what stood out, what surprised you')}
        aria-describedby="tasting-writeup-people"
        onChange={(e) => draft.type(e.target.value)}
      />
      <p className="help-text tasting-writeup-under">
        <span id="tasting-writeup-people">{people}</span>
        <span className="tasting-writeup-count">{formatNumber(draft.text.length)} / {formatNumber(LIMITS.writeup)}</span>
      </p>
      <button type="button" className="btn btn-secondary" onClick={save} disabled={saving || draft.behind || !draft.changed}>
        {saved && !draft.changed ? t('common.saved', 'Saved') : t('common.save', 'Save')}
      </button>

      <h3 className="tasting-writeup-caption" id="tasting-writeup-preview">{t('wineLists.tabPreview', 'Preview')}</h3>
      {/* What does not fit is scrolled to, from the keyboard too. */}
      <div className="tasting-writeup-preview" tabIndex={0} role="region" aria-labelledby="tasting-writeup-preview">
        <TastingWriteupView preview page={{ ...writeup.page, text: draft.text }} />
      </div>

      {writeup.published ? (
        <>
          <p className="help-text">{t('tastings.writeup.publishedOn', { date: formatDate(writeup.publishedAt), defaultValue: 'Published on {{date}}. What you save shows on the page at once.' })}</p>
          <WriteupLink token={writeup.token} shareAs={tasting.name} />
          <button type="button" className="tasting-link-btn" onClick={() => ask({ publish: null })}>{t('wineLists.unpublish', 'Unpublish')}</button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-primary tasting-wide-btn"
          disabled={saving || draft.behind || !(tasting.can.publish || draft.changed)}
          onClick={() => ask({ publish: draft.text })}
        >
          {t('draftWine.publish', 'Publish')}
        </button>
      )}

      {asking && !settled && (
        <ConfirmModal
          // What the page will be called, exactly.
          title={publishing ? <span className="tasting-breaks">{tasting.name}</span> : t('wineLists.unpublish', 'Unpublish')}
          message={publishing
            ? <>{writeupAboutText(t)}<span className="tasting-confirm-line">{people}</span></>
            : t('tastings.writeup.unpublishConfirm', 'The link stops working at once. Your text stays here, and publishing again makes a new link.')}
          confirmLabel={publishing ? t('draftWine.publish', 'Publish') : t('wineLists.unpublish', 'Unpublish')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => {
            await send(publishing ? { text: asking.publish, published: true, shown } : { published: false });
            setAsking(null);
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </div>
  );
}

WriteupCard.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  by: PropTypes.string,
  lookAgain: PropTypes.func.isRequired,
};
