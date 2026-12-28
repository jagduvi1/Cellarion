import { useTranslation } from 'react-i18next';
import { Hourglass, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import Icon from './Icon';
import { BASE_RIGHT, addOnRightText, hostOf } from '../config/addOnRights';
import { wordsFor } from '../config/addOnLanguages';
import { checkedLabel, getItLabel, platformLabel } from '../config/addOnPlatforms';
import { API_URL } from '../api/apiConstants';
import { languageName } from '../utils/blogLanguage';
import './AddOnPageView.css';

/** A picture a builder sent is the server's; ours are files of the app itself. */
const sourceOf = (path) => (path.startsWith('/api/') ? `${API_URL}${path}` : path);

/** An add-on with the page its builder has written, as everybody would see it if Cellarion said yes now. */
export const previewOf = (addOn) => ({
  ...addOn,
  ...addOn.page,
  pictures: addOn.page.pictures.map((picture) => picture.url),
  checkedAt: null,
});

/** The logo, or the first letter on a plain ground while there is none. */
export function AddOnLogo({ addOn, large = false }) {
  const style = `add-on-logo${large ? ' add-on-logo--large' : ''}`;
  return addOn.logoUrl
    ? <img className={style} src={sourceOf(addOn.logoUrl)} alt="" loading="lazy" />
    : <span className={style} aria-hidden="true">{[...addOn.name][0]}</span>;
}

export function CheckedMark({ checkedAt }) {
  const { t } = useTranslation();
  return (
    <span className="add-on-mark">
      <Icon icon={ShieldCheck} size="sm" />
      {checkedLabel(t, checkedAt)}
    </span>
  );
}

/** In the place of the mark, for one that is not out yet. */
export function ComingSoon() {
  const { t } = useTranslation();
  return (
    <span className="add-on-mark add-on-mark--soon">
      <Icon icon={Hourglass} size="sm" />
      {t('addOns.page.soon', 'Coming soon')}
    </span>
  );
}

/** Paragraphs as the builder made them, and never anything but text. */
const paragraphsOf = (about) => (about || '').split(/\n{2,}/).map((paragraph, i) => <p key={i} className="add-on-page-text">{paragraph}</p>);

/**
 * The page of one add-on, as everybody sees it: for a member (pages/AddOnPage), for its
 * builder before it is asked about (pages/AddOnBuilder), and for the admin who says yes
 * or no to exactly this (components/AddOnCheckDialog). `addOn` is what GET
 * /api/add-ons/directory/:slug answers. The builder's words are only ever text.
 *
 * A reader gets them in their own language where the builder wrote them in it. With
 * `allTexts`, for the builder and the admin, the main ones stand in their place and those
 * in the other languages below.
 */
export default function AddOnPageView({ addOn, connected = false, allTexts = false, heading: Heading = 'h1' }) {
  const { t, i18n } = useTranslation();
  const { purpose, about } = allTexts ? addOn : wordsFor(addOn, i18n.language);
  const Section = Heading === 'h1' ? 'h2' : 'h4';
  const facts = [
    t('addOns.page.by', 'by {{operator}}', { operator: addOn.operator }),
    addOn.platforms.map((platform) => platformLabel(t, platform)).join(', '),
    (addOn.languages || []).map((language) => languageName(language, i18n.language)).join(', '),
    addOn.cost,
  ].filter(Boolean);
  const optional = addOn.rights.filter((right) => right !== BASE_RIGHT && !addOn.needs?.includes(right));
  const hasRequired = !!addOn.needs?.length;
  const outside = { target: '_blank', rel: 'noopener noreferrer nofollow ugc' };

  return (
    <article className="add-on-page">
      <header className="add-on-page-head">
        <AddOnLogo addOn={addOn} large />
        <div className="add-on-page-title">
          <Heading>{addOn.name}</Heading>
          <p className="add-on-page-facts">{facts.join(' · ')}</p>
          {addOn.comingSoon && <ComingSoon />}
          {addOn.comingSoon && !addOn.builtIn && (
            <p className="add-on-page-quiet">{t('addOns.page.soonMeans', 'This add-on is not out yet. We have read this page, but we have not tried the add-on.')}</p>
          )}
          {addOn.checkedAt && <CheckedMark checkedAt={addOn.checkedAt} />}
          {addOn.checkedAt && !addOn.builtIn && (
            <p className="add-on-page-quiet">{t('addOns.page.checkedMeans', 'We have tried this add-on, but we have not read its code. Connect it only if you trust whoever runs it.')}</p>
          )}
        </div>
        <div className="add-on-page-get">
          {connected && <span className="add-on-connected">{t('addOns.list.connected', 'Connected')}</span>}
          {addOn.getUrl && !addOn.comingSoon && <a className="btn btn-primary" href={addOn.getUrl} {...outside}>{getItLabel(t, addOn.getUrl)}</a>}
        </div>
      </header>

      <p className="add-on-page-purpose">{purpose}</p>

      {addOn.pictures.length > 0 && (
        <ul className="add-on-page-pictures">
          {addOn.pictures.map((url, i) => (
            <li key={url}>
              <a href={sourceOf(url)} {...outside}>
                <img src={sourceOf(url)} alt={t('addOns.page.picture', 'Picture {{number}} of {{name}}', { number: i + 1, name: addOn.name })} loading="lazy" />
              </a>
            </li>
          ))}
        </ul>
      )}

      <div className="add-on-page-columns">
        <div>
          <section className="card add-on-page-card">
            <Section>{t('addOns.page.what', 'What it does')}</Section>
            {paragraphsOf(about)}
          </section>
          <section className="card add-on-page-card">
            <Section>{t('settings.addOns.operatorLabel', 'Who runs it')}</Section>
            <p>
              {addOn.operator}
              {' · '}<a href={addOn.website} {...outside}>{hostOf(addOn.website)}</a>
              {' · '}<a href={addOn.privacyUrl} {...outside}>{t('settings.addOns.privacyLabel', 'Privacy policy')}</a>
            </p>
          </section>
        </div>
        <div>
          <section className="card add-on-page-card">
            <Section>{t('addOns.page.asks', 'What it asks for')}</Section>
            <ul>
              {addOn.rights.map((right) => (
                <li key={right}>
                  {addOnRightText(t, right).label}
                  {hasRequired && optional.includes(right) && <> (<em>{t('addOns.page.optional', 'optional')}</em>)</>}
                </li>
              ))}
            </ul>
            <p className="add-on-page-quiet">
              {optional.length > 0
                ? t('addOns.page.tick', 'You tick what you allow when you connect it.')
                : t('addOns.page.allOrNothing', 'When you connect it, you allow all of this or nothing.')}
              {hasRequired && optional.length > 0 && ` ${t('addOns.page.onlyOptional', 'You can leave out only what is optional.')}`}
            </p>
          </section>
          <section className="card add-on-page-card">
            <Section>{t('addOns.page.never', 'What it never gets')}</Section>
            <ul>
              <li>{t('addOns.page.neverAccount', 'Your email address or your password')}</li>
              {!['cellar_read', 'wine_similar', 'wishlist_read'].some((right) => addOn.rights.includes(right)) && <li>{t('addOns.page.neverList', 'A list of your wines')}</li>}
            </ul>
          </section>
          <p className="add-on-page-quiet">
            {t('addOns.page.wrong', 'Something wrong with this add-on?')} <Link to="/support">{t('addOns.page.tellUs', 'Tell us')}</Link>
          </p>
        </div>
      </div>

      {allTexts && addOn.texts?.length > 0 && (
        <section className="card add-on-page-card">
          <Section>{t('addOns.build.texts', 'The texts in other languages')}</Section>
          {addOn.texts.map((text) => (
            <div key={text.language}>
              <h5>{languageName(text.language, i18n.language)}</h5>
              <div lang={text.language}>
                <p className="add-on-page-text"><strong>{text.purpose}</strong></p>
                {paragraphsOf(text.about)}
              </div>
            </div>
          ))}
        </section>
      )}
    </article>
  );
}
