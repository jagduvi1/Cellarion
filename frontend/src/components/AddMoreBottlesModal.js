import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { createBottle } from '../api/bottles';
import Modal from './Modal';
import { bottleCopyPayload, MAX_COPIES } from '../utils/bottleCopy';
import { formatVintage, parseVintageInput, vintageInputProps } from '../utils/vintage';

// Cap per batch — this flow tops up a bottle you already registered (a case or
// two), it is not the bulk importer. Matches the sequential-POST budget the
// Add Bottle page tolerates.
const MAX_MORE = MAX_COPIES;

/**
 * Add more bottles of a wine directly from a bottle you already registered —
 * a bottle added with Qty 1 becomes 6 without re-searching the wine in Add
 * Bottle.
 *
 * Creating N bottles is N sequential POSTs, exactly like the Add Bottle page's
 * own multi-bottle loop, including its partial-failure contract: on a
 * mid-batch error the created/total count is reported (reusing
 * addBottle.partialAdded) and a retry creates only the remainder — the bottles
 * already created are real, there is no rollback. New bottles arrive unplaced;
 * the page that opened this gets their ids, to place them next.
 *
 * The vintage starts as this bottle's and can be changed: a bottle of the
 * same wine from another year is added here too, without searching the wine
 * again in Add Bottle. A bottle stored without a vintage starts at NV, which
 * is what the server stores for a blank. Another year is another purchase, so
 * "Copy this bottle's details" unticks for it until the member sets the box
 * themselves.
 *
 * Props: bottle (the populated bottle being viewed — must have a
 * wineDefinition), onClose(), onAdded(count, vintage, ids) — fired only when the
 * whole batch succeeded, with the stored vintage and the ids of the new bottles.
 * placesNext: the page goes on to give them their slots, and the text says so.
 * copyDetailsDefault: whether "Copy this bottle's details" starts ticked — off
 * for "Add again" of a bottle already drunk, a new purchase whose date, price,
 * shop, notes and occasion are not the old one's.
 */
