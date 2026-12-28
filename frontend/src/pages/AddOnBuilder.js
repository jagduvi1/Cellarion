import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { askForAddOnCheck, listAddOns, saveAddOnPage, takeBackAddOnCheck, uploadAddOnPicture } from '../api/addOns';
import { API_URL } from '../api/apiConstants';
import AddOnPageView, { AddOnLogo, previewOf } from '../components/AddOnPageView';
import AddOnTextsEditor from '../components/AddOnTextsEditor';
import LoadError from '../components/LoadError';
import Modal from '../components/Modal';
import { ADD_ON_LANGUAGES } from '../config/addOnLanguages';
import { ADD_ON_PLATFORMS, checkedLabel, platformLabel } from '../config/addOnPlatforms';
import { languageName } from '../utils/blogLanguage';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import './AddOns.css';
import './AddOnBuilder.css';

// The page of a builder's own add-on (/add-ons/build/:id): what members will read, the
// pictures, and asking Cellarion to check it (backend services/addOnPage). What the
// add-on is and may do is changed in the list (/add-ons/build), and asks for the password.

const PICTURES = 4;
const ABOUT = { min: 40, max: 2000 };

const formOf = ({ page }) => ({
  about: page.about, texts: page.texts, languages: page.languages, platforms: page.platforms, isFree: page.isFree, comingSoon: page.comingSoon, getUrl: page.getUrl,
});

/** The four steps to the list, and which one the builder is at. */
function Steps({ addOn }) {
  const { t } = useTranslation();
  const at = { checked: 4, waiting: 3 }[addOn.check.state] || (addOn.members.taken > 0 ? 3 : 2);
  const steps = [
    t('addOns.build.step1', 'Registered'),
    addOn.members.max === null
      ? t('addOns.build.step2Free', 'Members: {{taken}}', { taken: addOn.members.taken })
      : t('addOns.build.step2', 'Tried by {{taken}} of {{max}} members', addOn.members),
    addOn.check.state === 'waiting' ? t('addOns.build.step3Waits', 'We are looking at it') : t('addOns.build.step3', 'Your page, and ask for the check'),
    t('addOns.build.step4', 'Shown to everybody'),
  ];
  return (
    <ol className="add-on-steps">
      {steps.map((words, i) => {
        const number = i + 1;
        const place = number < at || (at === 4 && number === 4) ? 'done' : (number === at && 'now') || 'later';
        return <li key={number} className={`add-on-step add-on-step--${place}`} aria-current={place === 'now' ? 'step' : undefined}>{number}. {words}</li>;
      })}
    </ol>
  );
}

/** What Cellarion said last, in words. */
function Answer({ addOn }) {
  const { t } = useTranslation();
  const { state, isShown, isChecked, checkedAt, refused } = addOn.check;
  const seeShown = addOn.slug && <Link to={`/add-ons/${addOn.slug}`}>{t('addOns.build.seeShown', 'See what everybody sees')}</Link>;
  return (
    <>
      {isChecked && (
        <p className="alert alert-success">
          {checkedLabel(t, checkedAt)}. {seeShown}
        </p>
      )}
      {isShown && !isChecked && (
        <p className="alert alert-info">
          {t('addOns.build.soonShown', 'Everybody sees this add-on as coming soon. When it is out, say so on the page below, write where a member gets it, and ask for the check.')} {seeShown}
        </p>
      )}
      {state === 'changed' && (
        <p className="alert alert-warning">{t('addOns.build.changed', 'You changed what the add-on is or may do, so it does not count as checked now, and nobody sees its page. Ask for the check again.')}</p>
      )}
      {refused && state !== 'waiting' && (
        <p className="alert alert-warning">{t('addOns.build.refused', 'We could not say yes. The reason: {{reason}}', { replace: { reason: refused.reason } })}</p>
      )}
    </>
  );
}

