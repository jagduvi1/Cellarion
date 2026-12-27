import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getAddOnPage, listConnectedAddOns } from '../api/addOns';
import AddOnPageView from '../components/AddOnPageView';
import LoadError from '../components/LoadError';
import SEOHead from '../components/SEOHead';
import { wordsFor } from '../config/addOnLanguages';
import SITE_URL from '../config/siteUrl';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import './AddOns.css';

// One add-on (/add-ons/:slug), signed in or not: the copy of its page that we said yes to.
export default function AddOnPage() {
  const { t, i18n } = useTranslation();
  const { slug } = useParams();
  const { user, apiFetch } = useAuth();
  const [addOn, setAddOn] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isGone, setIsGone] = useState(false);
  const [error, setError] = useState(null);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setAddOn(null);
    setIsGone(false);
    setError(null);
    try {
      const res = await getAddOnPage(apiFetch, slug);
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      if (res.ok && body) setAddOn(body.addOn);
      else if (res.status === 404) setIsGone(true);
      else setError(messageForResponse(res, body, undefined, t));
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err, t));
    }
  }, [apiFetch, slug, t]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  const clientId = user ? addOn?.clientId : null;
  useEffect(() => {
    setIsConnected(false);
    if (!clientId) return undefined;
    let gone = false;
    listConnectedAddOns(apiFetch)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (!gone && body) setIsConnected(body.connected.some((held) => held.clientId === clientId)); })
      .catch(() => {});
    return () => { gone = true; };
  }, [apiFetch, clientId]);

  return (
    <div className="add-ons-page">
      <Link to="/add-ons" className="add-ons-back">← {t('addOns.page.all', 'All add-ons')}</Link>
      {error && <LoadError message={error} onRetry={load} />}
      {isGone && <p>{t('addOns.page.gone', 'This add-on is not here, or not any more.')}</p>}
      {!addOn && !isGone && !error && <p>{t('common.loading', 'Loading...')}</p>}
      {addOn && (
        <>
          <SEOHead
            title={t('addOns.page.seoTitle', '{{name}}: an add-on for Cellarion', { name: addOn.name })}
            description={wordsFor(addOn, i18n.language).purpose}
            path={`/add-ons/${addOn.slug}`}
            image={addOn.logoUrl ? `${SITE_URL}${addOn.logoUrl}` : undefined}
          />
          <AddOnPageView addOn={addOn} connected={isConnected} />
        </>
      )}
    </div>
  );
}
