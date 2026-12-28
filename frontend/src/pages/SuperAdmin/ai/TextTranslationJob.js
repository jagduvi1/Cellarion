// The part of the language panel that translates the texts there are already,
// with the server's own AI (backend services/wineTextJob): how many are left, the
// button that starts it, and how far it is. Shown once a language is saved.

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { superadminGetTextTranslation, superadminStartTextTranslation, superadminStopTextTranslation } from '../../../api/admin';
import { messageForResponse, friendlyError } from '../../../utils/friendlyError';

const LOOK_AGAIN_MS = 3000;
const isBusy = (job) => job?.status === 'running' || job?.status === 'stopping';

export default function TextTranslationJob({ apiFetch }) {
  const { t } = useTranslation();
  const [state, setState] = useState(null); // { job, missing }
  const [error, setError] = useState(null);

  const ask = useCallback(async (call) => {
    try {
      const res = await call(apiFetch);
      const body = await res.json().catch(() => null);
      if (!res.ok) return setError(messageForResponse(res, body, undefined, t));
      setError(null);
      return setState((before) => ({ ...before, ...body }));
    } catch (err) {
      return setError(friendlyError(err, t));
    }
  }, [apiFetch, t]);

  const busy = isBusy(state?.job);
  useEffect(() => { ask(superadminGetTextTranslation); }, [ask]);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => ask(superadminGetTextTranslation), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [busy, ask]);

  if (!state && !error) return null;
  const { job, missing } = state || {};
  const over = job && !busy && job.status !== 'idle';
  return (
    <div style={{ fontSize: 11, marginTop: 12 }} role="status">
      {busy ? (
        <>
          {t('adminAiLanguage.running', '{{done}} of {{total}} done', { done: job.done, total: job.total })}{' '}
          <button type="button" className="sa-btn" onClick={() => ask(superadminStopTextTranslation)} disabled={job.status === 'stopping'}>
            {job.status === 'stopping' ? t('adminAiLanguage.stopping', 'Stopping…') : t('adminAiLanguage.stop', 'Stop')}
          </button>
        </>
      ) : (
        <>
          {over && <div>{t('adminAiLanguage.finished', '{{count}} texts translated.', { count: job.saved })}</div>}
          {over && job.failed > 0 && <div>{t('adminAiLanguage.failed', '{{count}} could not be translated and stay in English. You can start again.', { count: job.failed })}</div>}
          {job?.status === 'error' && <div style={{ color: 'var(--sa-red)' }}>{t('adminAiLanguage.stopped', 'Stopped: {{reason}}', { reason: job.lastError })}</div>}
          {missing === 0 && <div>{t('adminAiLanguage.noneMissing', 'Every text has a translation in this language.')}</div>}
          {missing > 0 && (
            <>
              <div>{t('adminAiLanguage.missing', '{{count}} texts have no translation in this language yet.', { count: missing })}</div>
              <button type="button" className="sa-btn" style={{ margin: '6px 0' }} onClick={() => ask(superadminStartTextTranslation)}>
                {t('adminAiLanguage.start', 'Translate the texts you have already')}
              </button>
              <div style={{ color: 'var(--sa-text-dim)' }}>{t('adminAiLanguage.cost', 'Your own AI provider does it, so it costs what your provider takes.')}</div>
            </>
          )}
        </>
      )}
      {error && <div style={{ color: 'var(--sa-red)' }}>{error}</div>}
    </div>
  );
}
