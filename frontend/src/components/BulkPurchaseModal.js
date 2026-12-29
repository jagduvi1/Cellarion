import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { bulkUpdateBottles } from '../api/bottles';
import { CURRENCIES } from '../config/currencies';
import { purchaseDateInputProps } from '../utils/purchaseDate';
import { toInputDate } from '../utils/drinkStatus';
import Modal from './Modal';
import BulkOutcome from './BulkOutcome';

const TEXT_FIELDS = ['purchaseDate', 'purchaseLocation', 'purchaseUrl'];
const text = (v) => (v === null || v === undefined ? '' : String(v).trim());
const priceOf = (b) => (text(b.price) === '' ? '' : `${Number(b.price)} ${b.currency || ''}`.trim());

// What the bottles share, per field: the value, or that they differ.
function startingValues(bottles, ownCurrency) {
  const shared = (of) => {
    const values = new Set((bottles || []).map(of));
    return values.size > 1 ? { value: '', differs: true } : { value: [...values][0] || '', differs: false };
  };
  const price = shared(priceOf);
  const currency = shared((b) => (text(b.price) === '' ? '' : b.currency || ''));
  return {
    purchaseDate: shared((b) => toInputDate(b.purchaseDate)),
    purchaseLocation: shared((b) => text(b.purchaseLocation)),
    purchaseUrl: shared((b) => text(b.purchaseUrl)),
    price: { value: price.value ? price.value.split(' ')[0] : '', differs: price.differs },
    currency: { value: currency.value || ownCurrency },
  };
}

/**
 * Bulk "Purchase details": one date, shop, link and price written to every
 * selected bottle — the other half of the delivery case (a case from one
 * merchant on one day should not be twelve edits).
 *
 * `bottles`: the selected bottles, where the caller has them. A field they all
 * share then starts filled in, and one they differ on starts empty and says
 * so. Only what the user changes is sent, so a value the bottles differ on is
 * never overwritten by accident, and a price nobody touched keeps the day it
 * was entered. Emptying a shared field clears it on every bottle.
 */
export default function BulkPurchaseModal({ bottleIds, bottles = null, onClose, onDone }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const count = bottleIds.length;
  // Read once: the form is about the bottles it was opened with.
  const start = useMemo(() => startingValues(bottles, user?.preferences?.currency || 'USD'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [form, setForm] = useState(() => Object.fromEntries(Object.entries(start).map(([k, v]) => [k, v.value])));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  // Only what changed. Empty means "leave it", or "clear it" for a value that
  // was filled in here.
  const fields = {};
  for (const k of TEXT_FIELDS) {
    const v = form[k].trim();
    if (v !== start[k].value) fields[k] = v || null;
  }
  if (form.price === '') {
    if (start.price.value !== '') fields.price = null;
  } else if (form.price !== start.price.value || form.currency !== start.currency.value) {
    fields.price = Number(form.price);
    fields.currency = form.currency;
  }
  const nothingToSend = Object.keys(fields).length === 0;

  const submit = async (e) => {
    e.preventDefault();
    if (nothingToSend || submitting) return;
    if (fields.price != null && (!Number.isFinite(fields.price) || fields.price < 0)) {
      setError(t('bulk.priceInvalid'));
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await bulkUpdateBottles(apiFetch, bottleIds, fields);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('bulk.failed'));
      setResult({ done: data.done ?? 0, skipped: (data.skipped || []).length });
    } catch (err) {
      setError(err.message || t('bulk.failed'));
      setSubmitting(false);
    }
  };

  if (result) {
    return <BulkOutcome title={t('bulk.purchaseDoneTitle')} done={result.done} skipped={result.skipped} onClose={onDone} />;
  }

  const differs = (k) => start[k].differs && (
    <small className="settings-hint">{t('bulk.differs', 'Differs between the bottles. Leave it empty to keep it.')}</small>
  );

  return (
    <Modal title={t('bulk.purchaseTitle', { count })} onClose={onClose} showClose trapFocus>
      <p>{bottles
        ? t('bulk.purchaseIntroShared', 'What the bottles share is filled in. Only what you change is saved.')
        : t('bulk.purchaseIntro')}</p>
      <form onSubmit={submit} className="bulk-form">
        <label className="form-group">
          <span>{t('addBottle.purchaseDate')}</span>
          <input type="date" value={form.purchaseDate} onChange={set('purchaseDate')} disabled={submitting}
            {...purchaseDateInputProps(start.purchaseDate.value || undefined)} />
          {differs('purchaseDate')}
        </label>
        <label className="form-group">
          <span>{t('addBottle.purchaseLocation')}</span>
          <input type="text" value={form.purchaseLocation} onChange={set('purchaseLocation')} maxLength={500}
            placeholder={t('addBottle.purchaseLocationPlaceholder')} disabled={submitting} />
          {differs('purchaseLocation')}
        </label>
        <label className="form-group">
          <span>{t('addBottle.purchaseUrl')}</span>
          <input type="url" value={form.purchaseUrl} onChange={set('purchaseUrl')} maxLength={2048}
            placeholder="https://" disabled={submitting} />
          {differs('purchaseUrl')}
        </label>
        <div className="form-group bulk-price-row">
          <label>
            <span>{t('bulk.pricePerBottle')}</span>
            <input type="number" min="0" step="0.01" inputMode="decimal" value={form.price} onChange={set('price')} disabled={submitting} />
            {differs('price')}
          </label>
          <label>
            <span>{t('common.currency', 'Currency')}</span>
            <select translate="no" value={form.currency} onChange={set('currency')} disabled={submitting}>
              {/* An older import's code the list does not have stays choosable. */}
              {[...new Set([start.currency.value, ...CURRENCIES])].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>

        {error && <p className="error-message" role="alert">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting || nothingToSend}>
            {submitting ? t('common.saving') : t('bulk.purchaseSubmit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
