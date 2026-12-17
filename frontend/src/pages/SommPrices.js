import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { CURRENCIES } from '../config/currencies';
import { fetchRates, convertAmountHistorical } from '../utils/currency';
import { declinePriceTrackingRequest } from '../api/somm';
import WineImage from '../components/WineImage';
import timeAgo from '../utils/timeAgo';
import { swatchType } from '../utils/wineColour';
// The page is built from SommMaturity's cards; import its styles too, or a
// visit straight to the price queue renders them unstyled.
import './SommMaturity.css';
import './SommPrices.css';
import { formatVintage } from '../utils/vintage';
import { formatNumber } from '../utils/appLocale';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';

// Mirror of the backend minimum (routes/somm/prices.js DECLINE_REASON_MIN) —
// the reason is sent verbatim to the requester(s), so an empty one is useless.
const DECLINE_REASON_MIN = 5;

function SommPrices() {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const [queue, setQueue]     = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);
  const [rates, setRates]     = useState(null);

  const fetchQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res  = await apiFetch('/api/somm/prices/queue');
      const data = await res.json();
      if (res.ok) {
        setQueue(data.queue);
        fetchRates().then(r => { if (r) setRates(r); });
      } else {
        setError(data.error || 'Failed to load queue');
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => { fetchQueue(); }, [fetchQueue]);

  const handleSaved = (wineId, vintage) => {
    // Remove the entry from the queue once a price is saved (it's now fresh)
    setQueue(prev => prev.filter(
      item => !(item.wineDefinition?._id === wineId && item.vintage === vintage)
    ));
  };

  return (
    <div className="somm-page">
      <div className="page-header">
        <h1>{t('somm.prices.title')}</h1>
        <p className="somm-subtitle">
          {t('somm.prices.subtitle')}
        </p>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="loading">{t('somm.prices.loadingQueue')}</div>
      ) : queue.length === 0 ? (
        <div className="somm-empty">{t('somm.prices.allUpToDate')}</div>
      ) : (
        <>
          <p className="sp-count">{t('somm.prices.needsUpdate', { count: queue.length })}</p>
          <div className="somm-list">
            {queue.map(item => (
              <PriceCard
                key={`${item.wineDefinition?._id}:${item.vintage}`}
                item={item}
                defaultCurrency={user?.preferences?.currency || 'USD'}
                userCurrency={user?.preferences?.currency || 'USD'}
                rates={rates}
                onSaved={handleSaved}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Individual price card ──────────────────────────────────────────────────────
function PriceCard({ item, defaultCurrency, userCurrency, rates, onSaved }) {
  const { t } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  const { apiFetch } = useAuth();
  const wine  = item.wineDefinition;
  const isNew = !item.latestPrice;

  const [expanded,  setExpanded]  = useState(isNew); // auto-expand no-history cards
  const [saving,    setSaving]    = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMsg,     setAiMsg]     = useState(null);
  const [err,       setErr]       = useState(null);

  const [form, setForm] = useState({
    price:    '',
    currency: item.latestPrice?.currency || defaultCurrency || 'USD',
    source:   '',
    sommNotes: ''
  });
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [declining, setDeclining] = useState(false);

  const set = (field) => (e) => setForm(f => ({ ...f, [field]: e.target.value }));

  const handleAiSuggest = async () => {
    setAiLoading(true);
    setAiMsg(null);
    setErr(null);
    try {
      const res = await apiFetch('/api/somm/prices/ai-suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wineDefinition: wine?._id,
          vintage: item.vintage
        })
      });
      const data = await res.json();
      if (res.ok && data.suggestion) {
        const s = data.suggestion;
        if (s.price != null) {
          setForm(f => ({
            ...f,
            price:    String(s.price),
            currency: s.currency || f.currency,
            source:   s.source   || f.source,
            sommNotes: s.sommNotes || f.sommNotes
          }));
          setAiMsg({ ok: true, text: t('somm.prices.aiSuggestFilled'), reasoning: s.reasoning });
        } else {
          setAiMsg({ ok: false, text: t('somm.prices.aiNoValue'), reasoning: s.reasoning });
        }
      } else {
        setAiMsg({ ok: false, text: data.error || t('somm.prices.aiSuggestError') });
      }
    } catch {
      setAiMsg({ ok: false, text: t('somm.prices.aiSuggestError') });
    } finally {
      setAiLoading(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.price) { setErr(t('somm.prices.priceRequired')); return; }
    setSaving(true);
    setErr(null);
    try {
      const res = await apiFetch('/api/somm/prices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wineDefinition: wine?._id,
          vintage:  item.vintage,
          price:    parseFloat(form.price),
          currency: form.currency,
          source:   form.source || undefined,
          sommNotes: form.sommNotes || undefined
        })
      });
      const data = await res.json();
      if (res.ok) {
        onSaved(wine?._id, item.vintage);
      } else {
        setErr(data.error || 'Failed to save');
      }
    } catch {
      setErr('Network error');
    } finally {
      setSaving(false);
    }
  };

  const handleDecline = async () => {
    const reason = declineReason.trim();
    if (reason.length < DECLINE_REASON_MIN) return; // button disabled below the minimum
    setDeclining(true);
    setErr(null);
    try {
      const res = await declinePriceTrackingRequest(apiFetch, item.requestId, reason);
      if (res.ok) {
        onSaved(wine?._id, item.vintage);
      } else {
        const data = await res.json();
        setErr(data.error || 'Failed to decline');
      }
    } catch {
      setErr('Network error');
    } finally {
      setDeclining(false);
    }
  };

  return (
    <div className={`somm-card ${expanded ? 'expanded' : ''}`}>
      {/* ── Header ── */}
      <div className="somm-card-header" role="button" tabIndex={0} onClick={() => setExpanded(o => !o)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(o => !o); } }}>
        <div className="somm-card-identity">
          <WineImage image={wine?.image} alt={wine?.name} className="somm-wine-thumb" wineType={swatchType(wine)} placeholder="somm-wine-thumb-placeholder" />
          <div>
            <span className="somm-wine-name">{wine?.name || 'Unknown'}</span>
            <span className="somm-wine-meta">
              {wine?.producer}{wine?.country?.name && ` · ${taxonomyName(wine.country, taxonomyNames)}`}
            </span>
          </div>
        </div>

        <div className="somm-card-right">
          <span className="badge somm-vintage-pill">{formatVintage(item.vintage, t)}</span>
          {item.latestPrice ? (
            <span className="sp-last-price">
              {item.latestPrice.price} {item.latestPrice.currency}
              <span className="sp-last-age"> · {timeAgo(item.latestPrice.setAt)}</span>
            </span>
          ) : (
            <span className="badge somm-status-pill pending">{t('somm.prices.noHistory')}</span>
          )}
          {item.bottleCount > 1 && (
            <span className="sp-bottle-count">{t('somm.prices.bottle', { count: item.bottleCount })}</span>
          )}
          {item.requesterCount > 0 && (
            <span className="sp-requester-count" title={item.firstRequester?.username ? `First requested by ${item.firstRequester.username}` : null}>
              {t('somm.prices.requesterCount', '{{count}} requester(s)', { count: item.requesterCount })}
            </span>
          )}
          <span className="somm-chevron">{expanded ? '▲' : '▼'}</span>
        </div>
      </div>
      {expanded && item.firstRequester?.note && (
        <div className="sp-requester-note">
          <strong>{t('somm.prices.requesterNoteLabel', 'Requester note')}:</strong> {item.firstRequester.note}
        </div>
      )}

      {/* ── Inline form ── */}
      {expanded && (
        <form className="somm-form" onSubmit={handleSave}>
          {err && <div className="alert alert-error">{err}</div>}

          <div className="somm-ai-row">
            <button
              type="button"
              className="btn btn-ai"
              onClick={handleAiSuggest}
              disabled={aiLoading}
            >
              {aiLoading ? t('somm.prices.aiSuggesting') : t('somm.prices.aiSuggest')}
            </button>
            {aiMsg && (
              <div className={`somm-ai-msg ${aiMsg.ok ? 'somm-ai-msg--ok' : 'somm-ai-msg--err'}`}>
                {aiMsg.text}
                {aiMsg.reasoning && (
                  <div className="somm-ai-reasoning">
                    {t('somm.prices.aiReasoning')} {aiMsg.reasoning}
                  </div>
                )}
              </div>
            )}
          </div>

          {item.latestPrice && (() => {
            const prev = item.latestPrice;
            const converted = convertAmountHistorical(prev.price, prev.currency, userCurrency, prev.exchangeRates, rates);
            return (
              <div className="sp-previous">
                <span className="sp-previous-label">{t('somm.prices.previousLabel')}</span>
                <strong>{prev.price} {prev.currency}</strong>
                {converted !== null && (
                  <span className="sp-previous-converted">≈ {formatNumber(converted)} {userCurrency}</span>
                )}
                <span className="sp-previous-age">{t('somm.prices.setLabel')}{timeAgo(prev.setAt)}</span>
                {prev.source && (
                  <span className="sp-previous-source">{t('somm.prices.viaLabel')}{prev.source}</span>
                )}
              </div>
            );
          })()}

          <div className="sp-form-row">
            <div className="form-group sp-price-field">
              <label>{t('somm.prices.marketPrice')}</label>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder={t('somm.prices.marketPricePlaceholder')}
                value={form.price}
                onChange={set('price')}
                autoFocus={isNew}
                required
              />
            </div>

            <div className="form-group sp-currency-field">
              <label>{t('common.currency')}</label>
              {/* A value per option, never translated: page translation turns
                  "EUR" into "EURO" in an option without a value. */}
              <select translate="no" value={form.currency} onChange={set('currency')}>
                {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>

            <div className="form-group sp-source-field">
              <label>{t('common.source')} <span className="somm-year-hint">{t('somm.prices.sourceOptional')}</span></label>
              <input
                type="text"
                placeholder={t('somm.prices.sourcePlaceholder')}
                value={form.source}
                onChange={set('source')}
              />
            </div>
          </div>

          <div className="form-group sp-notes-field">
            <label>{t('somm.prices.sommNotes')} <span className="somm-year-hint">{t('somm.prices.sommNotesOptional')}</span></label>
            <textarea
              placeholder={t('somm.prices.sommNotesPlaceholder')}
              value={form.sommNotes}
              onChange={set('sommNotes')}
              rows={2}
              maxLength={2000}
            />
          </div>

          <div className="somm-form-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('common.saving') : t('somm.prices.savePrice')}
            </button>
            <button
              type="button"
              className="btn btn-secondary sp-skip-btn"
              onClick={() => { setDeclineOpen(o => !o); setErr(null); }}
              disabled={declining}
              aria-expanded={declineOpen}
              title={t('somm.prices.declineTitle', 'Decline this tracking request with a reason — the requester(s) will be notified.')}
            >
              {t('somm.prices.declineRequest', 'Decline request')}
            </button>
          </div>

          {declineOpen && (
            <div className="sp-decline-box">
              <label htmlFor={`sp-decline-reason-${item.requestId}`}>
                {t('somm.prices.declineReasonLabel', 'Reason (sent to the requester)')}
              </label>
              <textarea
                id={`sp-decline-reason-${item.requestId}`}
                value={declineReason}
                onChange={e => setDeclineReason(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder={t('somm.prices.declineReasonPlaceholder', 'e.g. Everyday retail wine with no secondary market — prices would not be meaningful.')}
                autoFocus
              />
              <div className="sp-decline-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={handleDecline}
                  disabled={declining || declineReason.trim().length < DECLINE_REASON_MIN}
                >
                  {declining ? t('somm.prices.declining', 'Declining…') : t('somm.prices.declineConfirmAction', 'Confirm decline')}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => { setDeclineOpen(false); setDeclineReason(''); setErr(null); }}
                  disabled={declining}
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

export default SommPrices;
