import { useState, useRef, useEffect, Suspense } from 'react';
import { lazy } from '../../utils/lazyWithReload';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { updateBottle, setBottleDefaultImage, bulkUpdateBottles } from '../../api/bottles';
import { toInputDate, validateDrinkWindowFields, DRINK_YEAR_MIN, DRINK_YEAR_MAX } from '../../utils/drinkStatus';
import { API_URL } from '../../api/apiConstants';
import { CURRENCIES, normalizeCurrency } from '../../config/currencies';
import { BOTTLE_SIZES, bottleSizeLabel, normalizeBottleSize } from '../../config/bottleSizes';
import RatingInput from '../RatingInput';
import { isOnOrder, toMonthInput } from '../../utils/onOrder';
import { parseVintageInput, vintageInputProps } from '../../utils/vintage';
import { purchaseDateInputProps } from '../../utils/purchaseDate';
import { useContributionReviewed } from '../../utils/contributionReview';
import NotWineAction from './NotWineAction';

const ImageUpload = lazy(() => import('../ImageUpload'));
const ImageGallery = lazy(() => import('../ImageGallery'));

// The fields a wine and vintage share. Only what
// the user CHANGED in this save is copied to the other bottles of the lot —
// rating, notes, reservation and rack slot never are. The drink window
// travels as a unit: touching any of its four years copies all four, so the
// lot ends up with ONE window rather than four uneven ones. A price carries
// its currency; a currency alone counts only
// when a price exists. The purchase (date, shop, link) goes field by field:
// a case bought together shares them, and only the one changed is copied.
const WINDOW_FIELDS = ['drinkFrom', 'drinkTo', 'peakFrom', 'peakUntil'];
const PURCHASE_TEXT_FIELDS = ['purchaseLocation', 'purchaseUrl'];
const norm = (v) => (v === '' || v === null || v === undefined ? null : v);
const normText = (v) => norm(typeof v === 'string' ? v.trim() : v);
export function changedLotFields(original, payload) {
  const out = {};
  if (WINDOW_FIELDS.some((k) => norm(original[k]) !== norm(payload[k]))) {
    for (const k of WINDOW_FIELDS) out[k] = norm(payload[k]);
  }
  if (norm(original.price) !== norm(payload.price)) out.price = norm(payload.price);
  if ('price' in out || (norm(original.price) !== null && norm(original.currency) !== norm(payload.currency))) {
    out.currency = payload.currency;
  }
  // The stored date is a full timestamp, the form's a day: compared as days.
  if (norm(toInputDate(original.purchaseDate)) !== norm(payload.purchaseDate)) out.purchaseDate = norm(payload.purchaseDate);
  for (const k of PURCHASE_TEXT_FIELDS) {
    if (normText(original[k]) !== normText(payload[k])) out[k] = normText(payload[k]);
  }
  return out;
}

