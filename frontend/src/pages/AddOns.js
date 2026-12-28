import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getAddOnDirectory, listConnectedAddOns } from '../api/addOns';
import { AddOnLogo, CheckedMark, ComingSoon } from '../components/AddOnPageView';
import AddOnTabs from '../components/AddOnTabs';
import LoadError from '../components/LoadError';
import SEOHead from '../components/SEOHead';
import { wordsFor } from '../config/addOnLanguages';
import { ADD_ON_PLATFORMS, platformLabel } from '../config/addOnPlatforms';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import './AddOns.css';

// The add-ons everybody can look through (/add-ons), signed in or not. Only those we said
// yes to are here, in alphabetical order, and after them the ones that are coming soon
// (backend services/addOnDirectory).

function Card({ addOn, connected }) {
  const { t, i18n } = useTranslation();
  return (
    <li className="card add-ons-card">
      <div className="add-ons-card-head">
        <AddOnLogo addOn={addOn} />
        <div>
          <h2><Link to={`/add-ons/${addOn.slug}`}>{addOn.name}</Link></h2>
          <span className="add-ons-by">{t('addOns.page.by', 'by {{operator}}', { operator: addOn.operator })}</span>
        </div>
      </div>
      <p>{wordsFor(addOn, i18n.language).purpose}</p>
      <div className="add-ons-tags">
        {addOn.platforms.map((platform) => <span key={platform} className="add-ons-tag">{platformLabel(t, platform)}</span>)}
        <span className="add-ons-tag">{addOn.isFree ? t('addOns.list.free', 'Free') : addOn.cost}</span>
      </div>
      {addOn.comingSoon ? <ComingSoon /> : <CheckedMark checkedAt={addOn.checkedAt} />}
      {connected && <span className="add-on-connected">{t('addOns.list.connected', 'Connected')}</span>}
    </li>
  );
}

export default function AddOns() {
  const { t } = useTranslation();
  const { user, apiFetch } = useAuth();
  const [addOns, setAddOns] = useState(null);
  const [connected, setConnected] = useState([]);
  const [error, setError] = useState(null);
  const [isClosed, setIsClosed] = useState(false);
  const [platform, setPlatform] = useState(null);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await getAddOnDirectory(apiFetch);
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      if (res.ok && body) {
        setAddOns(body.addOns);
        setError(null);
      } else if (res.status === 404) setIsClosed(true);
      else setError(messageForResponse(res, body, undefined, t));
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err, t));
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  // Which of them this member has. Without it the page is whole, so a failure is nothing to say.
  const isSignedIn = !!user;
  useEffect(() => {
    if (!isSignedIn) return undefined;
    let gone = false;
    listConnectedAddOns(apiFetch)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (!gone && body) setConnected(body.connected.map((addOn) => addOn.clientId)); })
      .catch(() => {});
    return () => { gone = true; };
  }, [apiFetch, isSignedIn]);

  // While add-ons are closed there is no such page.
  if (isClosed) return <Navigate to="/" replace />;

  // Only what somebody could find something with.
  const platforms = ADD_ON_PLATFORMS.filter((name) => addOns?.some((addOn) => addOn.platforms.includes(name)));
  const hasFree = addOns?.some((addOn) => addOn.isFree) && addOns.some((addOn) => !addOn.isFree);
  const hasMine = addOns?.some((addOn) => connected.includes(addOn.clientId));
  const found = (addOns || []).filter((addOn) => (!platform || addOn.platforms.includes(platform)) && (!onlyFree || addOn.isFree) && (!onlyMine || connected.includes(addOn.clientId)));
  const chip = (label, isOn, onPress) => (
    <button key={label} type="button" className={`add-ons-chip${isOn ? ' active' : ''}`} aria-pressed={isOn} onClick={onPress}>{label}</button>
  );

  return (
    <div className="add-ons-page">
      <SEOHead
        title={t('addOns.list.seoTitle', 'Add-ons for your wine cellar | Cellarion')}
        description={t('addOns.list.intro', 'Apps and services that do something extra with your cellar. Most of them are made by other people. Before you connect one, you see everything it asks for, and you can remove it at any time.')}
        path="/add-ons"
      />
      <AddOnTabs />
      <p className="add-ons-intro">
        {t('addOns.list.intro', 'Apps and services that do something extra with your cellar. Most of them are made by other people. Before you connect one, you see everything it asks for, and you can remove it at any time.')}
      </p>

      {error && <LoadError message={error} onRetry={load} />}
      {!addOns && !error && <p>{t('common.loading', 'Loading...')}</p>}

      {addOns && (platforms.length > 1 || hasFree || hasMine) && (
        <div className="add-ons-chips" role="group" aria-label={t('addOns.list.filter', 'Show only')}>
          {platforms.length > 1 && (
            <>
              {chip(t('addOns.list.all', 'All'), !platform, () => setPlatform(null))}
              {platforms.map((name) => chip(platformLabel(t, name), platform === name, () => setPlatform(platform === name ? null : name)))}
            </>
          )}
          {hasMine && chip(t('addOns.list.connected', 'Connected'), onlyMine, () => setOnlyMine(!onlyMine))}
          {hasFree && chip(t('addOns.list.free', 'Free'), onlyFree, () => setOnlyFree(!onlyFree))}
        </div>
      )}

      {addOns?.length === 0 && <p>{t('addOns.list.empty', 'There are no add-ons yet.')}</p>}
      {addOns?.length > 0 && found.length === 0 && <p>{t('addOns.list.none', 'No add-on fits all of that.')}</p>}
      {found.length > 0 && (
        <ul className="add-ons-grid">
          {found.map((addOn) => <Card key={addOn.slug} addOn={addOn} connected={connected.includes(addOn.clientId)} />)}
        </ul>
      )}

      {addOns && (
        <aside className="add-ons-build">
          <div>
            <h2>{t('addOns.list.buildTitle', 'Do you build something?')}</h2>
            <p>{t('addOns.list.buildText', 'Register your add-on, try it with up to 25 members, and ask us to check it. Then it is shown here.')}</p>
            <p>{t('addOns.list.buildSoon', 'It can be shown as coming soon while you still work on it.')}</p>
          </div>
          {isSignedIn
            ? <Link className="btn btn-secondary" to="/add-ons/build">{t('settings.addOns.title', 'Build an add-on')}</Link>
            : <a className="btn btn-secondary" href="/developers#section/Build-an-add-on">{t('settings.addOns.title', 'Build an add-on')}</a>}
        </aside>
      )}
    </div>
  );
}
