import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getAddOnConsent } from '../api/addOns';
import { approveOAuthConnection } from '../api/mcp';
import { wordsFor } from '../config/addOnLanguages';
import { ADD_ON_RIGHTS, BASE_RIGHT, addOnFieldLabel, addOnRightText, hostOf } from '../config/addOnRights';
import { friendlyError, httpError, messageForCode } from '../utils/friendlyError';
import AuthLogo from '../components/AuthLogo';
import { CheckedMark } from '../components/AddOnPageView';
import LoadError from '../components/LoadError';
import './Login.css';
import './ConnectAiAuthorize.css';
import './ConnectAddOn.css';

// The approve screen of an add-on. GET /api/mcp/oauth/authorize sends the
// browser here with the add-on's request in the address; the member reads who
// asks and for what, allows it or not, and the answer goes to POST
// /api/mcp/oauth/approve. Everything is checked again there: this page is for
// the member to decide on, not a trust boundary. The AI assistants' screen is
// ConnectAiAuthorize.
//
// The builder's words may say anything ("Checked by Cellarion"), so they stand
// in a frame that says whose they are, and in no sentence of ours: whoever calls
// their company "Checked and approved. The builder" would write half of it.

// What /authorize puts in ?error=. Any other word there is somebody's own text
// and is not shown.
const LINK_ERRORS = ['invalid_client', 'redirect_uri', 'request_too_long'];
// The refusals of GET /consent that mean the same to a member as a broken link.
const LINK_REFUSALS = ['addon_not_found', 'addon_link_invalid'];

/**
 * The add-on's request, as /approve takes it, and `invalid` when it is none:
 * the word a builder can look up, or '' for one that is not ours.
 */
function requestIn(search) {
  const params = new URLSearchParams(search);
  const request = {};
  for (const name of ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'scope', 'state', 'nonce', 'resource']) {
    request[name] = params.get(name) || '';
  }
  const error = params.get('error');
  if (error !== null) return { request, invalid: LINK_ERRORS.includes(error) ? error : '' };
  const complete = request.client_id && request.redirect_uri && request.code_challenge && request.code_challenge_method === 'S256';
  return { request, invalid: complete ? null : 'invalid_request' };
}

/** What cannot be left out. A server of an older version does not say it: then all of it is optional. */
const needsOf = (consent) => consent.needs || [];

/** What the server says about a refusal, or null when it gives no reason of its own. */
const reasonOf = (body, t) => (body?.code ? messageForCode(body, t) || body.error : null);

function InvalidLink({ word }) {
  const { t } = useTranslation();
  return (
    <div className="alert alert-error" role="alert">
      {t('errors.codes.addon_link_invalid', 'This link is not complete, or the add-on is not there any more. Go back to the add-on and connect again.')}
      {word && <code className="connect-add-on-reason">{word}</code>}
    </div>
  );
}

/** Why a press did not work. The pressed button was off meanwhile and lost the focus, so this takes it. */
function Refusal({ children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.focus(); }, []);
  return <div className="alert alert-error" role="alert" ref={ref} tabIndex={-1}>{children}</div>;
}

function BuilderWords({ addOn }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const link = (address) => <a href={address} target="_blank" rel="noopener noreferrer">{hostOf(address)}</a>;
  const row = (field, value) => (
    <div>
      <dt>{addOnFieldLabel(t, field)}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <section className="connect-add-on-words" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('addOns.consent.builderSays', 'What its builder says')}</h2>
      <dl>
        {row('name', addOn.name)}
        {row('purpose', wordsFor(addOn, i18n.language).purpose)}
        {row('operator', addOn.operator)}
        {row('website', link(addOn.website))}
        {row('privacyUrl', link(addOn.privacyUrl))}
        {row('cost', addOn.cost)}
      </dl>
    </section>
  );
}