function EditForm({ bottle, onSaved, onCancel, onImageUploaded, onMovedToOther, lotSiblingIds = [] }) {
  const { t } = useTranslation();
  const reviewed = useContributionReviewed();
  const { apiFetch, user } = useAuth();
  const galleryRef = useRef(null);
  // The error shows at the top of the form; Save is at the bottom. On a phone
  // a refused save looked like nothing happened — bring the message into view.
  const errorRef = useRef(null);
  const [form, setForm] = useState({
    vintage:          bottle.vintage     || '',
    rating:           bottle.rating      || '',
    ratingScale:      bottle.ratingScale || '5',
    notes:            bottle.notes   || '',
    occasion:         bottle.occasion || '',
    drinkFrom:        bottle.drinkFrom != null ? String(bottle.drinkFrom) : '',
    drinkTo:          bottle.drinkTo   != null ? String(bottle.drinkTo)   : '',
    peakFrom:         bottle.peakFrom  != null ? String(bottle.peakFrom)  : '',
    peakUntil:        bottle.peakUntil != null ? String(bottle.peakUntil) : '',
    reservedFor:      bottle.reservedFor || '',
    reservedUntil:    bottle.reservedUntil != null ? String(bottle.reservedUntil) : '',
    price:            bottle.price   || '',
    // If bottle has a price, keep stored currency (price and currency must stay in sync).
    // If no price yet, default to user's preference so they don't have to change it every time.
    currency:         normalizeCurrency(bottle.price ? (bottle.currency || 'USD') : (user?.preferences?.currency || bottle.currency || 'USD')),
    bottleSize:       normalizeBottleSize(bottle.bottleSize) || bottle.bottleSize || '750ml',
    purchaseDate:     toInputDate(bottle.purchaseDate),
    purchaseLocation: bottle.purchaseLocation || '',
    purchaseUrl:      bottle.purchaseUrl || '',
    // Only sent for a bottle on order ('YYYY-MM'; '' clears the month).
    expectedArrival:  toMonthInput(bottle.expectedArrival),
  });
  const [saving, setSaving] = useState(false);
  const [error, setErrorText] = useState(null);
  // Bumped with every error shown, so the same message shown twice (a second
  // tap on Save) is brought into view again.
  const [errorTick, setErrorTick] = useState(0);
  const setError = (message) => {
    setErrorText(message);
    if (message) setErrorTick((n) => n + 1);
  };
  useEffect(() => {
    if (!errorTick || !errorRef.current) return;
    try { errorRef.current.scrollIntoView({ block: 'center' }); } catch { /* old browser */ }
    errorRef.current.focus({ preventScroll: true });
  }, [errorTick]);
  const [applyToLot, setApplyToLot] = useState(false);

  const set = (field) => (e) => setForm(f => ({ ...f, [field]: e.target.value }));

  const handleSave = async (e) => {
    e.preventDefault();
    // Mirrors the backend rules: integer years 1900–2200, from ≤ to, ≤500 chars.
    const windowError = validateDrinkWindowFields(form, t);
    if (windowError) { setError(windowError); return; }
    // Reserved-until follows the same year bounds as the drink window.
    if (form.reservedUntil) {
      const y = parseInt(form.reservedUntil, 10);
      if (!Number.isInteger(y) || String(y) !== String(form.reservedUntil).trim() || y < DRINK_YEAR_MIN || y > DRINK_YEAR_MAX) {
        setError(t('bottleDetail.reservedUntilInvalid', { min: DRINK_YEAR_MIN, max: DRINK_YEAR_MAX }));
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const { expectedArrival, ...formFields } = form;
      const payload = {
        ...formFields,
        vintage: parseVintageInput(form.vintage, t),
        ...(isOnOrder(bottle) ? { expectedArrival: expectedArrival || null } : {}),
        price:  form.price  ? parseFloat(form.price)  : null,
        rating: form.rating ? parseFloat(form.rating) : null,
        ratingScale: form.ratingScale || '5',
        purchaseDate: form.purchaseDate || null,
        drinkFrom: form.drinkFrom ? parseInt(form.drinkFrom, 10) : null,
        drinkTo:   form.drinkTo   ? parseInt(form.drinkTo, 10)   : null,
        peakFrom:  form.peakFrom  ? parseInt(form.peakFrom, 10)  : null,
        peakUntil: form.peakUntil ? parseInt(form.peakUntil, 10) : null,
        reservedFor:   form.reservedFor.trim() || null,
        reservedUntil: form.reservedUntil ? parseInt(form.reservedUntil, 10) : null,
      };
      const res = await updateBottle(apiFetch, bottle._id, payload);
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Failed to save'); return; }
      // "Also apply to the other N": the changed lot-level fields go to the
      // siblings through the bulk route, which re-checks every bottle and
      // reports skips instead of failing this save.
      let lotOutcome = null;
      if (applyToLot && lotSiblingIds.length) {
        const fields = changedLotFields(bottle, payload);
        if (!Object.keys(fields).length) {
          lotOutcome = { nothing: true };
        } else {
          try {
            const r = await bulkUpdateBottles(apiFetch, lotSiblingIds, fields);
            const d = await r.json().catch(() => ({}));
            lotOutcome = r.ok
              ? { done: d.done ?? 0, skipped: (d.skipped || []).length, fields: Object.keys(fields) }
              : { error: d.error || t('bulk.failed') };
          } catch {
            lotOutcome = { error: t('bulk.failed') };
          }
        }
      }
      onSaved(data.bottle, lotOutcome);
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="bd-edit-form card" onSubmit={handleSave}>
      <h2>{t('bottleDetail.editBottleTitle')}</h2>
      {error && <div className="alert alert-error" role="alert" ref={errorRef} tabIndex={-1}>{error}</div>}

      <div className="bd-edit-grid">
        <div className="form-group">
          <label>{t('bottleDetail.vintage')}</label>
          <input
            type="text"
            value={form.vintage}
            onChange={set('vintage')}
            placeholder={t('bottleDetail.vintagePlaceholder')}
            {...vintageInputProps(t)}
            title={t('bottleDetail.vintagePattern')}
          />
        </div>

        <div className="form-group">
          <label>{t('bottleDetail.ratingLabel')}</label>
          <RatingInput
            value={form.rating}
            scale={form.ratingScale}
            onChange={v => setForm(f => ({ ...f, rating: v ?? '' }))}
            onScaleChange={s => setForm(f => ({ ...f, ratingScale: s, rating: '' }))}
            allowScaleOverride
          />
        </div>

        <div className="form-group">
          <label>{t('common.price')}</label>
          <input type="number" step="0.01" min="0" value={form.price} onChange={set('price')} placeholder="0.00" />
        </div>

        <div className="form-group">
          <label>{t('common.currency')}</label>
          <select translate="no" value={form.currency} onChange={set('currency')}>
            {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        <div className="form-group">
          <label>{t('addBottle.bottleSize')}</label>
          <select value={form.bottleSize} onChange={set('bottleSize')}>
            {!BOTTLE_SIZES.some((s) => s.code === form.bottleSize) && form.bottleSize && (
              <option value={form.bottleSize}>{bottleSizeLabel(form.bottleSize, t)}</option>
            )}
            {BOTTLE_SIZES.map((s) => (
              <option key={s.code} value={s.code}>{bottleSizeLabel(s.code, t)}</option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label>{t('addBottle.purchaseDate')}</label>
          <input type="date" value={form.purchaseDate} onChange={set('purchaseDate')}
            {...purchaseDateInputProps(toInputDate(bottle.purchaseDate))} />
        </div>

        {isOnOrder(bottle) && (
          <div className="form-group">
            <label htmlFor="edit-expected-arrival">{t('addBottle.expectedArrival')}</label>
            <input id="edit-expected-arrival" type="month" placeholder="YYYY-MM" pattern="\d{4}-\d{2}" value={form.expectedArrival} onChange={set('expectedArrival')} />
          </div>
        )}
      </div>

      <div className="form-group">
        <label>{t('common.notes')}</label>
        <textarea value={form.notes} onChange={set('notes')} rows={4} placeholder={t('addBottle.notesPlaceholder')} />
      </div>

      <div className="form-group">
        <label>{t('addBottle.occasion')}</label>
        <input
          type="text"
          value={form.occasion}
          onChange={set('occasion')}
          placeholder={t('addBottle.occasionPlaceholder')}
          maxLength={500}
        />
      </div>

      <div className="form-group">
        <label>{t('addBottle.drinkWindow')}</label>
        <div className="bd-edit-grid">
          <div className="form-group">
            <label>{t('addBottle.drinkFrom')}</label>
            <input
              type="number"
              inputMode="numeric"
              value={form.drinkFrom}
              onChange={set('drinkFrom')}
              placeholder={t('addBottle.drinkFromPlaceholder')}
              min={DRINK_YEAR_MIN}
              max={DRINK_YEAR_MAX}
              step="1"
            />
          </div>
          <div className="form-group">
            <label>{t('addBottle.drinkTo')}</label>
            <input
              type="number"
              inputMode="numeric"
              value={form.drinkTo}
              onChange={set('drinkTo')}
              placeholder={t('addBottle.drinkToPlaceholder')}
              min={DRINK_YEAR_MIN}
              max={DRINK_YEAR_MAX}
              step="1"
            />
          </div>
          {/* Optional peak inside the window ("drinkable ≠ peak") — gives the
              five-stage maturity badge to wines without a curated profile. */}
          <div className="form-group">
            <label>{t('addBottle.peakFrom')}</label>
            <input
              type="number"
              inputMode="numeric"
              value={form.peakFrom}
              onChange={set('peakFrom')}
              placeholder={t('addBottle.peakFromPlaceholder')}
              min={DRINK_YEAR_MIN}
              max={DRINK_YEAR_MAX}
              step="1"
            />
          </div>
          <div className="form-group">
            <label>{t('addBottle.peakUntil')}</label>
            <input
              type="number"
              inputMode="numeric"
              value={form.peakUntil}
              onChange={set('peakUntil')}
              placeholder={t('addBottle.peakUntilPlaceholder')}
              min={DRINK_YEAR_MIN}
              max={DRINK_YEAR_MAX}
              step="1"
            />
          </div>
        </div>
        <p className="help-text">{t('addBottle.drinkWindowHint')}</p>
        {lotSiblingIds.length > 0 && (
          <div className="bd-lot-apply">
            <label className="bd-lot-apply-label">
              <input type="checkbox" checked={applyToLot} onChange={(e) => setApplyToLot(e.target.checked)} />
              {' '}{t('bottleDetail.applyToLot', { count: lotSiblingIds.length })}
            </label>
            <p className="help-text">{t('bottleDetail.applyToLotHint')}</p>
          </div>
        )}
      </div>

      <div className="form-group">
        <label>{t('bottleDetail.reservationLabel')}</label>
        <div className="bd-edit-grid">
          <div className="form-group">
            <label>{t('bottleDetail.reservedForLabel')}</label>
            <input
              type="text"
              value={form.reservedFor}
              onChange={set('reservedFor')}
              placeholder={t('bottleDetail.reservedForPlaceholder')}
              maxLength={200}
            />
          </div>
          <div className="form-group">
            <label>{t('bottleDetail.reservedUntilLabel')}</label>
            <input
              type="number"
              inputMode="numeric"
              value={form.reservedUntil}
              onChange={set('reservedUntil')}
              placeholder={t('bottleDetail.reservedUntilPlaceholder')}
              min={DRINK_YEAR_MIN}
              max={DRINK_YEAR_MAX}
              step="1"
            />
          </div>
        </div>
        <p className="help-text">{t('bottleDetail.reservationEditHint')}</p>
      </div>

      <div className="form-group">
        <label>{t('addBottle.purchaseLocation')}</label>
        <input type="text" value={form.purchaseLocation} onChange={set('purchaseLocation')} placeholder={t('addBottle.purchaseLocationPlaceholder')} />
      </div>

      <div className="form-group">
        <label>{t('addBottle.purchaseUrl')}</label>
        <input type="url" value={form.purchaseUrl} onChange={set('purchaseUrl')} placeholder="https://…" />
      </div>

      <div className="form-group bd-image-section">
        <label>
          {t('bottleDetail.addWineImage', 'Wine Photo')}
          <span className="bd-label-optional"> ({t('common.optional', 'optional')})</span>
        </label>
        <p className="bd-image-default-hint">{t('bottleDetail.defaultImageHint', 'Click the star to choose which image is shown first.')}</p>
        <Suspense fallback={null}>
          <ImageGallery
            ref={galleryRef}
            bottleId={bottle._id}
            size="medium"
            onSetDefault={async (imageId) => {
              const res = await setBottleDefaultImage(apiFetch, bottle._id, imageId);
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to set default image');
              }
            }}
          />
        </Suspense>
        <Suspense fallback={null}>
          <ImageUpload
            bottleId={bottle._id}
            wineDefinitionId={bottle.wineDefinition?._id}
            onUploadComplete={(img) => {
              if (onImageUploaded && img?.originalUrl) {
                const url = img.originalUrl.startsWith('http')
                  ? img.originalUrl
                  : `${API_URL}${img.originalUrl}`;
                onImageUploaded(url);
              }
              galleryRef.current?.refresh();
            }}
            onProcessingComplete={(url) => {
              onImageUploaded?.(url);
              galleryRef.current?.refresh();
            }}
          />
        </Suspense>
        <p className="image-public-notice">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: '1px' }}>
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          {reviewed
            ? t('bottleDetail.imageNotice', 'Images are reviewed by an admin before being added to the shared wine registry, where they will be visible to all Cellarion users.')
            : t('bottleDetail.imageNoticeUnreviewed', 'Photos are added to the wine registry as soon as you upload them, where everyone on this server can see them.')}
        </p>
      </div>

      {/* The Other category: a drink that is not wine leaves the shared wine
          registry on its holder's word, or a curator's when many hold it.
          Not a form field: it acts at once, apart from Save. */}
      <NotWineAction wine={bottle.wineDefinition} draftMine={bottle.wineDraft?.mine === true} onMoved={onMovedToOther} />

      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? t('common.saving') : t('bottleDetail.saveChanges')}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}

export default EditForm;
