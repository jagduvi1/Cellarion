import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import LoadError from '../../components/LoadError';
import TastingWriteupView from '../../components/tastings/TastingWriteupView';
import ReportWriteupModal from '../../components/tastings/ReportWriteupModal';
import { getTastingWriteup } from '../../api/tastings';
import { givenUpInTime } from '../../utils/tastingSession';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import './Tastings.css';

/**
 * A published write-up, for anyone who has its link: what an evening came to, in
 * its host's words and the group's figures, without anybody's name. It needs no
 * account, stands in no index and is kept nowhere: a page that was taken down
 * says so at the next visit. A page may be about somebody who was at the table and
 * never signed up, so it is reported from here without signing in.
 *
 * It is not behind the `tastings` flag: while that is off the server answers
 * for no link, and that reads like any other page that is gone.
 */
export default function TastingWriteup() {
  const { t } = useTranslation();
  const { token } = useParams();
  const { user, loading } = useAuth();
  // What is known of this link: { page }, { gone: true } or { error }, null until the server has answered.
  const [found, setFound] = useState(null);
  const [asked, setAsked] = useState(0);
  const [reporting, setReporting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setFound(null);
    (async () => {
      let answer;
      try {
        answer = await givenUpInTime(async (signal) => {
          const res = await getTastingWriteup(token, { signal });
          const body = await res.json().catch(() => null);
          if (res.status === 404) return { gone: true };
          return res.ok && body?.page ? { page: body.page } : { error: messageForResponse(res, body, null, t) };
        }, controller.signal);
      } catch (err) {
        answer = { error: friendlyError(err, t) };
      }
      // Another link was opened meanwhile, or the page was left.
      if (!controller.signal.aborted) setFound(answer);
    })();
    return () => controller.abort();
  }, [token, asked, t]);

  return (
    <div className="tasting-page">
      <Helmet>
        {found?.page && <title>{`${found.page.name} · Cellarion`}</title>}
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <p className="tasting-join-brand"><Link to="/">Cellarion</Link></p>
      {!found && <p className="loading">{t('common.loading', 'Loading…')}</p>}
      {found?.gone && <p className="empty-state">{t('tastings.writeup.gone', 'This page is not available. Its host may have taken it down.')}</p>}
      {found?.error && <LoadError message={found.error} onRetry={() => setAsked((n) => n + 1)} />}
      {found?.page && (
        <>
          <TastingWriteupView page={found.page} />
          <footer className="tasting-writeup-foot">
            <p>{t('tastings.intro', 'Taste alone or with a group, open or blind. Everyone scores from their own phone, guests join by link without an account, and the results are worked out for you.')}</p>
            <p className="tasting-writeup-foot-links">
              {!loading && !user && <Link to="/login?mode=register">{t('tastings.guest.signUp', 'Create an account')}</Link>}
              <Link to="/privacy#tastings">{t('tastings.join.privacyLink', 'Privacy Policy')}</Link>
              <button type="button" className="tasting-link-btn" onClick={() => setReporting(true)}>{t('discussions.report', 'Report')}</button>
            </p>
          </footer>
          {reporting && <ReportWriteupModal token={token} onClose={() => setReporting(false)} />}
        </>
      )}
    </div>
  );
}