function Pictures({ addOn, busy, onUpload, onKeep }) {
  const { t } = useTranslation();
  const inputs = { logo: useRef(null), picture: useRef(null) };
  const pictures = addOn.page.pictures;
  const names = pictures.map((picture) => picture.name);
  const swapped = (i) => names.map((name, j) => (j === i - 1 ? names[i] : (j === i && names[i - 1]) || name));

  const choose = (kind) => (
    <input
      ref={inputs[kind]}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      hidden
      data-testid={`add-on-${kind}`}
      onChange={(e) => {
        const [file] = e.target.files;
        e.target.value = '';
        if (file) onUpload(kind, file);
      }}
    />
  );

  return (
    <>
      <div className="form-group">
        <span className="add-on-build-label">{t('addOns.build.logo', 'Logo')}</span>
        <div className="add-on-build-logo">
          <AddOnLogo addOn={{ name: addOn.name, logoUrl: addOn.page.logoUrl }} />
          {choose('logo')}
          <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => inputs.logo.current.click()}>
            {addOn.page.logoUrl ? t('addOns.build.changeLogo', 'Change the logo') : t('addOns.build.addLogo', 'Add a logo')}
          </button>
        </div>
      </div>
      <div className="form-group">
        <span className="add-on-build-label">{t('addOns.build.pictures', 'Up to {{max}} pictures', { max: PICTURES })}</span>
        <ul className="add-on-build-pictures">
          {pictures.map((picture, i) => (
            <li key={picture.name}>
              <img src={`${API_URL}${picture.url}`} alt={t('addOns.page.picture', 'Picture {{number}} of {{name}}', { number: i + 1, name: addOn.name })} />
              {i > 0 && (
                <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => onKeep(swapped(i))}>
                  {t('addOns.build.forward', 'Move forward')}
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => onKeep(names.filter((name) => name !== picture.name))}>
                {t('addOns.build.removePicture', 'Remove')}
              </button>
            </li>
          ))}
        </ul>
        {choose('picture')}
        {pictures.length < PICTURES && (
          <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => inputs.picture.current.click()}>
            {t('addOns.build.addPicture', 'Add a picture')}
          </button>
        )}
      </div>
    </>
  );
}

/** Some names of a list to tick. The value keeps the order of the list, as the server answers it: else the form would look unsaved. */
function Ticks({ id, label, names, wordFor, value, onChange }) {
  return (
    <div className="form-group" role="group" aria-labelledby={id}>
      <span id={id} className="add-on-build-label">{label}</span>
      {names.map((name) => (
        <label key={name} className="add-on-build-option">
          <input type="checkbox" checked={value.includes(name)} onChange={(e) => onChange(names.filter((one) => (one === name ? e.target.checked : value.includes(one))))} />
          {' '}{wordFor(name)}
        </label>
      ))}
    </div>
  );
}