function RightBox({ right, checked, disabled, onToggle }) {
  const { t } = useTranslation();
  const id = useId();
  const { label, hint } = addOnRightText(t, right);
  return (
    <label className={`oauth-consent-level ${checked ? 'selected' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      <span className="oauth-consent-level-text">
        <strong id={`${id}-label`}>{label}</strong>
        {hint && <small id={`${id}-hint`}>{hint}</small>}
      </span>
    </label>
  );
}

/**
 * What the add-on gets with an Allow, as a list without boxes: `identity`, which
 * is part of every connection, and what its builder says cannot be left out. The
 * member allows all of it or cancels. A right the add-on has already but did not
 * ask for this time stays with it whatever is answered here, so it stands there too.
 */
function Included({ rights, isAll }) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        {t('addOns.consent.allOfIt', 'If you press Allow, the add-on gets everything on this list. You cannot leave anything out, so press Cancel if you do not want that.')}
        {isAll && ` ${t('addOns.consent.nothingMore', 'This is all the add-on asks for, and you cannot give it more.')}`}
      </p>
      <ul className="connect-add-on-included">
        {rights.map((right) => {
          const { label, hint } = addOnRightText(t, right);
          return <li key={right}><strong>{label}</strong>{hint && <small>{hint}</small>}</li>;
        })}
      </ul>
    </>
  );
}

/** The rights a member can leave out. None is ticked before they do it, except what the add-on may do already. */
function Optional({ choices, held, ticked, onChange, disabled, isAll }) {
  const { t } = useTranslation();
  const id = useId();
  // A right this build has no words for is not ticked together with the others.
  const known = choices.filter((right) => ADD_ON_RIGHTS.includes(right));
  const allTicked = known.every((right) => ticked.includes(right));
  return (
    <div role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}>
      <h3 id={`${id}-title`}>{t('addOns.consent.optional', 'Optional')}</h3>
      <div id={`${id}-hint`}>
        <p>
          {t('addOns.consent.tick', 'Tick what you want to allow.')} {t('addOns.consent.worksWithout', 'The add-on works without it too.')}
          {isAll && ` ${t('addOns.consent.nothingMore', 'This is all the add-on asks for, and you cannot give it more.')}`}
        </p>
        {held.some((right) => choices.includes(right)) && (
          <p>
            {t('addOns.consent.before', 'You have connected this add-on before. What it may do already is ticked.')}
            {` ${t('addOns.consent.untick', 'Untick what you want to take back.')}`}
          </p>
        )}
      </div>
      {known.length > 1 && (
        <label className="connect-add-on-all">
          <input
            type="checkbox"
            checked={allTicked}
            disabled={disabled}
            onChange={() => onChange([...ticked.filter((right) => !known.includes(right)), ...(allTicked ? [] : known)])}
          />
          {' '}{t('addOns.consent.selectAll', 'Select all')}
        </label>
      )}
      <div className="oauth-consent-levels">
        {choices.map((right) => (
          <RightBox
            key={right}
            right={right}
            checked={ticked.includes(right)}
            disabled={disabled}
            onToggle={() => onChange(ticked.includes(right) ? ticked.filter((r) => r !== right) : [...ticked, right])}
          />
        ))}
      </div>
    </div>
  );
}

function Rights({ rights, needs, held, ticked, onChange, disabled }) {
  const { t } = useTranslation();
  const id = useId();
  const kept = held.filter((right) => !rights.includes(right));
  const choices = rights.filter((right) => right !== BASE_RIGHT && !needs.includes(right));
  // Not true of one that has more already than it asks for now.
  const isAll = kept.length === 0;
  return (
    <section className="connect-add-on-rights" aria-labelledby={id}>
      <h2 id={id}>{addOnFieldLabel(t, 'rights')}</h2>
      <Included rights={[...rights.filter((right) => !choices.includes(right)), ...kept]} isAll={isAll && choices.length === 0} />
      {choices.length > 0 && <Optional choices={choices} held={held} ticked={ticked} onChange={onChange} disabled={disabled} isAll={isAll} />}
    </section>
  );
}

function Consent({ request }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();

  const [consent, setConsent] = useState(null); // the answer of GET /consent
  const [loadError, setLoadError] = useState(null);
  const [ticked, setTicked] = useState([]);
  const [busy, setBusy] = useState(null); // 'allow' or 'cancel' while that answer is on its way
  // The body of an answer that did not do what was asked: {} when there was none.
  const [refused, setRefused] = useState(null);

  // Not on the user or on t: accepting a new privacy policy or a change of
  // language replaces them, and reading again would undo the member's ticks.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let latest = true;
    (async () => {
      try {
        const res = await getAddOnConsent(apiFetch, request);
        const data = await res.json().catch(() => null);
        if (!latest) return;
        // Without a code the server's words are for a developer: friendlyError has better ones.
        if (!res.ok || !data) throw httpError(res, data?.code ? data : null);
        setTicked(data.held.filter((right) => data.rights.includes(right)));
        setConsent(data);
      } catch (err) {
        if (latest) setLoadError(err);
      }
    })();
    return () => { latest = false; };
  }, [apiFetch, request, attempt]);

  const readAgain = () => {
    setConsent(null);
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  // Whoever goes back while an Allow is on its way has left: the answer must not
  // take them to the add-on. (Set here too: StrictMode runs the clean-up once
  // and then the effect again.)
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);

  const answer = async (approved) => {
    setBusy(approved ? 'allow' : 'cancel');
    setRefused(null);
    let body = null;
    try {
      const res = await approveOAuthConnection(apiFetch, {
        ...request,
        approved,
        ...(approved && {
          scopes: consent.rights.filter((right) => right === BASE_RIGHT || needsOf(consent).includes(right) || ticked.includes(right)),
          version: consent.version,
        }),
      });
      body = await res.json().catch(() => null);
      if (!here.current) return;
      if (res.ok && body?.redirect) {
        // replace: Back then goes to the page before this one, not to a request
        // that is answered. The buttons stay off while the browser leaves.
        window.location.replace(body.redirect);
        return;
      }
    } catch { /* no answer at all: said in the same words as one without a reason */ }
    setRefused(body || {});
    setBusy(null);
    if (body?.code === 'addon_changed') readAgain();
  };

  if (loadError) {
    if (loadError.status === 400 || loadError.status === 404) {
      const code = loadError.body?.code;
      return <InvalidLink word={LINK_REFUSALS.includes(code) ? code : ''} />;
    }
    return <LoadError message={friendlyError(loadError, t)} onRetry={readAgain} />;
  }
  if (!consent) return <p className="oauth-consent-muted">{t('common.loading', 'Loading...')}</p>;

  const refusal = refused && (
    <Refusal>{reasonOf(refused, t) || t('oauthConsent.failed', 'Could not complete the authorization. Please try again.')}</Refusal>
  );
  const cancel = (
    <button type="button" className="btn btn-secondary" onClick={() => answer(false)} disabled={busy !== null}>
      {t('common.cancel', 'Cancel')}
    </button>
  );

  if (consent.blocked) {
    return (
      <>
        <p className="alert alert-info">{reasonOf(consent.blocked, t)}</p>
        {refusal}
        <div className="oauth-consent-actions">{cancel}</div>
      </>
    );
  }

  // The one refusal that is about what is written above the buttons.
  const changed = refused?.code === 'addon_changed';
  const { addOn, rights, held, returnTo } = consent;
  return (
    <>
      {changed && refusal}
      {!addOn.checked && (
        <p className="alert alert-warning connect-add-on-warning">
          {t('addOns.consent.notChecked', 'Cellarion has not checked this add-on. Connect it only if you know who runs it and trust them.')}
        </p>
      )}
      {addOn.checkedAt && !addOn.builtIn && <CheckedMark checkedAt={addOn.checkedAt} />}
      {addOn.builtIn && (
        <p className="alert alert-info">
          {/* The last sentence, because any program can ask in the app's name: its id is public. */}
          {t('addOns.consent.builtIn', 'This is Cellarion\'s own app. The people behind cellarion.app make it and run it. Allow it only if you just pressed Connect in the app.')}
        </p>
      )}
      <BuilderWords addOn={addOn} />
      <Rights rights={rights} needs={needsOf(consent)} held={held} ticked={ticked} onChange={setTicked} disabled={busy !== null} />
      <p>
        {t('addOns.consent.responsible', 'Whoever runs this add-on is responsible for what it receives. You can remove it at any time in Settings, but what it already has stays with them: ask them to delete it.')}
      </p>
      {/* Of our own app the second half would not be true. */}
      {!addOn.builtIn && <p>{t('addOns.consent.payment', 'Any payment is between you and them. Cellarion takes no part in it.')}</p>}
      <p className="oauth-consent-redirect">
        {returnTo.thisDevice
          ? t('addOns.consent.sentToDevice', 'Afterwards you are sent to a program on this device. Allow it only if you just started this there.')
          : t('addOns.consent.sentTo', 'Afterwards you are sent to {{host}}.', { host: returnTo.host })}
      </p>
      {!changed && refusal}
      <div className="oauth-consent-actions">
        {cancel}
        <button type="button" className="btn btn-primary" onClick={() => answer(true)} disabled={busy !== null}>
          {busy === 'allow' ? t('oauthConsent.working', 'Working…') : t('addOns.consent.allow', 'Allow')}
        </button>
      </div>
    </>
  );
}

function Request({ search }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { request, invalid } = useMemo(() => requestIn(search), [search]);

  if (invalid !== null) return <InvalidLink word={invalid} />;
  // Asked here and not left to the server, which refuses a demo account without
  // a word on what to do instead.
  if (user.isDemo) {
    return (
      <p className="alert alert-info">
        {t('addOns.consent.demo', 'You cannot connect an add-on in the demo. Create a free account to use one.')}
      </p>
    );
  }
  return <Consent request={request} />;
}

export default function ConnectAddOn() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { search } = useLocation();
  // Never the add-on's name: nothing in a tab says that the words are the builder's.
  const title = t('addOns.consent.title', 'Connect an add-on');
  return (
    <div className="login-page">
      <Helmet>
        <title>{`${title} | Cellarion`}</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <main className="login-card oauth-consent-card connect-add-on">
        <div className="login-header">
          <AuthLogo />
          {/* The user name, which the add-on will see, and not the name they show others. */}
          <p>{t('settings.signedInAs', 'Signed in as')} <strong>{user.username}</strong></p>
        </div>
        <h1 className="oauth-consent-title">{title}</h1>
        {/* Keyed by the address: neither ticks nor a late answer carry over
            from one request to the next. */}
        <Request key={search} search={search} />
      </main>
    </div>
  );
}