function AddMoreBottlesModal({ bottle, onClose, onAdded, copyDetailsDefault = true, placesNext = false }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const countId = useId();
  const vintageId = useId();
  const [count, setCount] = useState(1);
  const ownVintageText = formatVintage(bottle.vintage || 'NV', t);
  const [vintageText, setVintageText] = useState(ownVintageText);
  // null until the member sets the box; their choice then stands.
  const [copyChoice, setCopyChoice] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  // Bottles already created by earlier attempts of THIS batch — a retry after
  // a partial failure resumes here instead of duplicating the whole batch
  // (same contract as AddBottle's createdBottlesRef).
  const [createdSoFar, setCreatedSoFar] = useState(0);
  const createdIds = useRef([]);

  // Instant clamp, like AddBottle's Number-of-bottles field, plus the cap.
  const clampCount = (raw) => Math.min(MAX_MORE, Math.max(1, parseInt(raw, 10) || 1));

  // Once part of the batch exists, its parameters are frozen — a retry must
  // finish the SAME batch. Changing count, vintage or the copy toggle between
  // attempts would silently mix differently-shaped bottles into one batch.
  const locked = saving || createdSoFar > 0;

  // The copy rule (which fields travel) is shared with an order's "Change
  // quantity": utils/bottleCopy.
  const vintageProps = vintageInputProps(t);
  const vintage = parseVintageInput(vintageText, t);
  const vintageValid = new RegExp(vintageProps.pattern).test(String(vintageText).trim());
  const otherVintage = vintage !== parseVintageInput(ownVintageText, t);
  const copyDetails = copyChoice ?? (copyDetailsDefault && !otherVintage);
  const buildPayload = () => ({ ...bottleCopyPayload(bottle, { copyDetails }), vintage });

  const handleSubmit = async () => {
    // In-flight guard (belt to the disabled buttons): a second submit during
    // the N sequential POSTs would duplicate bottles.
    if (saving) return;
    // The field is not inside a <form>, so its pattern is checked here.
    if (!vintageValid) {
      setError(t('bottleDetail.vintagePattern'));
      return;
    }
    setSaving(true);
    setError(null);
    // AddBottle's partial-failure message, verbatim: report created/total and
    // promise that a retry adds only the remaining bottles.
    const partialError = (msg, done) => done > 0
      ? t('addBottle.partialAdded', { msg, count: done, total: count, remaining: count - done })
      : msg;
    // Local counter, not the render closure: submit is single-flight (the
    // button is disabled while saving), so createdSoFar is fresh here, and
    // `done` advances it exactly — no snapshot drift across the awaits.
    let done = createdSoFar;
    try {
      const payload = buildPayload();
      for (let i = done; i < count; i++) {
        const res = await createBottle(apiFetch, payload);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(partialError(data.error || t('addBottle.addFailed'), done));
          return;
        }
        if (data.bottle?._id) createdIds.current.push(data.bottle._id);
        done += 1;
        setCreatedSoFar(done);
      }
      onAdded(count, vintage, createdIds.current);
    } catch {
      setError(partialError(t('common.networkError'), done));
    } finally {
      setSaving(false);
    }
  };

  // Interlock: while the batch runs nothing may close the modal — overlay
  // click, Escape and the ✕ all route through this guard.
  const guardedClose = () => { if (!saving) onClose(); };

  const wine = bottle.wineDefinition;
  const hintStyle = { color: 'var(--color-text-muted)', fontSize: '0.85rem' };

  return (
    <Modal title={t('bottleDetail.addMore.title', 'Add more bottles')} onClose={guardedClose} showClose trapFocus>
      <p style={{ marginTop: 0 }}>
        <strong>{wine?.name}</strong>
      </p>

      <div className="form-group">
        <label htmlFor={vintageId}>{t('bottleDetail.addMore.vintageLabel', 'Vintage')}</label>
        <input
          id={vintageId}
          type="text"
          value={vintageText}
          onChange={(e) => setVintageText(e.target.value)}
          placeholder={t('bottleDetail.vintagePlaceholder')}
          {...vintageProps}
          title={t('bottleDetail.vintagePattern')}
          disabled={locked}
          required
        />
        <p style={{ ...hintStyle, marginBottom: 0 }}>
          {t('bottleDetail.addMore.vintageHint', 'Change the year to add another vintage of this wine.')}
        </p>
      </div>

      <div className="form-group">
        <label htmlFor={countId}>{t('bottleDetail.addMore.countLabel', 'How many more bottles?')}</label>
        <input
          id={countId}
          type="number"
          inputMode="numeric"
          min="1"
          max={MAX_MORE}
          value={count}
          onChange={(e) => setCount(clampCount(e.target.value))}
          onFocus={(e) => e.target.select()}
          disabled={locked}
          required
        />
      </div>

      <div className="form-group">
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={copyDetails}
            onChange={(e) => setCopyChoice(e.target.checked)}
            disabled={locked}
          />
          <span>{t('bottleDetail.addMore.copyLabel', "Copy this bottle's details")}</span>
        </label>
        <p style={{ ...hintStyle, marginBottom: 0 }}>
          {t('bottleDetail.addMore.copyHint', 'Price, purchase info, notes and occasion are copied from this bottle. Unticked, the new bottles start blank.')}
        </p>
      </div>

      <p style={hintStyle}>
        {placesNext
          ? t('racks.addMoreNote', 'Next, tap the slot where each new bottle goes.')
          : t('bottleDetail.addMore.unplacedNote', 'The new bottles are added unplaced — placing them in a rack is a separate step, from the cellar page.')}
      </p>

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      <div className="modal-actions">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
          {t('common.cancel', 'Cancel')}
        </button>
        <button type="button" className="btn btn-success" onClick={handleSubmit} disabled={saving}>
          {saving ? t('common.saving', 'Saving…') : t('bottleDetail.addMore.submit', { count })}
        </button>
      </div>
    </Modal>
  );
}

export default AddMoreBottlesModal;