function Editor({ addOn, onChanged }) {
  const { t, i18n } = useTranslation();
  const { apiFetch } = useAuth();
  const formId = useId();
  const id = (field) => `${formId}-${field}`;
  const [form, setForm] = useState(() => formOf(addOn));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [missing, setMissing] = useState([]);
  const [said, setSaid] = useState(null);
  const [isLooking, setIsLooking] = useState(false);
  const set = (field, value) => setForm((now) => ({ ...now, [field]: value }));
  const isSaved = JSON.stringify(form) === JSON.stringify(formOf(addOn));
  const isWaiting = addOn.check.state === 'waiting';

  const fieldNames = {
    logo: t('addOns.build.logo', 'Logo'),
    about: t('addOns.build.about', 'More about it'),
    purpose: t('settings.addOns.purposeLabel', 'What it adds'),
    texts: t('addOns.build.texts', 'The texts in other languages'),
    languages: t('addOns.build.languages', 'Languages it speaks'),
    platforms: t('addOns.build.platforms', 'Where members use it'),
    getUrl: t('addOns.build.getUrl', 'Where a member gets it'),
    pictures: t('addOns.build.picturesName', 'Pictures'),
  };

  /** One request; answers the add-on as it is now, or null. */
  const run = async (send, done) => {
    setBusy(true);
    setError(null);
    setMissing([]);
    setSaid(null);
    try {
      const res = await send();
      const body = await res.json().catch(() => null);
      if (!res.ok || !body) {
        const named = body?.field ? { ...body, field: fieldNames[body.field] || body.field } : body;
        setError(messageForResponse(res, named, undefined, t));
        if (Array.isArray(body?.fields)) setMissing(body.fields.map((field) => fieldNames[field] || field));
        return null;
      }
      onChanged(body.addOn);
      if (done) setSaid(done);
      return body.addOn;
    } catch (err) {
      setError(friendlyError(err, t));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(() => saveAddOnPage(apiFetch, addOn.id, form), t('common.saved', 'Saved'));
  const ask = async () => {
    if (!isSaved && !(await save())) return;
    await run(() => askForAddOnCheck(apiFetch, addOn.id));
  };

  return (
    <>
      <form className="card add-on-build-card" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <h2>{t('addOns.build.title', 'Your page on Cellarion')}</h2>
        <p className="add-on-build-hint">{t('addOns.build.hint', 'Everybody can read this page once we have checked it, also people without an account. You can change it at any time: everybody sees the old one until we have looked at the change.')}</p>

        <Pictures
          addOn={addOn}
          busy={busy}
          onUpload={(kind, file) => run(() => uploadAddOnPicture(apiFetch, addOn.id, kind, file))}
          onKeep={(pictures) => run(() => saveAddOnPage(apiFetch, addOn.id, { pictures }))}
        />

        <div className="form-group">
          <span className="add-on-build-label">{t('addOns.build.sentence', 'In one sentence, and what it costs')}</span>
          <p>{addOn.purpose} · {addOn.cost}</p>
          <p className="add-on-build-hint">
            {t('addOns.build.sentenceHint', 'These are the words you registered.')} <Link to="/add-ons/build">{t('addOns.build.toList', 'Change them with Edit in your list')}</Link>
          </p>
        </div>

        <div className="form-group">
          <label htmlFor={id('about')}>{fieldNames.about}</label>
          <textarea id={id('about')} className="input" rows={8} maxLength={ABOUT.max} value={form.about} onChange={(e) => set('about', e.target.value)} aria-describedby={id('about-hint')} />
          <p id={id('about-hint')} className="add-on-build-hint">
            {t('addOns.build.aboutHint', 'What does a member get from it, and how does it work? At least {{min}} characters. An empty line begins a new paragraph.', ABOUT)}
          </p>
        </div>

        <AddOnTextsEditor texts={form.texts} onChange={(texts) => set('texts', texts)} />

        <Ticks id={id('languages')} label={fieldNames.languages} names={ADD_ON_LANGUAGES} wordFor={(language) => languageName(language, i18n.language)} value={form.languages} onChange={(languages) => set('languages', languages)} />

        <Ticks id={id('platforms')} label={fieldNames.platforms} names={ADD_ON_PLATFORMS} wordFor={(platform) => platformLabel(t, platform)} value={form.platforms} onChange={(platforms) => set('platforms', platforms)} />

        <div className="form-group">
          <label className="add-on-build-option">
            <input type="checkbox" checked={form.isFree} onChange={(e) => set('isFree', e.target.checked)} />
            {' '}{t('addOns.build.isFree', 'It costs nothing, and nothing in it does')}
          </label>
        </div>

        {/* One that has been tried and has the mark is out. */}
        {(!addOn.check.isChecked || form.comingSoon) && (
          <div className="form-group">
            <label className="add-on-build-option">
              <input type="checkbox" checked={!!form.comingSoon} onChange={(e) => set('comingSoon', e.target.checked)} aria-describedby={id('soon-hint')} />
              {' '}{t('addOns.build.comingSoon', 'It is not out yet: show it as coming soon')}
            </label>
            <p id={id('soon-hint')} className="add-on-build-hint">
              {t('addOns.build.comingSoonHint', 'We only read your page then, because there is nothing to try yet. So the add-on does not count as checked, and the limit of 25 members stays.')}
            </p>
          </div>
        )}

        {!form.comingSoon && <div className="form-group">
          <label htmlFor={id('getUrl')}>{fieldNames.getUrl}</label>
          <input id={id('getUrl')} type="url" className="input" maxLength={300} placeholder="https://" value={form.getUrl} onChange={(e) => set('getUrl', e.target.value)} aria-describedby={id('getUrl-hint')} />
          <p id={id('getUrl-hint')} className="add-on-build-hint">
            {t('addOns.build.getUrlHint', 'The page in the app shop, or the page on your website where a member begins. The button on your page leads there.')}
          </p>
        </div>}

        <div className="add-on-build-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || isSaved}>{t('common.save', 'Save')}</button>
          <button type="button" className="btn btn-secondary" onClick={() => setIsLooking(true)}>{t('addOns.build.see', 'See your page')}</button>
          {said && <span role="status">{said}</span>}
        </div>
      </form>

      <section className="card add-on-build-card">
        <h2>{t('addOns.build.askTitle', 'Ask for the check')}</h2>
        <p>
          {form.comingSoon
            ? t('addOns.build.askSoon', 'We read your page, and you get the answer as a notification. With a yes, everybody sees the page with the words "Coming soon".')
            : t('addOns.build.askText', 'We try the add-on and read your page, and you get the answer as a notification. When it is checked, everybody sees the page, and the add-on can have as many members as want it.')}
        </p>
        {isWaiting ? (
          <>
            <p className="alert alert-info">{t('addOns.build.waiting', 'You have asked, and we are looking at it.')}</p>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(() => takeBackAddOnCheck(apiFetch, addOn.id))}>
              {t('addOns.build.takeBack', 'Take the question back')}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={busy || !!addOn.stopped} onClick={ask}>{t('addOns.build.ask', 'Ask for the check')}</button>
        )}
      </section>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}{missing.length > 0 && ` ${missing.join(', ')}`}
        </div>
      )}

      {isLooking && (
        <Modal title={t('addOns.build.see', 'See your page')} wide trapFocus showClose onClose={() => setIsLooking(false)}>
          <AddOnPageView addOn={previewOf({ ...addOn, page: { ...addOn.page, ...form } })} heading="h3" allTexts />
        </Modal>
      )}
    </>
  );
}

export default function AddOnBuilder() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { apiFetch } = useAuth();
  const [addOn, setAddOn] = useState(null);
  const [isGone, setIsGone] = useState(false);
  const [error, setError] = useState(null);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await listAddOns(apiFetch);
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      if (!res.ok || !body) {
        if (res.status === 404) setIsGone(true);
        else setError(messageForResponse(res, body, undefined, t));
        return;
      }
      const own = body.addOns.find((one) => one.id === id);
      setAddOn(own && !own.incomplete ? own : null);
      setIsGone(!own || own.incomplete);
      setError(null);
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err, t));
    }
  }, [apiFetch, id, t]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  return (
    <div className="add-ons-page">
      <Link to="/add-ons/build" className="add-ons-back">← {t('addOns.tabs.build', 'Build your own')}</Link>
      {error && <LoadError message={error} onRetry={load} />}
      {isGone && <p>{t('addOns.page.gone', 'This add-on is not here, or not any more.')}</p>}
      {!addOn && !isGone && !error && <p>{t('common.loading', 'Loading...')}</p>}
      {addOn && (
        <>
          <h1>{addOn.name}</h1>
          <Steps addOn={addOn} />
          <Answer addOn={addOn} />
          {/* The answers to a change have no figures about members, so those stay as they were read. */}
          <Editor key={addOn.id} addOn={addOn} onChanged={(changed) => setAddOn((now) => ({ ...now, ...changed }))} />
        </>
      )}
    </div>
  );
}
